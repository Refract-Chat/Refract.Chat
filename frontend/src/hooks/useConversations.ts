import { useCallback, useSyncExternalStore } from "react";
import type { IChannel } from "@refract-chat/sdk";

import { conversationStore } from "../lib/stores/conversationStore";

/** this user's direct messages and groups; renders again only when one of them changes */
export function useConversations(): readonly IChannel[] {
  return useSyncExternalStore(conversationStore.subscribe, conversationStore.all);
}

/** which conversations there are; a new message in one renders nothing here */
export function useConversationIds(): readonly number[] {
  return useSyncExternalStore(conversationStore.subscribe, conversationStore.ids);
}

/** one conversation; renders again only when it changes */
export function useConversation(channelId: number | null | undefined): IChannel | undefined {
  const getSnapshot = useCallback(
    () => (channelId == null ? undefined : conversationStore.get(channelId)),
    [channelId],
  );
  return useSyncExternalStore(conversationStore.subscribe, getSnapshot);
}

/** whether the startup read of the list is on its way */
export function useConversationsLoading(): boolean {
  return useSyncExternalStore(conversationStore.subscribe, conversationStore.isLoading);
}

/**
 * Whether you already have a one-to-one conversation with someone. It can be
 * opened, and its history read, even when you may no longer send in it.
 */
export function useHasDirectConversation(userId: number | null | undefined): boolean {
  const getSnapshot = useCallback(
    () =>
      !!userId &&
      userId !== conversationStore.selfId() &&
      conversationStore
        .all()
        .some((channel) => channel.members?.length === 2 && channel.members.some((member) => member.userId === userId)),
    [userId],
  );
  return useSyncExternalStore(conversationStore.subscribe, getSnapshot);
}

/** why this user can't send in a one-to-one conversation (a block, or not being friends), or null */
export function useMessagingRefusal(channelId: number | null | undefined): IChannel["messagingRefusal"] {
  return useConversation(channelId)?.messagingRefusal ?? null;
}
