import { RedisStorage } from "./redis";

/**
 * The per-sender, per-channel cooldown on `/buzz`.
 *
 * Kept server side rather than in the client because the once-a-minute limit is
 * the only thing standing between a nudge and a way to rattle someone's window
 * continuously; a client-side timer is a suggestion, not a limit.
 *
 * A plain key with a TTL, claimed with SET NX: the key existing *is* the
 * cooldown, so there is no counter to reconcile and it expires on its own.
 */
export default class BuzzCooldownStore {
  private storage: RedisStorage;
  private prefix = "buzz_cooldown";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  private key(userId: number, channelId: number): string {
    return `${this.prefix}:${userId}:${channelId}`;
  }

  /**
   * Take the cooldown if it is free.
   *
   * Returns whether the buzz may proceed, and how long until the next one is
   * allowed. NX makes the check and the claim a single atomic step, so two
   * buzzes racing each other cannot both win.
   *
   * `cooldownSeconds` is passed in rather than read here, because it is an
   * instance setting the operator controls and this store should not depend on
   * where that setting comes from.
   */
  async claim(
    userId: number,
    channelId: number,
    cooldownSeconds: number,
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const key = this.key(userId, channelId);

    const claimed = await this.storage.client.set(key, Date.now().toString(), {
      NX: true,
      EX: cooldownSeconds,
    });

    if (claimed) {
      return { allowed: true, retryAfterSeconds: cooldownSeconds };
    }

    const ttl = await this.storage.client.ttl(key);

    // a key that expired between the SET and the TTL reports -2; treat the
    // cooldown as over rather than reporting a negative wait
    return { allowed: false, retryAfterSeconds: ttl > 0 ? ttl : 0 };
  }
}
