import { RedisStorage } from "./redis";

/**
 * Bookkeeping for keeping the search index in step with the database.
 *
 * Losing either key is harmless: without a watermark the next reconcile pass
 * reads everything, and a lock only ever expires.
 */
export default class SearchIndexStore {
  private storage: RedisStorage;
  private prefix = "search_index";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  /** messages updated at or after this (epoch ms) may not be in the index yet; null when unknown */
  async getWatermark(indexName: string): Promise<number | null> {
    const value = await this.storage.client.get(`${this.prefix}:watermark:${indexName}`);
    const parsed = value === null ? NaN : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  async setWatermark(indexName: string, at: number): Promise<void> {
    await this.storage.client.set(`${this.prefix}:watermark:${indexName}`, String(at));
  }

  /**
   * Claim the right to rebuild or reconcile, so two processes never page
   * through the whole table at once. The token is what releases it.
   */
  async claimLock(indexName: string, token: string, seconds: number): Promise<boolean> {
    const claimed = await this.storage.client.set(`${this.prefix}:lock:${indexName}`, token, { NX: true, EX: seconds });
    return claimed === "OK";
  }

  /** keep a claimed lock from expiring during a long pass; false when it was lost */
  async extendLock(indexName: string, token: string, seconds: number): Promise<boolean> {
    const key = `${this.prefix}:lock:${indexName}`;
    if ((await this.storage.client.get(key)) !== token) return false;
    await this.storage.client.expire(key, seconds);
    return true;
  }

  async releaseLock(indexName: string, token: string): Promise<void> {
    const key = `${this.prefix}:lock:${indexName}`;
    // only the holder releases it; a lock that expired and was claimed by another stays theirs
    if ((await this.storage.client.get(key)) === token) await this.storage.client.del(key);
  }
}
