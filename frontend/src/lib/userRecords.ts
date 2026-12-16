/**
 * The same person is held in several places - the signed-in user from the
 * auth context, the user cache, member lists - and each is refreshed by
 * different events. These pick the current one without trusting the order
 * they were combined in.
 */

/** what a profile change touches; always taken from the newest copy */
export const PROFILE_FIELDS = ["username", "displayName", "avatarShape", "icon", "banner", "turbo"] as const;

type UserRecord = { updatedAt?: string | null } & Record<string, unknown>;

const updatedAtMs = (record: UserRecord | null | undefined) => {
  const time = record?.updatedAt ? Date.parse(record.updatedAt) : NaN;
  return Number.isNaN(time) ? -Infinity : time;
};

/**
 * `overlay` spread over `base`, as before, except that the profile fields
 * come from whichever of the two was updated last. A member-list copy made at
 * sign-in therefore no longer hides a picture saved since then, and a cache
 * entry the socket refreshed wins over an auth record nobody re-read.
 */
export function mergeUserRecords<T extends UserRecord>(base: T, overlay: Partial<T> | null | undefined): T;
export function mergeUserRecords<T extends UserRecord>(
  base: T | null | undefined,
  overlay: Partial<T> | null | undefined,
): T | undefined;
export function mergeUserRecords<T extends UserRecord>(
  base: T | null | undefined,
  overlay: Partial<T> | null | undefined,
): T | undefined {
  if (!base) return (overlay as T | null | undefined) ?? undefined;
  if (!overlay) return base;
  const merged = { ...base, ...overlay } as T;
  const newest = updatedAtMs(base) > updatedAtMs(overlay as UserRecord) ? base : overlay;
  for (const field of PROFILE_FIELDS) {
    if (field in newest) (merged as Record<string, unknown>)[field] = newest[field as keyof typeof newest];
  }
  if (newest.updatedAt) merged.updatedAt = newest.updatedAt;
  return merged;
}
