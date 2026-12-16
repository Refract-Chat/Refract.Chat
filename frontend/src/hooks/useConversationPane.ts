import { useMemo, useRef } from "react";
import type { IChannel } from "@refract-chat/sdk";

import { useServerScope } from "./useServerScope";
import { useServers } from "./useServers";
import { useServerChannels } from "./useChannels";
import { useSelectedServerId, type ConversationScopeValue } from "./useSelection";
import { useConversation } from "./useConversations";

/**
 * Which conversation the second pane of a split view shows. Its messages are
 * lib/stores/messageStore's, as the main view's are, and the ordinary channel
 * components draw it inside its `conversationScope`.
 *
 * A text channel of a server other than the open one (`serverId`) brings that
 * server's channels, roles and members with it, so it can sit beside a direct
 * message or another server's channel.
 */
export function useConversationPane(
  channelId: number,
  serverId: number | null = null,
): {
  channel: IChannel | undefined;
  /** the pane's server and channel, for hooks/useSelection inside it */
  conversationScope: ConversationScopeValue;
  /** the channel's server is still loading; it is not known yet whether the channel is there */
  waiting: boolean;
  /** its server could not be loaded */
  failed: boolean;
  retry: () => void;
} {
  const servers = useServers();
  // what is open beside the pane; this hook runs outside the pane's own scope
  const openServerId = useSelectedServerId();
  const openServerChannels = useServerChannels(openServerId);
  // a direct message pane's own conversation; a message in another renders nothing here
  const conversation = useConversation(serverId === null ? channelId : null);
  // the open server's channel needs nothing more; any other server's is loaded here
  const fromOpenServer =
    serverId === null || (serverId === openServerId && openServerChannels.some((item) => item.id === channelId));
  const scope = useServerScope(serverId, !fromOpenServer);
  const knownChannel = useRef<{ channelId: number; serverId: number | null; channel: IChannel } | null>(null);
  const resolvedChannel =
    serverId === null
      ? conversation
      : (fromOpenServer ? openServerChannels : scope.channels)?.find(
          (item) => item.id === channelId && (item.serverId ?? null) === serverId,
        );
  // Opening media on the left can move the main server before this pane's own
  // scope arrives. Keep its mounted reader and draft during that handover only;
  // a completed list, failed load or changed identity must replace the snapshot.
  const awaitingScope =
    !fromOpenServer &&
    serverId !== openServerId &&
    scope.channels === null &&
    !scope.failed &&
    servers.some((server) => server.id === serverId);
  if (knownChannel.current?.channelId !== channelId || knownChannel.current?.serverId !== serverId)
    knownChannel.current = null;
  if (resolvedChannel) knownChannel.current = { channelId, serverId, channel: resolvedChannel };
  else if (!awaitingScope) knownChannel.current = null;
  const channel = resolvedChannel ?? knownChannel.current?.channel;
  // "the open server" and "the open channel" inside the pane (hooks/useSelection)
  const conversationScope = useMemo<ConversationScopeValue>(
    () => ({ serverId, channelId, channel }),
    [serverId, channelId, channel],
  );

  return {
    channel,
    conversationScope,
    waiting: !channel && !fromOpenServer && !scope.failed && (scope.channels === null || scope.loading),
    failed: !channel && !fromOpenServer && scope.failed,
    retry: scope.retry,
  };
}
