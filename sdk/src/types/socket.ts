import {
  IChannel,
  ICustomEmoji,
  IChannelCategory,
  IChannelNotificationSetting,
  IServerNotificationSetting,
  IOwnBadge,
  IUserFull,
  IUserSimple,
  ISoundboardSound,
  ISoundboardCategory,
  IMessage,
  IMessageServerInvite,
  IServer,
  IServerRole,
  MessageHiddenReason,
} from "./api.base";
import { TimeStampEpochMsec } from "./global";
import { IUserStatus, IChannelStreamType, IClientKind, IMobilePlatform } from "./const";

/*
events are only sent to users who:

- are currently online (have active socket connections)
- have permission to access the resource (server/channel membership)
*/

// ==================== Live Channel Data ====================

/** Optional client:active payload. Omitted by older clients when the user is active. */
export type ClientActiveEvent = { idleMs: number; foreground?: boolean };

export type IStreamMeta = {
  streamType: IChannelStreamType;
  streamData: any; // contains livekit data types
};

// used for list of users in livekit
export type IChannelLiveUser = {
  isBot?: boolean;
  id: number;
  guid: string;

  username: string;

  isMuted: boolean; // audio muted state
  isDeaf: boolean; // audio deafened state
  isAfk?: boolean; // inactive for the server's configured voice AFK timeout

  streams: IStreamMeta[]; // media types user is currently sharing

  /** "mobile" for someone in the call from the mobile app; absent for the desktop app or a browser */
  client?: IClientKind;
};

// used for users typing in a channel
export type IChannelTypingUser = {
  userId: number;
  userGuid: string;

  username: string;
  /** The last typing heartbeat expires at this time. Optional for older servers. */
  expiresAt?: number;
};

// combined data type for a channel as a whole
export type IChannelLive = {
  channelId: number;
  channelGuid: string;
  /** the server the channel is in; null or absent for a private conversation */
  serverId?: number | null;

  users: IChannelLiveUser[]; // users in channel with their stream/state properties
  typing: IChannelTypingUser[]; // array of users currently typing

  lastUpdated: TimeStampEpochMsec;
};

// ==================== User Status Update ====================

/**
 * Extracted status fields sent over socket to subscribers
 * Subset of user profile for efficient presence updates
 */
export type IUserStatusUpdate = {
  userId: number;
  activeStatus: IUserStatus;
  mobilePlatform?: IMobilePlatform | null;
  statusMessage: string | null;
  statusEmoji: string | null;
  timestamp: TimeStampEpochMsec;
};

/**
 * Someone's public details changed. `user` carries what everyone may see (no
 * status), and a client that has their profile open fetches it again.
 */
export type IUserProfileUpdatedEvent = {
  userId: number;
  user: IUserSimple;
};

/** Someone's badges changed; clients showing their profile fetch it again. */
export type IUserBadgesChangedEvent = {
  userId: number;
};

/**
 * You were just given a badge, by someone or by its auto-assign rule. Clients
 * show it like a game achievement, then mark it seen; one given while you were
 * away is still unseen when you come back, so it shows then instead.
 */
export type IBadgeAwardedEvent = {
  badge: IOwnBadge;
};

/** A badge's definition changed or it was deleted; every profile showing it is out of date. */
export type IBadgeUpdatedEvent = {
  badgeId: number;
  serverId: number;
  deleted: boolean;
};

/** A server's soundboard changed; carries the whole list, which is small. */
export type ISoundboardUpdatedEvent = {
  serverId: number;
  sounds: ISoundboardSound[];
  categories?: ISoundboardCategory[];
  /** Where Uncategorized sits among the categories; omitted means last. */
  uncategorizedPosition?: number;
};

/** Why the server ended this socket's session; sent just before it disconnects. */
export type ISessionRevokedEvent = {
  reason: "session_expired_or_revoked" | "session_revoked" | "credentials_changed";
};

