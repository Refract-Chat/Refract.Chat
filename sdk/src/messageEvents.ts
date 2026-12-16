import type {
  ICustomEmoji,
  IMessage,
  IMessagePoll,
  IMessageReaction,
  IMessageServerInvite,
  IUserSimple,
  MessageHiddenReason,
} from "./types/api.base.js";
import { SocketEventType, type SocketEventValue } from "./types/socket.js";

/**
 * The socket events that change messages, as a client can rely on them. A
 * payload is untyped at runtime, so `parseMessageEvent` reads each one once
 * and drops what doesn't fit; everything after that works on these shapes.
 */
export interface MessageEvents {
  added: { message: IMessage };
  updated: MessageEdit;
  deleted: { messageId: number; channelId: number | null };
  inviteUpdated: { messageId: number; channelId: number | null; invite: IMessageServerInvite };
  pollUpdated: MessagePollTally;
  reactionAdded: MessageReactionChange;
  reactionRemoved: MessageReactionChange;
  pinned: { channelId: number; messageId: number };
  unpinned: { channelId: number; messageId: number };
  readStateUpdated: { channelId: number; lastReadAt: string; unreadCount: number; mentionCount: number };
  visibilityChanged: {
    channelId: number;
    authorId: number;
    since: number | null;
    hiddenReason: MessageHiddenReason | null;
  };
}

export type MessageEventKind = keyof MessageEvents;

/** an edit as it lands on the message; the mention fields replace the old ones, absent included */
export type MessageEdit = Pick<
  IMessage,
  "content" | "mentionUserIds" | "mentionDirectUserIds" | "mentionRoleUserIds" | "mentionEveryone"
> & { messageId: number; isEdited: boolean };

/** new tallies for a poll; null where the payload said nothing usable */
export type MessagePollTally = {
  messageId: number;
  channelId: number | null;
  votes: ReadonlyMap<number, number>;
  // only on the copy sent to the voter's own devices
  myOptionIds: ReadonlySet<number> | null;
  totalVoters: number | null;
  endsAt: string | null;
};

/** one person adding or taking back one reaction; `emoji` and `customEmojiId` only come with an addition */
export type MessageReactionChange = {
  channelId: number;
  messageId: number;
  userId: number;
  username: string;
  emojiKey: string;
  emoji: string | null;
  customEmojiId: number | null;
  customEmoji?: ICustomEmoji;
};

/** the socket event behind each kind */
export const MESSAGE_EVENT_TYPES: Readonly<Record<MessageEventKind, SocketEventValue>> = {
  added: SocketEventType.CHANNEL_MESSAGE_ADDED,
  updated: SocketEventType.CHANNEL_MESSAGE_UPDATED,
  deleted: SocketEventType.CHANNEL_MESSAGE_DELETED,
  inviteUpdated: SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED,
  pollUpdated: SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED,
  reactionAdded: SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED,
  reactionRemoved: SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED,
  pinned: SocketEventType.CHANNEL_MESSAGE_PINNED,
  unpinned: SocketEventType.CHANNEL_MESSAGE_UNPINNED,
  readStateUpdated: SocketEventType.CHANNEL_READ_STATE_UPDATED,
  visibilityChanged: SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED,
};

const recordOf = (value: unknown): Record<string, any> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, any>) : null;

/** a positive whole id, or null */
const idOf = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** a count that is missing or unreadable is none */
const countOf = (value: unknown): number => {
  const count = Number(value ?? 0);
  return Number.isNaN(count) ? 0 : count;
};

/** a list of ids as given: null stays null (ordinary messaging), anything else not a list is absent */
const idListOf = (value: unknown): number[] | null | undefined =>
  Array.isArray(value) ? value.map(Number) : value === null ? null : undefined;

type Parser<K extends MessageEventKind> = (payload: Record<string, any>) => MessageEvents[K] | null;

