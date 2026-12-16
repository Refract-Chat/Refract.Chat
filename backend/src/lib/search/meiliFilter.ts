import type { MessageSearchFilter } from "./engine";

const safeInt = (value: number, label: string): number => {
  if (!Number.isSafeInteger(value)) throw new Error(`search filter: ${label} must be an integer`);
  return value;
};

/**
 * A Meilisearch filter expression for what a search may see.
 *
 * Only integers reach the expression, each checked, so nothing a user typed is
 * ever spliced into it. Returns null when the filter allows no channel at all:
 * the caller should not search rather than send an empty `IN []`.
 */
export function compileMeiliFilter(filter: MessageSearchFilter): string | null {
  const open: number[] = [];
  const bounded: string[] = [];

  for (const { channelId, after } of filter.channels) {
    const id = safeInt(channelId, "channelId");
    if (after === null || after === undefined) open.push(id);
    else bounded.push(`(channelId = ${id} AND createdAt > ${safeInt(after, "after")})`);
  }

  const scope = [...(open.length ? [`channelId IN [${open.join(", ")}]`] : []), ...bounded];
  if (scope.length === 0) return null;

  const clauses = [scope.length === 1 ? scope[0] : `(${scope.join(" OR ")})`];
  if (filter.authorId !== undefined) clauses.push(`authorId = ${safeInt(filter.authorId, "authorId")}`);
  if (filter.before !== undefined) clauses.push(`createdAt < ${safeInt(filter.before, "before")}`);
  if (filter.after !== undefined) clauses.push(`createdAt > ${safeInt(filter.after, "after")}`);

  return clauses.join(" AND ");
}

/** the filter as a predicate, for the in-memory engine; it must agree with `compileMeiliFilter` */
export function matchesFilter(
  document: { channelId: number; authorId: number | null; createdAt: number },
  filter: MessageSearchFilter,
): boolean {
  const scope = filter.channels.find((channel) => channel.channelId === document.channelId);
  if (!scope) return false;
  if (scope.after !== null && scope.after !== undefined && !(document.createdAt > scope.after)) return false;
  if (filter.authorId !== undefined && document.authorId !== filter.authorId) return false;
  if (filter.before !== undefined && !(document.createdAt < filter.before)) return false;
  if (filter.after !== undefined && !(document.createdAt > filter.after)) return false;
  return true;
}
