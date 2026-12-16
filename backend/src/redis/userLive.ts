import { RedisStorage } from "./redis";
import { withLock } from "./locks";

import type { IMobilePlatform, IUserFull } from "@refract-chat/sdk";

export type DeviceActivity = { lastActiveAt: number; mobilePlatform: IMobilePlatform | null };

// a user will expire if not updated
const USER_LIVE_TTL_SECONDS = 60 * 60 * 1; // 1 hour
// Cleared on the last disconnect; this only covers a worker that died before it could.
// Long, so an idle but connected desktop never loses the phone it was last active on
const ACTIVE_DEVICE_TTL_SECONDS = 7 * 24 * 60 * 60;

export default class UserLiveStore {
  private storage: RedisStorage;
  private userLivePrefix: string = "user_live";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  // get live data for a user by userid (redis key)
  async getUserLive(userId: number): Promise<IUserFull | null> {
    return this.storage.getRedis(`${this.userLivePrefix}:${userId}`);
  }
  // save user live data
  async setUserLive(userId: number, user: IUserFull): Promise<void> {
    await this.storage.putRedisTTL(`${this.userLivePrefix}:${userId}`, user, USER_LIVE_TTL_SECONDS);
  }
  // remove user live data
  async removeUserLive(userId: number): Promise<void> {
    await this.storage.deleteRedis(`${this.userLivePrefix}:${userId}`);
  }

  // Separate from the expiring profile cache: an idle connected desktop must
  // not replace the last phone just because its socket or profile cache expired.
  async getLastActiveDevice(userId: number): Promise<DeviceActivity | null> {
    return this.storage.getRedis(`user_active_device:${userId}`);
  }

  async rememberActiveDevice(userId: number, activity: DeviceActivity): Promise<void> {
    // Reports can arrive on different backend workers. Compare actual input times
    // under one lock per user, so a delayed idle heartbeat cannot replace newer input;
    // at the same moment, a phone's report doesn't replace the desktop's.
    const key = `user_active_device:${userId}`;
    await withLock(`active-device:${userId}`, async () => {
      const current: DeviceActivity | null = await this.storage.getRedis(key);
      if (
        current &&
        (current.lastActiveAt > activity.lastActiveAt ||
          (current.lastActiveAt === activity.lastActiveAt && activity.mobilePlatform !== null))
      )
        return;
      await this.storage.putRedisTTL(key, activity, ACTIVE_DEVICE_TTL_SECONDS);
    });
  }

  async removeLastActiveDevice(userId: number): Promise<void> {
    await this.storage.deleteRedis(`user_active_device:${userId}`);
  }
}
