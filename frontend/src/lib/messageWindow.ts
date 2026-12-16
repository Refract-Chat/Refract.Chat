export const MAX_VISIBLE_MESSAGES = 300;

type WindowMessage = { id: number; createdAt?: number | string; isPending?: boolean; isFailed?: boolean };

const timeOf = (item: WindowMessage) => {
  const value = typeof item.createdAt === "number" ? item.createdAt : Date.parse(item.createdAt ?? "");
  return Number.isFinite(value) ? value : item.id;
};

/** Keep a pageable window; unfinished sends belong to the user and are never evicted. */
export function boundMessageWindow<T extends WindowMessage>(
  items: T[],
  keep: "oldest" | "latest" = "latest",
  limit = MAX_VISIBLE_MESSAGES,
): { items: T[]; droppedOlder: boolean; droppedNewer: boolean } {
  if (items.length <= limit) return { items, droppedOlder: false, droppedNewer: false };
  const protectedItems = new Set(items.filter((item) => item.id < 0 || item.isPending || item.isFailed));
  // REST history may be newest-first while live arrivals are appended. Choose
  // a chronological window without depending on the source array's ordering.
  const settled = items
    .filter((item) => !protectedItems.has(item))
    .sort((a, b) => timeOf(a) - timeOf(b) || a.id - b.id);
  const available = Math.max(0, limit - protectedItems.size);
  const selected = available > 0 ? (keep === "oldest" ? settled.slice(0, available) : settled.slice(-available)) : [];
  const kept = new Set(selected);
  const bounded = items.filter((item) => protectedItems.has(item) || kept.has(item));
  const dropped = bounded.length !== items.length;
  return {
    items: dropped ? bounded : items,
    droppedOlder: dropped && keep === "latest",
    droppedNewer: dropped && keep === "oldest",
  };
}

type Pane = "primary" | "secondary";
const viewports = new Map<string, Map<symbol, boolean>>();

/** A mounted reader owns one small follow-state record; scrolling never rerenders the application context. */
export function registerMessageViewport(channelId: number, pane: Pane) {
  const key = `${pane}:${channelId}`;
  const token = Symbol();
  const readers = viewports.get(key) ?? new Map<symbol, boolean>();
  let active = true;
  readers.set(token, true);
  viewports.set(key, readers);
  return {
    setFollowing(following: boolean) {
      if (active) readers.set(token, following);
    },
    dispose() {
      if (!active) return;
      active = false;
      readers.delete(token);
      if (readers.size === 0) viewports.delete(key);
    },
  };
}

/** whether every reader of a channel, in one pane or (without one) in either, is following its latest messages */
export function isFollowingMessageWindow(channelId: number, pane?: Pane): boolean {
  const panes: Pane[] = pane ? [pane] : ["primary", "secondary"];
  // Data-only readers and the first load start at the latest page. If two
  // copies share a pane, protect any reader who has scrolled into history.
  return panes.every((name) => [...(viewports.get(`${name}:${channelId}`)?.values() ?? [])].every(Boolean));
}
