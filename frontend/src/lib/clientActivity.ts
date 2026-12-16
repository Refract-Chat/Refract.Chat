import type { ClientActiveEvent } from "@refract-chat/sdk";

export const ACTIVITY_REPORT_INTERVAL_MS = 30_000;

/** Report elapsed idle time, so reconnecting or a delayed timer cannot look like fresh input. */
export function createClientActivityReporter(options: {
  isConnected: () => boolean;
  getSystemIdleSeconds: () => Promise<number | null>;
  emit: (data: ClientActiveEvent) => void;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let lastInputAt = now();
  let lastReportAt = -Infinity;
  let pending = false;
  let stopped = false;

  const report = async () => {
    if (stopped || pending || !options.isConnected()) return;
    pending = true;
    try {
      const systemIdleSeconds = await options.getSystemIdleSeconds().catch(() => null);
      if (stopped || !options.isConnected()) return;
      const at = now();
      const inputIdleMs = Math.max(0, at - lastInputAt);
      const nativeIdleMs =
        systemIdleSeconds !== null && Number.isFinite(systemIdleSeconds) && systemIdleSeconds >= 0
          ? systemIdleSeconds * 1000
          : Infinity;
      options.emit({ idleMs: Math.min(inputIdleMs, nativeIdleMs) });
      lastReportAt = at;
    } finally {
      pending = false;
    }
  };

  return {
    report,
    touch() {
      const at = now();
      const resumed = at - lastInputAt >= ACTIVITY_REPORT_INTERVAL_MS;
      lastInputAt = at;
      // The first input after being away should stop phone pushes immediately.
      if (resumed || at - lastReportAt >= ACTIVITY_REPORT_INTERVAL_MS) void report();
    },
    stop() {
      stopped = true;
    },
  };
}
