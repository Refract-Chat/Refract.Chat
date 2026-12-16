import type { IChannel, IFriendsSort, IUserSimple, IUserStatus } from "@refract-chat/sdk";
import { getPrivateChannelDisplayName } from "../../lib/channelNames.ts";
import { getUserDisplayName } from "../../lib/userNames.ts";

export interface ConversationEntry {
  key: string;
  name: string;
  channel?: IChannel;
  user?: IUserSimple;
  memberCount: number;
  isFriend: boolean;
  /** someone in it is not a friend */
  withStranger: boolean;
  isInbox: boolean;
  online: boolean;
  lastActivity: number;
}

/** someone's live status (hooks/usePresence usePresenceLookup); without one, their record's own is used */
export type StatusLookup = (userId: number) => { activeStatus: IUserStatus } | undefined;

/** Online, idle or busy: someone who could answer, as the lists count "online". */
export function isAround(user: IUserSimple | undefined, statusOf?: StatusLookup): boolean {
  if (!user) return false;
  const status = statusOf?.(user.id)?.activeStatus ?? ("activeStatus" in user ? user.activeStatus : undefined);
  return ["online", "idle", "busy", "dnd"].includes(String(status));
}

/** A group stays a group even when one of its members is already a friend. */
export function buildConversations(
  channels: readonly IChannel[],
  friends: IUserSimple[],
  currentUserId: number | undefined,
  activity: Record<number, number>,
  sort: IFriendsSort = "recent",
  statusOf?: StatusLookup,
): ConversationEntry[] {
  const friendIds = new Set(friends.map((friend) => friend.id));
  const directPeers = new Set<number>();
  const entries: ConversationEntry[] = channels.flatMap((channel) => {
    const peers = channel.members?.filter((member) => member.userId !== currentUserId) ?? [];
    const user =
      peers.length === 1 ? (peers[0].user ?? friends.find((friend) => friend.id === peers[0].userId)) : undefined;
    if (peers.length === 1) directPeers.add(peers[0].userId);
    // Remember hidden direct chats too, so the fallback friend row cannot
    // quietly put the same person back in the conversation list.
    if (channel.hiddenAt) return [];
    const isFriend = !!user && friendIds.has(user.id);
    const withStranger = peers.some((peer) => !friendIds.has(peer.userId));
    return [
      {
        key: `channel-${channel.id}`,
        name:
          channel.name || (user && getUserDisplayName(user)) || getPrivateChannelDisplayName(channel, currentUserId),
        channel,
        user,
        memberCount: channel.members?.length ?? 0,
        isFriend,
        withStranger,
        isInbox: channel.messagingRefusal !== "messaging_blocked" && withStranger,
        online: peers.some((peer) => isAround(peer.user, statusOf)),
        lastActivity: activity[channel.id] ?? 0,
      },
    ];
  });
  friends.forEach((user) => {
    if (directPeers.has(user.id)) return;
    entries.push({
      key: `friend-${user.id}`,
      name: getUserDisplayName(user),
      user,
      memberCount: 2,
      isFriend: true,
      withStranger: false,
      isInbox: false,
      online: isAround(user, statusOf),
      lastActivity: 0,
    });
  });
  return entries.sort((a, b) => {
    if (sort === "online" && a.online !== b.online) return Number(b.online) - Number(a.online);
    if (sort !== "name" && a.lastActivity !== b.lastActivity) return b.lastActivity - a.lastActivity;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.key.localeCompare(b.key);
  });
}

/**
 * Every friend once, with their direct chat when it is in view, for the friends
 * home. A friend whose chat is hidden stays listed without it, so opening them
 * goes through getting the chat again, which brings it back.
 */
export function buildFriendEntries(
  friends: IUserSimple[],
  channels: readonly IChannel[],
  currentUserId: number | undefined,
  activity: Record<number, number>,
  statusOf?: StatusLookup,
): ConversationEntry[] {
  const direct = new Map<number, IChannel>();
  channels.forEach((channel) => {
    const peers = channel.members?.filter((member) => member.userId !== currentUserId) ?? [];
    // a group is never someone's direct chat, even with only one friend in it
    if (peers.length !== 1) return;
    const known = direct.get(peers[0].userId);
    // two chats with one person should not happen; the one in view wins
    if (!known || (known.hiddenAt && !channel.hiddenAt)) direct.set(peers[0].userId, channel);
  });
  return friends
    .map((user) => {
      const channel = direct.get(user.id);
      return {
        key: `friend-${user.id}`,
        name: getUserDisplayName(user),
        channel: channel && !channel.hiddenAt ? channel : undefined,
        user,
        memberCount: 2,
        isFriend: true,
        withStranger: false,
        isInbox: false,
        online: isAround(user, statusOf),
        lastActivity: channel ? (activity[channel.id] ?? 0) : 0,
      };
    })
    .sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        b.lastActivity - a.lastActivity ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
        a.key.localeCompare(b.key),
    );
}
