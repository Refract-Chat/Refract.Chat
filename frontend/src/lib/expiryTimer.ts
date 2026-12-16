// Browsers interpret larger timeout delays as signed 32-bit integers.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
// Wake just after an expiry rather than on a rounded timer boundary.
const EXPIRY_GRACE_MS = 50;

/** Recheck long-lived restrictions in bounded steps until they expire. */
export function expiryTimerDelay(expiresAt: number, now: number): number | null {
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  return Math.min(expiresAt - now + EXPIRY_GRACE_MS, MAX_TIMEOUT_MS);
}
