/** Older clients omit a payload. New clients report elapsed idle time, never a client clock. */
export function clientActivityTimestamp(data: unknown, now = Date.now()): number | null {
  if (data === undefined) return now;
  if (!data || typeof data !== "object" || !("idleMs" in data)) return null;
  const idleMs = data.idleMs;
  if (typeof idleMs !== "number" || !Number.isFinite(idleMs) || idleMs < 0) return null;
  return now - Math.min(idleMs, 24 * 60 * 60_000);
}