const parsers: { [K in MessageEventKind]: Parser<K> } = {
  added(payload) {
    const message = recordOf(payload.message) as IMessage | null;
    const channelId = idOf(message?.channelId);
    if (!message || channelId === null) return null;
    return { message: message.channelId === channelId ? message : { ...message, channelId } };
  },
  updated(payload) {
    const messageId = idOf(payload.messageId);
    if (messageId === null || typeof payload.content !== "string") return null;
    return {
      messageId,
      content: payload.content,
      mentionUserIds: idListOf(payload.mentionUserIds),
      mentionDirectUserIds: idListOf(payload.mentionDirectUserIds),
      mentionRoleUserIds: idListOf(payload.mentionRoleUserIds),
      mentionEveryone: typeof payload.mentionEveryone === "boolean" ? payload.mentionEveryone : undefined,
      isEdited: typeof payload.isEdited === "boolean" ? payload.isEdited : true,
    };
  },
  deleted(payload) {
    const messageId = idOf(payload.messageId);
    return messageId === null ? null : { messageId, channelId: idOf(payload.channelId) };
  },
  inviteUpdated(payload) {
    const messageId = idOf(payload.messageId);
    const invite = recordOf(payload.invite) as IMessageServerInvite | null;
    if (messageId === null || !invite) return null;
    return { messageId, channelId: idOf(payload.channelId), invite };
  },
  pollUpdated(payload) {
    const messageId = idOf(payload.messageId);
    if (messageId === null || !Array.isArray(payload.options)) return null;
    const totalVoters = Number(payload.totalVoters);
    return {
      messageId,
      channelId: idOf(payload.channelId),
      votes: new Map<number, number>(
        payload.options.map((option: any) => [Number(option?.id), Number(option?.votes) || 0]),
      ),
      myOptionIds: Array.isArray(payload.myOptionIds) ? new Set<number>(payload.myOptionIds.map(Number)) : null,
      totalVoters: Number.isFinite(totalVoters) ? totalVoters : null,
      endsAt: typeof payload.endsAt === "string" ? payload.endsAt : null,
    };
  },
  reactionAdded: (payload) => reactionChangeOf(payload),
  reactionRemoved: (payload) => reactionChangeOf(payload),
  pinned: (payload) => pinOf(payload),
  unpinned: (payload) => pinOf(payload),
  readStateUpdated(payload) {
    const channelId = idOf(payload.channelId);
    if (channelId === null || typeof payload.lastReadAt !== "string") return null;
    return {
      channelId,
      lastReadAt: payload.lastReadAt,
      unreadCount: countOf(payload.unreadCount),
      mentionCount: countOf(payload.mentionCount),
    };
  },
  visibilityChanged(payload) {
    const channelId = idOf(payload.channelId);
    const authorId = idOf(payload.authorId);
    if (channelId === null || authorId === null) return null;
    return {
      channelId,
      authorId,
      since: typeof payload.since === "number" ? payload.since : null,
      // a reason this client doesn't know yet still hides them; anything that isn't one shows them
      hiddenReason:
        typeof payload.hiddenReason === "string" && payload.hiddenReason
          ? (payload.hiddenReason as MessageHiddenReason)
          : null,
    };
  },
};

function reactionChangeOf(payload: Record<string, any>): MessageReactionChange | null {
  const channelId = idOf(payload.channelId);
  const messageId = idOf(payload.messageId);
  const userId = idOf(payload.userId);
  const emojiKey = payload.emojiKey;
  if (channelId === null || messageId === null || userId === null) return null;
  if (typeof emojiKey !== "string" || !emojiKey) return null;
  const customEmojiId = idOf(payload.customEmojiId);
  const supplied = recordOf(payload.customEmoji);
  const customEmoji =
    customEmojiId !== null &&
    idOf(supplied?.id) === customEmojiId &&
    typeof supplied?.name === "string" &&
    (supplied.media === null || typeof supplied.media?.url === "string")
      ? (supplied as ICustomEmoji)
      : null;
  return {
    channelId,
    messageId,
    userId,
    username: typeof payload.user?.username === "string" ? payload.user.username : "Unknown",
    emojiKey,
    emoji: typeof payload.emoji === "string" ? payload.emoji : null,
    customEmojiId,
    ...(customEmoji ? { customEmoji } : {}),
  };
}

function pinOf(payload: Record<string, any>): { channelId: number; messageId: number } | null {
  const channelId = idOf(payload.channelId);
  const messageId = idOf(payload.messageId);
  return channelId === null || messageId === null ? null : { channelId, messageId };
}

/** A channel-wide message event carries reactor identities, not a viewer-specific `me` flag. */
export function withReactionViewer<T extends IMessage>(message: T, viewerId: number | null | undefined): T {
  if (!message.reactions) return message;
  return {
    ...message,
    reactions: message.reactions.map((reaction) => ({
      ...reaction,
      me: viewerId != null && reaction.users.some((user) => Number(user.id) === viewerId),
    })),
  };
}

