import { mostRecentUnreadConversation, type IChannel } from "@refract-chat/sdk";

import { serverUnreadNotification } from "./serverUnreadNotification.ts";

type ServerUnreadInput = Parameters<typeof serverUnreadNotification>[0];
export type ServerUnreadNotification = NonNullable<ReturnType<typeof serverUnreadNotification>>;

/** a private conversation to open, or a server notification to open as its dock button would */
export type LatestUnread =
  | { kind: "conversation"; channelId: number }
  | { kind: "server"; notification: ServerUnreadNotification };

/**
 * The newest unread conversation, for local control's notifications key, which
 * does what clicking the navigation dock's newest unread button does
 * (components/shell/ShellNavigation):
 *
 * 1. the newest direct message or group with unread messages or mentions, as
 *    mostRecentUnreadConversation orders them. Groups count, though the dock
 *    gives only one-to-one messages a button, because the key's count includes
 *    them and it must be able to reach everything it counts;
 * 2. otherwise the server channel with the newest unread message across every
 *    server, the call's own included. The notification comes back as the dock
 *    button that shows that channel has it: the call's server's own, or the one
 *    for every other server, so opening it dismisses what a click on that
 *    button would. A button dismissed earlier counts for nothing here, since
 *    the key goes by the counts and each press must make progress.
 *
 * Hidden conversations are left out, and muted ones too, since their counts
 * are zero or `isMuted` says so, as in the counts the key shows. So is a
 * conversation on screen, in either pane: one showing its newest message reads
 * what arrives as it arrives (components/TextChannelContent), the window
 * minimised or not, so there is nothing in it to open.
 * Null when there is nothing else unread.
 */
export function latestUnread({
  conversations,
  onScreen,
  callServerId,
  ...input
}: ServerUnreadInput & {
  conversations: readonly IChannel[];
  /** whether a conversation is open in a pane */
  onScreen: (channelId: number) => boolean;
  /** the server whose voice channel the user is in, which has a dock button of its own */
  callServerId: number | null;
}): LatestUnread | null {
  const conversation = mostRecentUnreadConversation(
    conversations.filter((channel) => !onScreen(channel.id)),
    input.unreadByChannel,
    input.mentionsByChannel,
  );
  if (conversation) return { kind: "conversation", channelId: conversation.id };

  const servers: ServerUnreadInput = {
    ...input,
    isMuted: (channelId, serverId) => onScreen(channelId) || input.isMuted(channelId, serverId),
  };
  const newest = serverUnreadNotification(servers);
  if (!newest || callServerId === null) return newest && { kind: "server", notification: newest };
  const inCallServer = newest.server.id === callServerId;
  const group = serverUnreadNotification({
    ...servers,
    servers: servers.servers.filter((server) => (server.id === callServerId) === inCallServer),
  });
  return { kind: "server", notification: group ?? newest };
}
