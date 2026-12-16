import { unreadStore } from "./stores/unreadStore";

/**
 * Reading: moving a read position, clearing a channel's or a server's badges,
 * and reading the counts again. Each writes through the API and puts the
 * answer in lib/stores/unreadStore. Both panes of a split view read through
 * these, so they share one read position per channel.
 */
export const unreadActions = {
  markMessageAsRead: unreadStore.markMessageAsRead,
  markChannelRead: unreadStore.markChannelRead,
  markServerRead: unreadStore.markServerRead,
  refreshUnreadCounts: unreadStore.refresh,
};