// Socket event types (all events that can be sent/received)
export const SocketEventType = {
  SESSION_REVOKED: "session:revoked",
  INSTANCE_SETTINGS_CHANGED: "instance:settings:changed",
  // Client -> Server Events (trigger server-side actions/broadcasts)
  TYPING_START: "typing:start", // User is typing in a channel (triggers CHANNEL_TYPING broadcast)
  TYPING_STOP: "typing:stop", // User stopped typing (triggers CHANNEL_TYPING broadcast)
  CLIENT_ACTIVE: "client:active", // The user touched this client lately; holds their phone's pushes back while they are at it

  // Server -> Client: User Events
  USER_STATUS: "user:status", // User status changed (broadcast to friends)
  USER_UPDATE: "user:update", // User record changed
  USER_PROFILE_UPDATED: "user:profile:updated", // Someone changed their name, pictures or profile (sent to them and their live-status subscribers)
  USER_BADGES_CHANGED: "user:badges:changed", // Someone was given a badge, lost one, or hid one (sent to them and their live-status subscribers)
  BADGE_UPDATED: "badge:updated", // A badge was renamed, redrawn or deleted (server members, or everyone for instance badges)
  BADGE_AWARDED: "badge:awarded", // You were given a badge, by hand or by its auto-assign rule (sent to your own devices)
  SOUNDBOARD_UPDATED: "server:soundboard:updated", // A server's soundboard sounds were added, changed or removed (server members)
  CALENDAR_UPDATED: "server:calendar:updated", // A server event was created, changed or deleted
  CALENDAR_REMINDER: "calendar:reminder", // Private system reminder for a tagged attendee
  CALENDAR_REMINDERS_UPDATED: "calendar:reminders:updated", // A reminder was snoozed or dismissed on another device
  CALENDAR_READ_UPDATED: "calendar:read:updated", // The user's new-event badge changed on another device
  CALENDAR_INVITATIONS_UPDATED: "calendar:invitations:updated", // Private invitation inbox or response changed
  PEER_SETTING_UPDATED: "user:peer:setting:updated", // Settings held about another user changed (sent to the holder's own devices)
  NOTIFICATION_SETTING_UPDATED: "user:notification:setting:updated", // A server or channel notification setting changed (sent to the holder's own devices)

  // Server -> Client: Role & Permission Events
  SERVER_ROLES_UPDATED: "server:roles:updated", // A role was created, edited, deleted or reordered: the whole list (server members)
  SERVER_MEMBER_ROLES_UPDATED: "server:member:roles:updated", // Members were given or lost roles: their roles now (server members)
  USER_PERMISSIONS_CHANGED: "server:user:permissions:changed", // Whether you can still see a server (sent only to the members whose access may have changed)

  // Server -> Client: Friend Events
  FRIEND_REQUEST: "friend:request", // Friendship request received
  FRIEND_ACCEPT: "friend:accept", // Friend request accepted
  FRIEND_REMOVE: "friend:remove", // Friend removed
  USER_BLOCK_CHANGED: "user:block:changed", // A block between two users was added or lifted (sent to both of them)
  FEDERATION_DELIVERY_UPDATED: "federation:delivery:updated", // What another instance did with a friend request or message this user sent there (sent to the sender's own devices)
  FEDERATION_QUEUED_MESSAGE_UPDATED: "federation:queued:updated", // A message held here for a channel on an instance that couldn't be reached was queued, sent, given up on or discarded (sent to its writer's own devices)

  // Server -> Client: Server Events
  SERVER_JOINED: "server:joined", // Current user added to a server
  SERVER_UPDATED: "server:updated", // Server details changed
  SERVER_DELETED: "server:deleted", // The owner deleted a server (sent to everyone who was in it)
  SERVER_CHANNELS_UPDATED: "server:channels:updated", // Complete channel/category structure updated (broadcast to server members)
  SERVER_MEMBER_JOINED: "server:member:joined", // User added to server (broadcast to members)
  SERVER_MEMBER_LEFT: "server:member:left", // User removed from server (broadcast to members)
  SERVER_MEMBER_UPDATED: "server:member:updated", // A member's nickname changed (broadcast to members)
  SERVER_MEMBER_TIMEOUT_UPDATED: "server:member:timeout:updated", // A member was timed out, or their timeout lifted (broadcast to members)
  MODERATION_NOTICE: "moderation:notice", // A moderator sent this user a message with an action (sent to that user)

  // Server -> Client: Channel Events
  CHANNEL_MEMBER_LEFT: "channel:member:left", // User removed from channel
  CHANNEL_PRIVATE_CREATED: "channel:private:created", // Current user added to private channel
  CHANNEL_PRIVATE_VISIBILITY_CHANGED: "channel:private:visibility:changed", // You hid, showed or deleted a direct message (sent to your own devices)
  CHANNEL_CREATED: "channel:created", // New channel created (broadcast to server members)
  CHANNEL_TYPING: "channel:typing", // Typing members in channel changed (broadcast to channel members)
  CHANNEL_MESSAGE_ADDED: "channel:message:added", // Message added (broadcast to channel members)
  CHANNEL_MESSAGE_UPDATED: "channel:message:updated", // Message updated
  CHANNEL_MESSAGE_INVITE_UPDATED: "channel:message:invite:updated", // A server invite in a message was accepted, declined or voided
  CHANNEL_MESSAGE_DELETED: "channel:message:deleted", // Message deleted
  CHANNEL_MESSAGES_VISIBILITY_CHANGED: "channel:messages:visibility:changed", // Someone's messages were hidden (a ban) or shown again
  CHANNEL_MESSAGE_PINNED: "channel:message:pinned", // Message pinned
  CHANNEL_MESSAGE_UNPINNED: "channel:message:unpinned", // Message unpinned
  CHANNEL_MESSAGE_REACTION_ADDED: "channel:message:reaction:added", // Reaction added to a message
  CHANNEL_MESSAGE_REACTION_REMOVED: "channel:message:reaction:removed", // Reaction removed from a message
  CHANNEL_MESSAGE_POLL_UPDATED: "channel:message:poll:updated", // Someone voted in a poll, or it was ended early
  CHANNEL_READ_STATE_UPDATED: "channel:read:state:updated", // Channel read state updated (broadcast to user's devices)
  CHANNEL_BUZZ: "channel:buzz", // Someone sent `/buzz` in a private channel (sent to the other members)

  // Server -> Client: Channel Room Events
  CHANNEL_ROOM_STARTED: "channel:room:started", // Voice/video call room started
  CHANNEL_ROOM_FINISHED: "channel:room:finished", // Voice/video call room finished

  CHANNEL_PARTICIPANT_JOINED: "channel:participant:joined", // User joined call room
  CHANNEL_PARTICIPANT_LEFT: "channel:participant:left", // User left call room
  CHANNEL_LIVE_UPDATED: "channel:live:updated", // Who is in a call, and what they share, was re-read from the voice server

  CHANNEL_CALL_RINGING: "channel:call:ringing", // Someone started a call in a private channel (sent to the other members)
  VOICE_MOVE_REQUESTED: "voice:move:requested", // Sent only to the member being moved.
  VOICE_ACCESS_REVOKED: "voice:access:revoked",
  VOICE_DISCONNECTED: "voice:disconnected", // This user was taken out of a call, by a moderator or by joining another on another device (sent only to them)
  CHANNEL_CALL_CANCELLED: "channel:call:cancelled", // The caller gave up before anyone answered

  // Server -> Client: Channel Room Media Events
  CHANNEL_USER_AUDIO_START: "channel:user:audio:start", // User started audio
  CHANNEL_USER_AUDIO_STOP: "channel:user:audio:stop", // User stopped audio
  CHANNEL_USER_WEBCAM_START: "channel:user:webcam:start", // User started webcam
  CHANNEL_USER_WEBCAM_STOP: "channel:user:webcam:stop", // User stopped webcam
  CHANNEL_USER_SCREEN_START: "channel:user:screen:start", // User started screen share
  CHANNEL_USER_SCREEN_STOP: "channel:user:screen:stop", // User stopped screen share

  // Activities: web apps a call opens together (see types/activity.ts)
  ACTIVITY_SESSION_UPDATED: "activity:session:updated", // A call's activity started, was joined or left, or ended (channel viewers)
  ACTIVITY_SEND: "activity:send", // Client -> Server: an activity's message for the others in it
  ACTIVITY_MESSAGE: "activity:message", // An activity's message from someone else in it (its participants)
} as const;

