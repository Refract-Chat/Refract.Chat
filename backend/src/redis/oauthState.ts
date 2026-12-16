import crypto from "crypto";
import { HANDOFF_STATE_PREFIX } from "@refract-chat/sdk";
import { RedisStorage } from "./redis";

const OAUTH_STATE_KEY_PREFIX = "oauth:state:";
const STATE_TTL_SECONDS = 5 * 60; // 5 minutes

export interface OAuthStateData {
  provider: string;
  createdAt: number;
  // set when the sign-in was started by a client that will collect the result by polling
  // (see login handoff); such a state finishes at the handoff endpoint, never with tokens here
  handoffChallenge?: string;
  // set when the state links a provider to this account instead of signing anyone in. It is
  // only ever completed by the same account, so a link started by one person cannot be finished by another
  linkUserId?: number;
}

export default class OAuthStateStore {
  private storage: RedisStorage;

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  /**
   * Generate and store a new OAuth state token
   * Returns the opaque state value to send to the provider
   */
  async generateState(
    provider: string,
    options: { handoffChallenge?: string; linkUserId?: number } = {},
  ): Promise<string> {
    const random = crypto.randomBytes(32).toString("hex");
    const state = options.handoffChallenge ? `${HANDOFF_STATE_PREFIX}${random}` : random;
    const stateKey = `${OAUTH_STATE_KEY_PREFIX}${state}`;
    const stateData: OAuthStateData = {
      provider,
      createdAt: Date.now(),
      ...(options.handoffChallenge ? { handoffChallenge: options.handoffChallenge } : {}),
      ...(options.linkUserId ? { linkUserId: options.linkUserId } : {}),
    };

    await this.storage.putRedisTTL(stateKey, stateData, STATE_TTL_SECONDS);

    return state;
  }

  /**
   * Retrieve state data without consuming it
   */
  async getState(state: string): Promise<OAuthStateData | null> {
    const stateKey = `${OAUTH_STATE_KEY_PREFIX}${state}`;
    return this.storage.getRedis(stateKey);
  }

  /**
   * Validate and consume a state token (one-time use)
   * Returns the stored state if valid, throws error if invalid/expired
   */
  async consume(state: string, expectedProvider: string): Promise<OAuthStateData> {
    const stateKey = `${OAUTH_STATE_KEY_PREFIX}${state}`;
    // GETDEL consumes atomically, including concurrent callback attempts.
    const raw = await this.storage.client.getDel(stateKey);
    const stateData: OAuthStateData | null = raw ? JSON.parse(raw) : null;

    if (!stateData) {
      throw new Error("Invalid or expired state token");
    }

    if (stateData.provider !== expectedProvider) {
      throw new Error(`Provider mismatch: expected ${expectedProvider}, got ${stateData.provider}`);
    }

    return stateData;
  }

  /**
   * Validate and consume a state token (one-time use)
   * Returns the provider if valid, throws error if invalid/expired
   */
  async validateAndClear(state: string, expectedProvider: string): Promise<string> {
    return (await this.consume(state, expectedProvider)).provider;
  }

  /**
   * Clear a state token without validation
   * Useful for cleanup in error cases
   */
  async clear(state: string): Promise<void> {
    const stateKey = `${OAUTH_STATE_KEY_PREFIX}${state}`;
    await this.storage.deleteRedis(stateKey);
  }
}
