import { withLock } from "../redis/locks";

const chains = new Map<string, Promise<void>>();

/**
 * Run `work` once other work on the same copy has finished, in this process
 * and every other.
 *
 * A copy of a server or conversation changes from several directions at once:
 * a snapshot arriving, the owner removing people, one of our users leaving.
 * Left to race, two of those delete or rewrite the same rows together, which
 * SQLite refuses outright and other databases may deadlock over.
 *
 * Work in this process queues behind itself first, so only one of its jobs at
 * a time waits on the lock shared with other processes.
 */
export async function withCopyLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
  chains.set(key, mine);
  await previous;
  try {
    return await withLock(`copy:${key}`, work);
  } finally {
    release();
    if (chains.get(key) === mine) chains.delete(key);
  }
}