export type SocketEventValue = (typeof SocketEventType)[keyof typeof SocketEventType];

// Base socket event structure
export type SocketEvent<T = any> = {
  type: (typeof SocketEventType)[keyof typeof SocketEventType];
  payload: T;
  timestamp: number;
};

// ==================== Role & Permission Events ====================
// What someone may do in a server is sent in parts, each by the event that
// owns it, so no change makes every member read everything again:
// - the roles themselves: SERVER_ROLES_UPDATED, to every member;
// - who holds which: SERVER_MEMBER_ROLES_UPDATED, to every member;
// - the channels each person can see, with their masks: SERVER_CHANNELS_UPDATED,
//   to each member on their own;
// - whether they can see the server at all: USER_PERMISSIONS_CHANGED, only to
//   the members whose access may have changed.

/** every role in a server, in order, after one was created, edited, deleted or moved */
export type ServerRolesUpdatedEvent = {
  serverId: number;
  roles: IServerRole[];
};

/** these members' roles, as they now stand */
export type ServerMemberRolesUpdatedEvent = {
  serverId: number;
  members: Array<{ userId: number; roles: IServerRole[] }>;
};

/**
 * Your access to a server may have changed. `visible` false means it no longer
 * shows for you (you can see none of its channels); true for one you could not
 * see before means it shows again, and the server list is read for it.
 */
