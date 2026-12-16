import { createClient } from "redis";

/** Prepare only a Redis target already validated by the isolated test harness. */
export async function prepareTestRedis(url, { flush = true, timeoutMs = 30_000, signal } = {}) {
  signal?.throwIfAborted();
  const redis = createClient({
    url,
    socket: { connectTimeout: Math.min(5_000, timeoutMs), reconnectStrategy: () => 250 },
  });
  let lastError;
  redis.on("error", (error) => (lastError = error));
  let timer;
  let abort;
  try {
    await Promise.race([
      (async () => {
        await redis.connect();
        if (flush) await redis.flushDb();
        else await redis.ping();
      })(),
      new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => {
          reject(
            new Error(
              `Test Redis was not ready at ${url} within ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`,
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    // Destroy also cancels reconnects and a stalled handshake/command. QUIT
    // would itself wait indefinitely when a test service is unresponsive.
    if (redis.isOpen) redis.destroy();
  }
}