/** read one message event's payload, or null when it doesn't fit */
export function parseMessageEvent<K extends MessageEventKind>(kind: K, payload: unknown): MessageEvents[K] | null {
  const record = recordOf(payload);
  return record ? (parsers[kind] as Parser<K>)(record) : null;
}

// ==================== Applying them to messages ====================
// One version of each change, for live events and a client's own optimistic
// updates alike. Each returns what it was given when nothing changes.

/** someone's reaction counted; the viewer's own through `me`, anyone's through the names shown */
export function withReactor(
  reactions: IMessageReaction[],
  change: {
    emojiKey: string;
    emoji: string | null;
    customEmoji: ICustomEmoji | null;
    user: Pick<IUserSimple, "id" | "username">;
    isMe: boolean;
  },
): IMessageReaction[] {
  const existing = reactions.find((entry) => entry.emojiKey === change.emojiKey);
  if (!existing) {
    const { emojiKey, emoji, customEmoji, user, isMe } = change;
    return [...reactions, { emojiKey, emoji, customEmoji, count: 1, me: isMe, users: [user] }];
  }
  // already counted, e.g. our own addition echoed back
  if ((change.isMe && existing.me) || existing.users?.some((user) => user.id === change.user.id)) return reactions;
  return reactions.map((entry) =>
    entry === existing
      ? {
          ...entry,
          count: entry.count + 1,
          me: entry.me || change.isMe,
          users: [...(entry.users ?? []), change.user],
        }
      : entry,
  );
}

/** someone's reaction taken back; one that was never counted changes nothing */
export function withoutReactor(
  reactions: IMessageReaction[],
  change: { emojiKey: string; userId: number; isMe: boolean },
): IMessageReaction[] {
  const existing = reactions.find((entry) => entry.emojiKey === change.emojiKey);
  if (!existing || (change.isMe && !existing.me)) return reactions;
  if (existing.users && !existing.users.some((user) => user.id === change.userId)) return reactions;
  return reactions
    .map((entry) =>
      entry === existing
        ? {
            ...entry,
            count: Math.max(0, entry.count - 1),
            me: change.isMe ? false : entry.me,
            users: (entry.users ?? []).filter((user) => user.id !== change.userId),
          }
        : entry,
    )
    .filter((entry) => entry.count > 0);
}

/** a poll with new tallies; which answers are the viewer's changes only when the event says */
export function withPollTally(poll: IMessagePoll, tally: MessagePollTally): IMessagePoll {
  return {
    ...poll,
    options: poll.options.map((option) => ({
      ...option,
      votes: tally.votes.get(option.id) ?? option.votes,
      me: tally.myOptionIds ? tally.myOptionIds.has(option.id) : option.me,
    })),
    totalVoters: tally.totalVoters ?? poll.totalVoters,
    endsAt: tally.endsAt ?? poll.endsAt,
  };
}

/** a message as edited */
export function withEdit<T extends IMessage>(message: T, edit: MessageEdit): T {
  return {
    ...message,
    content: edit.content,
    mentionUserIds: edit.mentionUserIds,
    mentionDirectUserIds: edit.mentionDirectUserIds,
    mentionRoleUserIds: edit.mentionRoleUserIds,
    mentionEveryone: edit.mentionEveryone,
    isEdited: edit.isEdited,
  };
}

/** a message carrying an invite, as the invite now stands */
export function withInvite<T extends IMessage>(message: T, invite: IMessageServerInvite): T {
  return { ...message, invite, inviteStatus: invite.status };
}

/**
 * Whether hiding or showing an author's messages changes this one. Hiding
 * leaves an existing reason alone; showing clears any.
 */
export function isAffectedByVisibility(message: IMessage, change: MessageEvents["visibilityChanged"]): boolean {
  return (
    Number(message.channelId) === change.channelId &&
    Number(message.createdBy) === change.authorId &&
    (change.since === null || Number(message.createdAt) >= change.since) &&
    (change.hiddenReason === null ? !!message.hiddenReason : !message.hiddenReason)
  );
}

/** a message hidden or shown again, at `at` (ISO) */
export function withVisibility<T extends IMessage>(
  message: T,
  change: MessageEvents["visibilityChanged"],
  at: string = new Date().toISOString(),
): T {
  if (!isAffectedByVisibility(message, change)) return message;
  return { ...message, hiddenReason: change.hiddenReason, hiddenAt: change.hiddenReason ? at : null };
}
