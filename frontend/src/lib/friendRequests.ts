/**
 * Plain helpers for showing friend requests: which comes first, and how long
 * ago each was sent. Kept free of React so they can be tested on their own.
 */

interface DatedRequest {
  id: number;
  createdAt?: string | null;
}

const timeOf = (request: DatedRequest) => {
  const time = request.createdAt ? Date.parse(request.createdAt) : NaN;
  return Number.isFinite(time) ? time : null;
};

/**
 * Newest first, as the server returns them in no particular order and live
 * ones arrive at the end. Undated ones go last; the later id breaks a tie.
 */
export function sortRequestsNewestFirst<T extends DatedRequest>(requests: readonly T[]): T[] {
  return [...requests].sort((a, b) => {
    const at = timeOf(a);
    const bt = timeOf(b);
    if (at !== bt) {
      if (at === null) return 1;
      if (bt === null) return -1;
      return bt - at;
    }
    return b.id - a.id;
  });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "5 minutes ago", "yesterday", or after a week the date itself, as the
 * conversation rows show it. A clock running ahead reads as just now; null
 * when there is no telling.
 */
export function describeRequestAge(
  createdAt: string | null | undefined,
  now = Date.now(),
  locale?: string,
): string | null {
  const time = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(time)) return null;
  const elapsed = now - time;
  if (elapsed < 45_000) return "just now";
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  // rounded, but never up into the next unit's first step ("60 minutes ago")
  const ago = (unit: number, most: number) => -Math.min(most, Math.max(1, Math.round(elapsed / unit)));
  if (elapsed < HOUR) return relative.format(ago(MINUTE, 59), "minute");
  if (elapsed < DAY) return relative.format(ago(HOUR, 23), "hour");
  if (elapsed < 7 * DAY) return relative.format(ago(DAY, 6), "day");
  return new Date(time).toLocaleDateString(locale, { month: "short", day: "numeric" });
}