export type UserPermissionsChangedEvent = {
  serverId: number;
  visible: boolean;
};

// ==================== Channel Structure Changes ====================

/** the channels and categories this member can see, each channel with their permission mask */
export type ServerChannelsUpdatedEvent = {
  serverId: number;
  channels: IChannel[];
  categories: IChannelCategory[];
};

/** a server's details changed: no members, which have events of their own */
export type ServerUpdatedEvent = {
  server: Omit<IServer, "members">;
};

// ==================== Block Events ====================

/**
 * Sent to both people when a block between them is added or lifted, so a
 * direct message between them can switch to or from read-only without a reload.
 *
 * `userId` is always the *other* person from the recipient's point of view.
 * `blocked` reflects whether any block now exists between the two in either
 * direction, not just the one that changed.
 */
export type UserBlockChangedEvent = {
  userId: number;
  blocked: boolean;
};

// ==================== Call Events ====================

/**
 * Sent to every other member of a private channel the moment someone asks for a
 * call token, so their client can ring.
 *
 * Deliberately raised from the token request rather than from LiveKit's
 * participant webhook: the webhook only lands once the caller has actually
 * negotiated with the media server, which is both slower and dependent on the
 * webhook being reachable at all.
 */
export type ChannelCallRingingEvent = {
  channelId: number;
  channelGuid: string;

  caller: {
    id: number;
    guid: string;
    username: string;
  };

  startedAt: TimeStampEpochMsec;
};

export type ChannelCallCancelledEvent = {
  channelId: number;
  channelGuid: string;
  callerId: number;
};

// ==================== Buzz Events ====================

/**
 * Sent to the other members of a private channel when someone types `/buzz`,
 * the MSN-style nudge: the recipient's window shakes.
 *
 * Private channels only, and rate limited per sender per channel on the server
 * - a nudge that could be aimed at a whole server channel, or repeated freely,
 * is a griefing tool rather than a greeting.
 */
export type ChannelBuzzEvent = {
  channelId: number;
  channelGuid: string;

  sender: {
    id: number;
    guid: string;
    username: string;
  };

  sentAt: TimeStampEpochMsec;
};

// ==================== Channel Read State Events ====================

export type ChannelReadStateUpdatedEvent = {
  channelId: number;
  userId: number;
  unreadCount: number;
  mentionCount: number;
  lastReadAt: string; // ISO timestamp
};

// ==================== Moderation Events ====================

export type ServerMemberTimeoutUpdatedEvent = SocketEvent<{
  serverId: number;
  userId: number;
  timeoutUntil: string | null; // null when lifted
}>;

