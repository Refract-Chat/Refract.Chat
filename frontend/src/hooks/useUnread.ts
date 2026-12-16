import { useCallback, useRef, useSyncExternalStore } from "react";

import { unreadStore, type IChannelReadState, type UnreadView } from "../lib/stores/unreadStore";

/**
 * Unread badges and read positions, as lib/stores/unreadStore keeps them. The
 * per-channel and per-server hooks render again only when that one count
 * changes, so a message in one channel redraws only that channel's badge.
 */
function useViewValue<T>(select: (view: UnreadView) => T): T {
  const getSnapshot = useCallback(() => select(unreadStore.view()), [select]);
  return useSyncExternalStore(unreadStore.subscribeView, getSnapshot);
}

type Badge = { unread: number; mentions: number };
const NO_BADGE: Badge = { unread: 0, mentions: 0 };

/** one badge, with one subscription; the same object until either count changes */
function useBadge(unreadOf: (view: UnreadView) => number, mentionsOf: (view: UnreadView) => number): Badge {
  const held = useRef(NO_BADGE);
  return useViewValue(
    useCallback(
      (view: UnreadView) => {
        const unread = unreadOf(view);
        const mentions = mentionsOf(view);
        if (held.current.unread !== unread || held.current.mentions !== mentions) held.current = { unread, mentions };
        return held.current;
      },
      [unreadOf, mentionsOf],
    ),
  );
}

/** a channel's unread and mention badges, as shown: muted conversations and suppressed mentions at zero */
export function useChannelUnread(channelId: number | null | undefined): Badge {
  return useBadge(
    useCallback((view: UnreadView) => (channelId == null ? 0 : (view.unreadByChannel[channelId] ?? 0)), [channelId]),
    useCallback((view: UnreadView) => (channelId == null ? 0 : (view.mentionsByChannel[channelId] ?? 0)), [channelId]),
  );
}

/** a server's unread and mention badges, as shown */
export function useServerUnread(serverId: number | null | undefined): Badge {
  return useBadge(
    useCallback((view: UnreadView) => (serverId == null ? 0 : (view.unreadByServer[serverId] ?? 0)), [serverId]),
    useCallback((view: UnreadView) => (serverId == null ? 0 : (view.mentionsByServer[serverId] ?? 0)), [serverId]),
  );
}

const privateUnread = (view: UnreadView) => view.privateUnreadCount;
const privateMentions = (view: UnreadView) => view.privateMentionCount;
const totalUnread = (view: UnreadView) => view.totalUnreadCount;

/** unread and mentions across direct messages, and everything unread for the window title */
export function useUnreadTotals() {
  return {
    privateUnreadCount: useViewValue(privateUnread),
    privateMentionCount: useViewValue(privateMentions),
    totalUnreadCount: useViewValue(totalUnread),
  };
}

const wholeView = (view: UnreadView) => view;

/** every badge, for views that weigh them all against each other; renders again on any change */
export function useUnreadOverview(): UnreadView {
  return useViewValue(wholeView);
}

/**
 * One part of the view, such as every channel's unread count or every
 * server's; renders again only when that part changes, not for the others.
 * For lists that sort, filter or total by it.
 */
export function useUnreadPart<K extends keyof UnreadView>(part: K): UnreadView[K] {
  return useViewValue(useCallback((view: UnreadView) => view[part], [part]));
}

/** how far this user has read a channel, and what is unread after it */
export function useReadState(channelId: number | null | undefined): IChannelReadState | undefined {
  const getSnapshot = useCallback(
    () => (channelId == null ? undefined : unreadStore.readState(channelId)),
    [channelId],
  );
  return useSyncExternalStore(unreadStore.subscribe, getSnapshot);
}

/** every read state held, by channel */
export function useReadStates(): Readonly<Record<number, IChannelReadState>> {
  return useSyncExternalStore(unreadStore.subscribe, unreadStore.readStates);
}
