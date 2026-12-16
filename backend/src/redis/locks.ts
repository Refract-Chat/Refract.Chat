import { randomUUID } from "node:crypto";

import redisStorage from "./redis";

/** Waiting longer than this for a lock is a failure the caller can retry. */
export class LockTimeoutError extends Error {
  constructor(key: string) {
    super(`timed out waiting for lock ${key}`);
  }
}

// only the holder's token may extend or release a lock
const RENEW = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) end return 0`;
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `work` while holding a lock that every backend process respects.
 *
 * The lock expires after `ttlMs` if its holder dies, and is extended while
 * `work` runs, so a long job keeps it and a crashed one doesn't keep it
 * forever. Waiting gives up after `waitMs` with a LockTimeoutError.
 */
export async function withLock<T>(
  key: string,
  work: () => Promise<T>,
  options: { ttlMs?: number; waitMs?: number } = {},
): Promise<T> {
  const { ttlMs = 30_000, waitMs = 60_000 } = options;
  const client = redisStorage.client;
  const name = `refract:lock:${key}`;
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  let delay = 10;
  while ((await client.set(name, token, { NX: true, PX: ttlMs })) !== "OK") {
    if (Date.now() > deadline) throw new LockTimeoutError(key);
    await sleep(delay + Math.random() * delay);
    delay = Math.min(delay * 2, 250);
  }
  const renewal = setInterval(() => {
    client.eval(RENEW, { keys: [name], arguments: [token, String(ttlMs)] }).catch(() => undefined);
  }, ttlMs / 3);
  renewal.unref?.();
  try {
    return await work();
  } finally {
    clearInterval(renewal);
    await client.eval(RELEASE, { keys: [name], arguments: [token] }).catch(() => undefined);
  }
}