/** Why the server took this user out of a call. Absent for a moderator's removal, or their access ending. */
export const VoiceDisconnectReason = {
  /** They joined another call on another of their devices: a person is in one call at a time. */
  JOINED_ELSEWHERE: "joined_elsewhere",
} as const;
export type IVoiceDisconnectReason = (typeof VoiceDisconnectReason)[keyof typeof VoiceDisconnectReason];

export type VoiceDisconnectedEvent = SocketEvent<{
  channelId: number;
  reason?: IVoiceDisconnectReason;
}>;

// ==================== Server Deletion ====================

/**
 * Sent to everyone who was in a server when its owner deletes it. The name is
 * carried because by the time this arrives there is nothing left to look up.
 */
export type ServerDeletedEvent = {
  serverId: number;
  serverName: string;
  // null when an instance admin deleted it
  deletedBy: { id: number; username: string } | null;
};

// ==================== Notification Settings ====================

export type ServerMemberUpdatedEvent = {
  serverId: number;
  userId: number;
  nickname: string | null;
};

// ==================== Message Events ====================
// Clients read these through `parseMessageEvent` (messageEvents.ts), which
// drops a payload that doesn't fit rather than trusting it.

/** A message was posted, forwarded or relayed into a channel, with its author. */
export type ChannelMessageAddedEvent = {
  message: IMessage;
};

/** A message was edited. It names no channel: update whichever holds the message. */
export type ChannelMessageUpdatedEvent = {
  messageId: number;
  content: string;
  isEdited?: boolean;
  editedAt?: TimeStampEpochMsec;
  mentionUserIds?: number[] | null;
  mentionDirectUserIds?: number[] | null;
  mentionRoleUserIds?: number[] | null;
  mentionEveryone?: boolean;
};

export type ChannelMessageDeletedEvent = {
  messageId: number;
  channelId: number;
};

/** A server invite in a message was accepted, declined or voided. */
export type ChannelMessageInviteUpdatedEvent = {
  channelId: number;
  messageId: number;
  invite: IMessageServerInvite;
};

export type ChannelMessageReactionAddedEvent = {
  channelId: number;
  messageId: number;
  userId: number;
  user: Pick<IUserSimple, "id" | "username">;
  emojiKey: string;
  emoji: string | null;
  customEmojiId: number | null;
  /** Included for federated emoji that are not in the viewer's local picker. */
  customEmoji?: ICustomEmoji | null;
};

export type ChannelMessageReactionRemovedEvent = {
  channelId: number;
  messageId: number;
  userId: number;
  emojiKey: string;
};

export type ChannelMessagePinnedEvent = {
  channelId: number;
  messageId: number;
  pinnedBy: number;
  pinnedAt: TimeStampEpochMsec;
};

export type ChannelMessageUnpinnedEvent = {
  channelId: number;
  messageId: number;
};

/**
 * One author's messages in a channel were hidden or shown again. Described
 * rather than listed, since a ban can hide thousands: every message by
 * `authorId` from `since` on (epoch ms; null for all of them) now carries
 * `hiddenReason`, or none when it is null.
 */
export type ChannelMessagesVisibilityChangedEvent = {
  channelId: number;
  authorId: number;
  since: number | null;
  hiddenReason: MessageHiddenReason | null;
};

/**
 * A poll's tallies changed, or it was ended early. Counts only, never who
 * chose what: `myOptionIds` is added only to the copy sent to the voter's own
 * devices, so their other windows show what they picked.
 */
export type ChannelMessagePollUpdatedEvent = {
  channelId: number;
  messageId: number;
  options: { id: number; votes: number }[];
  totalVoters: number;
  endsAt: string;
  myOptionIds?: number[];
};

/**
 * You hid or showed a direct message, on this device or another: where it now
 * stands in your own list. Only ever sent to your own devices.
 */
export type ChannelPrivateVisibilityChangedEvent = {
  channelId: number;
  hiddenAt: string | null;
  clearedAt: string | null;
};

/** one of the two is set: whichever setting changed, as it now stands */
export type NotificationSettingUpdatedEvent = {
  server?: IServerNotificationSetting;
  channel?: IChannelNotificationSetting;
};
