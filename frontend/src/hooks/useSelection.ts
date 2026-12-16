import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { IChannel } from "@refract-chat/sdk";

import { selectionStore } from "../lib/stores/selectionStore";
import type { ServerRecord } from "../lib/stores/serverStore";
import { useChannel } from "./useChannels";
import { useConversation } from "./useConversations";
import { useServer } from "./useServers";

/**
 * A conversation shown beside the open one (a split pane): inside it, "the
 * open server" and "the open channel" mean the pane's, so the ordinary
 * channel components draw it without changing what is open. `channel` is the
 * pane's own copy, kept while its server's channels are still on their way.
 */
export interface ConversationScopeValue {
  serverId: number | null;
  channelId: number;
  channel: IChannel | undefined;
}

const ConversationScopeContext = createContext<ConversationScopeValue | null>(null);

export function ConversationScope({ value, children }: { value: ConversationScopeValue; children: ReactNode }) {
  return createElement(ConversationScopeContext.Provider, { value }, children);
}

/** the pane this component is drawn in, if any */
export const useConversationScope = () => useContext(ConversationScopeContext);

const selectedServerId = () => selectionStore.get().serverId;
const selectedChannelId = () => selectionStore.get().channelId;

/** the open server: a split pane's own, else the one open here */
export function useSelectedServerId(): number | null {
  const scope = useConversationScope();
  const open = useSyncExternalStore(selectionStore.subscribe, selectedServerId);
  return scope ? scope.serverId : open;
}

/** the open channel or conversation: a split pane's own, else the one open here */
export function useSelectedChannelId(): number | null {
  const scope = useConversationScope();
  const open = useSyncExternalStore(selectionStore.subscribe, selectedChannelId);
  return scope ? scope.channelId : open;
}

/** the open server's record */
export function useCurrentServer(): ServerRecord | undefined {
  return useServer(useSelectedServerId());
}

/** the open channel, from its server's channels or this user's conversations */
export function useCurrentChannel(): IChannel | undefined {
  const scope = useConversationScope();
  const channelId = useSelectedChannelId();
  const serverChannel = useChannel(channelId);
  const conversation = useConversation(channelId);
  return serverChannel ?? conversation ?? scope?.channel;
}
