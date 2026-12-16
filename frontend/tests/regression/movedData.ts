import { useServerLoad, useStartupStatus } from "../../src/hooks/useAppStatus";
import { usePermissions } from "../../src/hooks/usePermissions";
import {
  useCurrentChannel,
  useCurrentServer,
  useSelectedChannelId,
  useSelectedServerId,
} from "../../src/hooks/useSelection";
import { useCurrentUser } from "../../src/hooks/useCurrentUser";
import { useReadState, useReadStates, useUnreadOverview } from "../../src/hooks/useUnread";
import { shouldNotifyForMessage } from "../../src/lib/messageAttention";
import { appStore } from "../../src/lib/stores/appStore";
import { unreadStore } from "../../src/lib/stores/unreadStore";
import { unreadActions } from "../../src/lib/unreadActions";
import { selectionStore } from "../../src/lib/stores/selectionStore";
import { useChannelActions, useChannelMessages } from "../../src/hooks/useMessages";
import { messageActions } from "../../src/lib/messageActions";

/**
 * What the old data context carried, read from where it lives now: what is
 * open (src/lib/stores/selectionStore), what the app is loading (appStore),
 * permissions (src/hooks/usePermissions), unread badges and read positions
 * (unreadStore), and the open channel's messages (messageStore,
 * messageActions). Fields and functions keep the names and shapes they had
 * there, bound to the open channel and the signed-in user, so specs keep
 * driving them through `regression.data`.
 */
export function useMovedData() {
  const startup = useStartupStatus();
  const serverLoad = useServerLoad();
  const currentUser = useCurrentUser();
  const selectedChannelId = useSelectedChannelId();
  const entry = useChannelMessages(selectedChannelId);
  const actions = useChannelActions(selectedChannelId);
  return {
    messages: entry.items,
    sortedMessages: entry.items,
    pinnedMessages: entry.pinnedIds,
    channelPins: entry.pins,
    isLoadingOlderMessages: entry.loadingOlder,
    hasMoreOlderMessages: entry.hasMoreOlder,
    isLoadingNewerMessages: entry.loadingNewer,
    hasMoreNewerMessages: entry.hasMoreNewer,
    initialScrollTargetMessageId: entry.initialScrollTargetMessageId,
    pendingJumpMessageId: entry.pendingJumpMessageId,
    isMessageContextWindow: entry.contextWindow,
    isLoadingChannelMessages: entry.loading,
    channelDataError: entry.error,
    channelAccessDenied: entry.accessDenied,
    ...actions,
    retryChannelDataLoad: actions.retryLoad,
    applyMessageInvite: messageActions.applyInvite,
    applyMessagePoll: messageActions.applyPoll,
    ...useUnreadOverview(),
    channelReadStateByChannel: useReadStates(),
    currentChannelReadState: useReadState(selectedChannelId) ?? null,
    markChannelRead: unreadActions.markChannelRead,
    markServerRead: unreadActions.markServerRead,
    refreshUnreadCounts: unreadActions.refreshUnreadCounts,
    markMessageAsRead: (messageId: number, createdAt: number) =>
      selectedChannelId === null
        ? Promise.resolve()
        : unreadActions.markMessageAsRead(selectedChannelId, messageId, createdAt),
    shouldNotifyForMessage: (message: Parameters<typeof shouldNotifyForMessage>[0]) =>
      shouldNotifyForMessage(message, currentUser, unreadStore.notificationSettings()),
    selectedServerId: useSelectedServerId(),
    selectedChannelId,
    currentServer: useCurrentServer(),
    currentChannel: useCurrentChannel(),
    selectServer: selectionStore.selectServer,
    selectChannel: selectionStore.selectChannel,
    isLoadingInitialData: startup.loading,
    initialDataError: startup.error,
    retryInitialDataLoad: appStore.startup.retry,
    isLoadingServerData: serverLoad.loading,
    serverDataError: serverLoad.error,
    retryServerDataLoad: appStore.serverLoad.retry,
    ...usePermissions(),
  };
}
