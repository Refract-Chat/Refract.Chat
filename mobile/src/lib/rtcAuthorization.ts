export { waitForVoiceAuthorization } from "@refract-chat/sdk";

/**
 * Settle as `promise` does, or fail with `message` once `timeoutMs` has
 * passed. A join step stuck on something that never answers then ends in an
 * error someone can act on, rather than "Connecting…" for good.
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
