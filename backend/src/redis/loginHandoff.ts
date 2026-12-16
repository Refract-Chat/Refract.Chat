import type { OAuthProfile } from "../services/auth/oauth";
import { RedisStorage } from "./redis";

// long enough for the browser round trip; the waiting client gives up at the same point
const HANDOFF_TTL_SECONDS = 2 * 60;

/** what the browser left for the waiting client; tagged so new sign-in kinds can join */
export type LoginHandoffPayload =
  | { kind: "oauth"; provider: string; profile: OAuthProfile }
  // the provider refused or failed; the waiting client shows the message instead of waiting out its timeout
  | { kind: "error"; message: string };

/** what the browser left for an account's link, collected by the signed-in app that started it */
export type LinkHandoffPayload =
  { kind: "link"; userId: number; provider: string; profile: OAuthProfile } | { kind: "error"; message: string };

/**
 * One-shot slots keyed by the SHA-256 challenge of the client's secret verifier.
 * Whoever can produce the verifier can take the slot, so the browser that filled it
 * (which only knows the state) cannot read the result.
 */
class HandoffSlots<T> {
  constructor(
    private storage: RedisStorage,
    private keyPrefix: string,
  ) {}

  async put(challenge: string, payload: T): Promise<void> {
    await this.storage.putRedisTTL(`${this.keyPrefix}${challenge}`, payload, HANDOFF_TTL_SECONDS);
  }

  /** takes the slot, so a result is handed over once */
  async take(challenge: string): Promise<T | null> {
    const raw = await this.storage.client.getDel(`${this.keyPrefix}${challenge}`);
    return raw ? (JSON.parse(raw) as T) : null;
  }
}

/** Sign-in results. Their own namespace, so a link result can never be exchanged for tokens. */
export default class LoginHandoffStore extends HandoffSlots<LoginHandoffPayload> {
  constructor(storage: RedisStorage) {
    super(storage, "login:handoff:");
  }
}

/** Link results, collected by the authenticated app that started the link. */
export class LinkHandoffStore extends HandoffSlots<LinkHandoffPayload> {
  constructor(storage: RedisStorage) {
    super(storage, "link:handoff:");
  }
}
