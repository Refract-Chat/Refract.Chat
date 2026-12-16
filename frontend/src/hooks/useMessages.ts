import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { IChannelPin } from "@refract-chat/sdk";

import { useSocket } from "../contexts/SocketContext";
import { bindChannelActions, type ChannelActions } from "../lib/messageActions";
import { messageStore, NO_MESSAGES, type ChannelMessages } from "../lib/stores/messageStore";
import { useStoreValue } from "./useStoreValue";

/** a channel's messages and how its load is going (lib/stores/messageStore) */
export function useChannelMessages(channelId: number | null | undefined): ChannelMessages {
  return useStoreValue(messageStore, channelId, NO_MESSAGES);
}

/**
 * Show a channel: hold it, so it is kept current, and open it. A layout
 * effect, so the list is swapped before the browser paints rather than letting
 * a frame through with the new channel's header above the previous channel's
 * messages. Nothing is shown while `allowed` is false (an 18+ warning stands).
 * It reads nothing, so the caller does not render for each message: the view
 * showing them reads them with `useChannelMessages`.
 */
export function useHoldOpenChannel(channelId: number | null, allowed = true): void {
  useLayoutEffect(() => {
    if (channelId === null || !allowed) return;
    const release = messageStore.hold(channelId);
    void messageStore.open(channelId);
    return release;
  }, [channelId, allowed]);
}

/** whether a channel's history is loading; its messages arriving render nothing here */
export function useIsChannelLoading(channelId: number | null): boolean {
  const loading = useCallback(() => channelId !== null && messageStore.get(channelId).loading, [channelId]);
  return useSyncExternalStore(messageStore.subscribe, loading);
}

/** a channel's pins; its messages arriving render nothing here */
export function useChannelPins(channelId: number | null | undefined): readonly IChannelPin[] {
  const pins = useCallback(
    () => (channelId == null ? NO_MESSAGES.pins : messageStore.get(channelId).pins),
    [channelId],
  );
  return useSyncExternalStore(messageStore.subscribe, pins);
}

/** what people do to a channel's messages (lib/messageActions), bound to it and to this socket */
export function useChannelActions(channelId: number | null | undefined): ChannelActions {
  const { socket } = useSocket();
  return useMemo(
    () => bindChannelActions(channelId ?? null, (event, data) => socket.emit(event, data)),
    [channelId, socket],
  );
}
