import { API_ERROR_MESSAGES, normalizeInstanceDomain } from "@refract-chat/sdk";

import ConfigLibrary from "../lib/config";
import { ApplicationError } from "../lib/applicationError";
import { INSTANCE_DOMAIN } from "../lib/const";
import { appLogger } from "../middleware/logging";

/** How often a queue worker that thinks federation is off reads the saved settings again. */
const RECHECK_SETTINGS_MS = 5000;

/**
 * Which instances this one talks to, from `federation:` in app config.
 *
 * The block list always applies. A non-empty allow list closes federation to
 * everything not on it; an empty one leaves it open.
 */
export default class FederationPolicy {
  static isEnabled(): boolean {
    return ConfigLibrary.getFederationConfig().enabled && !!INSTANCE_DOMAIN;
  }

  /**
   * A queue job's work, skipped while federation is off: what was queued isn't sent or applied.
   * Jobs are only queued while it is on, so before skipping one the saved settings are read again,
   * in case this process missed the change that turned it on.
   */
  static whileEnabled<T>(process: (job: T) => Promise<void>) {
    return async (job: T): Promise<void> => {
      if (!this.isEnabled()) await this.recheckSettings();
      if (this.isEnabled()) return process(job);
      appLogger.warn("[federation] federation is off; skipping a queued job");
    };
  }

  /** Read the saved settings again, at most every few seconds however many jobs ask. */
  private static recheckSettings(): Promise<void> {
    if (Date.now() - this.recheckedAt < RECHECK_SETTINGS_MS) return this.recheck ?? Promise.resolve();
    this.recheckedAt = Date.now();
    this.recheck = ConfigLibrary.load().catch((error) =>
      appLogger.error("[federation] could not read the saved settings", { error: error?.message }),
    );
    return this.recheck;
  }
  private static recheckedAt = 0;
  private static recheck: Promise<void> | null = null;

  /** This instance's own domain, for building GUIDs and checking requests are meant for us. */
  static localDomain(): string {
    if (!INSTANCE_DOMAIN) throw new Error("BASE_DOMAIN is not set");
    return INSTANCE_DOMAIN;
  }

  static isLocal(domain: string | null | undefined): boolean {
    return !!domain && domain === INSTANCE_DOMAIN;
  }

  /** Whether another instance may federate with this one. Never true for ourselves. */
  static isAllowed(domain: string | null | undefined): boolean {
    if (!this.isEnabled()) return false;
    const normalized = domain ? normalizeInstanceDomain(domain) : null;
    if (!normalized || normalized !== domain || this.isLocal(normalized)) return false;
    const { allowedInstances, blockedInstances } = ConfigLibrary.getFederationConfig();
    // outside development, only real domain names: someone typing alice@10.0.0.5 or
    // alice@redis must not make this instance connect to its own private network.
    // Names that resolve to private addresses are refused when connecting (./http)
    if (!this.isDevelopment() && !this.isPublicHostName(normalized)) return false;
    if (blockedInstances.includes(normalized)) return false;
    return allowedInstances.length === 0 || allowedInstances.includes(normalized);
  }

  private static isPublicHostName(domain: string): boolean {
    const host = domain.replace(/:\d+$/, "");
    return host.includes(".") && !/^[\d.]+$/.test(host) && !host.endsWith(".localhost") && !host.endsWith(".local");
  }

  /** Throw the error a client should see when federation is off or the instance isn't allowed. */
  static assertAllowed(domain: string | null | undefined): asserts domain is string {
    if (!this.isEnabled()) {
      throw new ApplicationError("federation_disabled", API_ERROR_MESSAGES.federation_disabled, 403);
    }
    if (!this.isAllowed(domain)) {
      throw new ApplicationError("federation_instance_blocked", API_ERROR_MESSAGES.federation_instance_blocked, 403);
    }
  }

  /** A development instance (NODE_ENV) reaches other instances over plain http, and on private addresses. */
  static isDevelopment(): boolean {
    return ConfigLibrary.getFederationConfig().development;
  }

  /** http only on a development instance; everyone else is reached over https. */
  static scheme(): "http" | "https" {
    return this.isDevelopment() ? "http" : "https";
  }
}
