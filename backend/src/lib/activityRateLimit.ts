import { ACTIVITY_MESSAGES_PER_SECOND } from "@refract-chat/sdk";

// a couple of seconds' worth, for bursts
const CAPACITY = ACTIVITY_MESSAGES_PER_SECOND * 2;

/**
 * Activity messages each person may send, shared by all their connections to
 * this process: a page can send as fast as it likes, and someone with several
 * tabs open must not multiply the allowance.
 */
const buckets = new Map<number, { tokens: number; at: number }>();

/** whether the user may send another activity message now; takes it if so */
export function takeActivityToken(userId: number, now = Date.now()): boolean {
  const bucket = buckets.get(userId) ?? { tokens: CAPACITY, at: now };
  bucket.tokens = Math.min(CAPACITY, bucket.tokens + ((now - bucket.at) / 1000) * ACTIVITY_MESSAGES_PER_SECOND);
  bucket.at = now;
  buckets.set(userId, bucket);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/** their last connection here closed */
export function forgetActivityTokens(userId: number) {
  buckets.delete(userId);
}
