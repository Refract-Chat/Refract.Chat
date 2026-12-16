import type { IActivitySession } from "@refract-chat/sdk";

import { RedisStorage } from "./redis";

// a call's activity outlives nothing but the call; this only stops a session
// whose call ended without anyone being told from lingering forever
const ACTIVITY_SESSION_TTL_SECONDS = 60 * 60 * 12;

/** The activity open in each call, keyed by the call's channel. */
export default class ActivitySessionStore {
  private storage: RedisStorage;
  private prefix = "activity_session";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  private key(channelId: number) {
    return `${this.prefix}:${channelId}`;
  }

  async get(channelId: number): Promise<IActivitySession | null> {
    return this.storage.getRedis(this.key(channelId));
  }

  async save(session: IActivitySession): Promise<void> {
    await this.storage.putRedisTTL(this.key(session.channelId), session, ACTIVITY_SESSION_TTL_SECONDS);
  }

  async remove(channelId: number): Promise<void> {
    await this.storage.client.del(this.key(channelId));
  }

  /** every open session, for when an activity leaves the catalog */
  async list(): Promise<IActivitySession[]> {
    const found = await this.storage.listRedisWithKeys(`${this.prefix}:*`);
    return Object.values(found).filter((session): session is IActivitySession => !!session);
  }
}
