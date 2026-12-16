import { RedisStorage } from "./redis";

// channel read state expires after 24 hours if not updated
const CHANNEL_READ_TTL_SECONDS = 60 * 60 * 24; // 24 hours

export default class ChannelReadStore {
  private storage: RedisStorage;
  private channelReadPrefix: string = "channel_read";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  // get channel read state for a user
  async getChannelRead(userId: number, channelId: number): Promise<any | null> {
    return this.storage.getRedis(`${this.channelReadPrefix}:${userId}:${channelId}`);
  }

  // save channel read state with TTL
  async setChannelRead(userId: number, channelId: number, data: any): Promise<void> {
    await this.storage.putRedisTTL(`${this.channelReadPrefix}:${userId}:${channelId}`, data, CHANNEL_READ_TTL_SECONDS);
  }

  // remove channel read state
  async removeChannelRead(userId: number, channelId: number): Promise<void> {
    await this.storage.deleteRedis(`${this.channelReadPrefix}:${userId}:${channelId}`);
  }

  // get all channel reads for a user (pattern matching)
  async getAllChannelReadsForUser(userId: number): Promise<Record<string, any>> {
    return this.storage.listRedisWithKeys(`${this.channelReadPrefix}:${userId}:*`);
  }
}
