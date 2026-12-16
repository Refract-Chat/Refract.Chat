// Catching a channel's message list up after the socket was down.

import type { IMessage } from "@refract-chat/sdk";

const timeOf = (message: IMessage) =>
  typeof message.createdAt === "number" ? message.createdAt : Date.parse(String(message.createdAt));

const inOrder = (a: IMessage, b: IMessage) => timeOf(a) - timeOf(b) || a.id - b.id;

export type LatestPageCatchUp = {
  /** held messages that the page shows were deleted while away */
  deletedIds: Set<number>;
  /** the list with the page folded in; a state updater, so live events since the request are kept */
  fold: (current: IMessage[]) => IMessage[];
};

/**
 * Messages sent while the socket was down never arrive over it, so after a
 * reconnect the channel's newest page is fetched and folded into the list.
 *
 * `before` is the list as it stood when the request went out. A row that
 * changed or went since then did so through a live event newer than the page,
 * so it stands. Held rows that the page lacks within its span were deleted
 * while away. Returns null when the page does not reach back to anything held:
 * more was missed than one page, and the channel has to load afresh.
 */
export function catchUpWithLatestPage(
  before: IMessage[],
  page: IMessage[],
  pageSize: number,
): LatestPageCatchUp | null {
  // pending and failed sends have negative ids and are not the server's
  const held = before.filter((message) => message.id > 0);
  // a full page is only the newest messages; a shorter one is the whole channel
  const full = page.length >= pageSize;
  let pageStart = full ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  if (full) for (const message of page) pageStart = Math.min(pageStart, timeOf(message));
  let heldEnd = Number.NEGATIVE_INFINITY;
  for (const message of held) heldEnd = Math.max(heldEnd, timeOf(message));
  if (full && !(pageStart <= heldEnd)) return null;

  const fetched = new Map(page.map((message) => [message.id, message]));
  const heldBefore = new Map(before.map((message) => [message.id, message]));
  // messages sharing the page's oldest moment may have been cut off by its limit,
  // so only later ones count as deleted
  const deletedIds = new Set(
    held.filter((message) => !fetched.has(message.id) && timeOf(message) > pageStart).map((message) => message.id),
  );

  const fold = (current: IMessage[]) => {
    const currentIds = new Set(current.map((message) => message.id));
    // new to the list: neither there now nor held before (which would mean deleted live since)
    const arrived = page.filter((message) => !currentIds.has(message.id) && !heldBefore.has(message.id));
    const unclaimed = [...arrived];
    const kept = current.flatMap((message) => {
      const unchanged = heldBefore.get(message.id) === message;
      const fresh = fetched.get(message.id);
      if (fresh) return [unchanged ? { ...message, ...fresh } : message];
      if (unchanged && deletedIds.has(message.id)) return [];
      // a send still pending whose message the page brought: the page's copy replaces it
      if (message.isPending) {
        const claimed = unclaimed.findIndex(
          (item) => item.createdBy === message.createdBy && item.content === message.content,
        );
        if (claimed !== -1) {
          unclaimed.splice(claimed, 1);
          return [];
        }
      }
      return [message];
    });
    return [...kept, ...arrived].sort(inOrder);
  };

  return { deletedIds, fold };
}
