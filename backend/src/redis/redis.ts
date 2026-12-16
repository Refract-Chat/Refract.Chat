import { createClient, RedisClientType } from "redis";

import { REDIS_URL } from "../lib/const";

import TrackingStore from "./tracking";
import ChannelLiveStore from "./channelLive";
import UserLiveStore from "./userLive";
import PermissionCacheStore from "./permissionCache";
import ChannelReadStore from "./channelRead";
import BuzzCooldownStore from "./buzzCooldown";
import SearchIndexStore from "./searchIndex";
import ActivitySessionStore from "./activitySession";
import FederationStore from "./federation";

export class RedisStorage {
  public client: RedisClientType;

  private attributeMaxAge: number;
  public tracking: TrackingStore;
  public channelLive: ChannelLiveStore;
  public userLive: UserLiveStore;
  public permissionCache: PermissionCacheStore;
  public channelRead: ChannelReadStore;
  public buzzCooldown: BuzzCooldownStore;
  public searchIndex: SearchIndexStore;
  public activitySession: ActivitySessionStore;
  public federation: FederationStore;

  constructor() {
    this.client = createClient({
      url: REDIS_URL,
    });

    this.attributeMaxAge = 1000 * 60 * 60 * 24 * 7; // 7 days

    this.tracking = new TrackingStore(this);
    this.channelLive = new ChannelLiveStore(this);
    this.userLive = new UserLiveStore(this);
    // permission cache sits alongside other redis-backed helpers. the
    // store implements only low-level key manipulation; higher‑level
    // orchestration lives in PermissionService.
    this.permissionCache = new PermissionCacheStore(this);
    this.channelRead = new ChannelReadStore(this);
    this.buzzCooldown = new BuzzCooldownStore(this);
    this.searchIndex = new SearchIndexStore(this);
    this.activitySession = new ActivitySessionStore(this);
    this.federation = new FederationStore(this);
  }

  async connect() {
    if (!this.client.isOpen) {
      await this.client.connect();
      console.debug("RedisStorage Opened");
    }
  }

  async close() {
    if (this.client.isOpen) {
      await this.client.quit();
      console.debug("RedisStorage Closed");
    }
  }

  async putRedis(key: string, value: any): Promise<any> {
    return this.client.set(key, JSON.stringify(value));
  }

  async putRedisTTL(key: string, value: any, expireInSeconds: number): Promise<any> {
    return this.client.set(key, JSON.stringify(value), { EX: expireInSeconds });
  }

  async getRedis(key: string): Promise<any> {
    const json = await this.client.get(key);

    if (typeof json === "object") {
      return json;
    }

    if (!json) return null;

    try {
      return JSON.parse(json);
    } catch (error) {
      console.error("Error parsing JSON from Redis:", error);
      return null;
    }
  }

  /** {
   * returns mapped obejct, json parsed
   * */
  async listRedisWithKeys(key: string): Promise<{ [key: string]: any }> {
    const keys = await this.client.keys(key);
    const object = {};
    await Promise.all(
      keys.map(async (key) => {
        const json = await this.client.get(key);

        if (typeof json === "object") {
          object[key] = json;
          return;
        }

        object[key] = json ? JSON.parse(json) : null;
      }),
    );
    return object;
  }

  /**
   * Drop the caches and live state (presence, calls, read state, permission
   * caches, rate limits): all of it is rebuilt from the database or by clients
   * reconnecting, and a stale record surviving a restart is worse than none.
   * Kept: `refract:*` (bee-queue jobs and locks) and `federation:*` (deliveries
   * not yet sent, replay protection, tombstones), which exist nowhere else.
   */
  async clearCache(): Promise<number> {
    const kept = ["refract:", "federation:"];
    let cleared = 0;
    for await (const keys of this.client.scanIterator({ COUNT: 500 })) {
      const stale = keys.filter((key) => !kept.some((prefix) => key.startsWith(prefix)));
      if (stale.length) cleared += await this.client.unlink(stale);
    }
    return cleared;
  }

  /**
   * delete any keys matching the given pattern. helper wraps `keys` + `del`
   * so callers don’t have to repeat the two-step logic.
   */
  async deletePattern(pattern: string): Promise<void> {
    const keys = await this.client.keys(pattern);
    if (keys.length) {
      await this.client.del(keys);
    }
  }
  async redisZAdd(key: string, score: number, value: string | number): Promise<any> {
    if (typeof value !== "string") {
      value = JSON.stringify(value);
    }
    return this.client.zAdd(key, [{ score, value }]);
  }

  async deleteRedis(key: string): Promise<any> {
    return this.client.del(key);
  }

  async getAttributeArray(baseUrl: string, attributeName: string): Promise<any> {
    const start = Date.now() - this.attributeMaxAge;
    const end = Date.now();

    const keys = await this.client.zRangeByScore(`attributes:instance:${baseUrl}:${attributeName}`, start, end);
    return keys;
  }

  async getAttributesWithScores(baseUrl: string, attributeName: string): Promise<any> {
    // const start = Date.now() - this.attributeMaxAge;
    const end = Date.now();

    const keys = await this.client.zRangeByScoreWithScores(
      `attributes:instance:${baseUrl}:${attributeName}`,
      0, //start,
      end,
    );
    return keys;
  }
}

const storage: RedisStorage = new RedisStorage();
export default storage;
