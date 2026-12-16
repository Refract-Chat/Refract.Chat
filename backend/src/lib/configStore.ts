import {
  AUTH_PROVIDER_PREFIX,
  CONFIG_KEYS,
  configProviderId,
  findConfigKey,
  normalizeConfigValue,
} from "@refract-chat/sdk";

import database from "../../models";
import redis from "../redis/redis";
import { appLogger } from "../middleware/logging";
import InstanceKey from "./instanceKey";

const CHANNEL = "config:changed";

type Stored = { value: string; secret: boolean; updatedAt: Date; updatedBy: number | null };

// every saved value, as stored: secrets stay sealed until something asks for them
let snapshot = new Map<string, Stored>();
// a secret that could not be opened is logged once, not on every read
const unreadable = new Set<string>();

/**
 * The instance's saved configuration (ConfigValues), held in memory so it can be read synchronously.
 * Each process loads it at startup and again whenever any process saves a change, so a save applies
 * everywhere without a restart. Validation is ConfigLibrary's; this only stores.
 */
export default class ConfigStore {
  static async load(): Promise<void> {
    const rows = await database.ConfigValue.findAll();
    const next = new Map<string, Stored>();
    for (const row of rows) {
      const entry = findConfigKey(row.key);
      // a key no longer in the catalogue is ignored rather than deleted, so a downgrade keeps it
      if (!entry) continue;
      // so is a value the catalogue no longer accepts, such as one outside a narrowed range
      if (!entry.secret) {
        try {
          normalizeConfigValue(entry, row.key, JSON.parse(row.value));
        } catch (error: any) {
          appLogger.error(`Ignoring the saved ${row.key}, which is not valid: ${error.message}`);
          continue;
        }
      }
      next.set(row.key, {
        value: row.value,
        secret: !!entry.secret,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
      });
    }
    snapshot = next;
    unreadable.clear();
  }

  /** Reload whenever another process saves. Each long-running process calls this once at startup. */
  static async listen(): Promise<void> {
    const subscriber = redis.client.duplicate();
    subscriber.on("error", (error) => appLogger.error("config subscriber error", { error: error.message }));
    await subscriber.connect();
    await subscriber.subscribe(CHANNEL, () => void this.reloadUntilLoaded());
  }

  /**
   * Load again, retrying until it works: a reload that failed once (the database briefly away) would
   * otherwise leave this process on the old settings until it restarts, such as federation still off
   * in a queue worker while the API server has it on.
   */
  private static async reloadUntilLoaded(): Promise<void> {
    for (let waitMs = 1000; ; waitMs = Math.min(waitMs * 2, 30_000)) {
      try {
        return await this.load();
      } catch (error: any) {
        appLogger.error("config reload failed; trying again", { error: error?.message, inMs: waitMs });
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  /** A key's saved value, or the catalogue default. Secrets are opened here, on each read. */
  static get<T = unknown>(key: string): T {
    const stored = snapshot.get(key);
    if (!stored) return findConfigKey(key)?.default as T;
    if (!stored.secret) return JSON.parse(stored.value) as T;
    try {
      return InstanceKey.open(stored.value) as T;
    } catch {
      if (!unreadable.has(key)) {
        unreadable.add(key);
        appLogger.error(`${key} could not be decrypted with the instance key; enter it again`);
      }
      return "" as T;
    }
  }

  static isSet(key: string): boolean {
    return snapshot.has(key);
  }

  /** Whether a saved secret could not be opened, so an admin knows to enter it again. */
  static isUnreadable(key: string): boolean {
    if (!snapshot.get(key)?.secret) return false;
    this.get(key);
    return unreadable.has(key);
  }

  static entries(): [string, Omit<Stored, "value">][] {
    return [...snapshot].map(([key, { value: _value, ...meta }]) => [key, meta]);
  }

  /** The OAuth providers that have any saved key, in no particular order. */
  static providerIds(): string[] {
    const ids = new Set<string>();
    for (const key of snapshot.keys()) {
      const id = configProviderId(key);
      if (id) ids.add(id);
    }
    return [...ids];
  }

  /**
   * Save already-validated changes together: a value replaces what is stored, null removes it (back to
   * the default), and each of `removeProviders` loses all its keys. Then every process reloads.
   */
  static async write(
    changes: Map<string, unknown | null>,
    removeProviders: string[],
    updatedBy: number | null,
  ): Promise<void> {
    await database.sequelize.transaction(async (transaction) => {
      // by exact key: a provider's name may hold "_", which LIKE would take as a wildcard
      const providerKeys = removeProviders.flatMap((id) =>
        CONFIG_KEYS.filter((entry) => entry.key.startsWith(`${AUTH_PROVIDER_PREFIX}*.`)).map((entry) =>
          entry.key.replace("*", id),
        ),
      );
      if (providerKeys.length) await database.ConfigValue.destroy({ where: { key: providerKeys }, transaction });
      for (const [key, value] of changes) {
        if (value === null) {
          await database.ConfigValue.destroy({ where: { key }, transaction });
          continue;
        }
        const stored = findConfigKey(key)!.secret ? InstanceKey.seal(String(value)) : JSON.stringify(value);
        await database.ConfigValue.upsert({ key, value: stored, updatedBy }, { transaction });
      }
    });
    await this.load();
    await redis.client.publish(CHANNEL, "1");
  }

  static resetForTests() {
    snapshot = new Map();
    unreadable.clear();
  }
}
