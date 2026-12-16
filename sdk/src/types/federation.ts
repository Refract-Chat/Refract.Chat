import type { IAvatarShape, IMediaType, IUserStatus, IMobilePlatform } from "./const.js";
import type { GUID, TimeStampEpochMsec, TimeStampISO } from "./global.js";
import type { IStreamMeta } from "./socket.js";
import type { IMessage, ServerInviteStatus } from "./api.base.js";

/**
 * Federation: how Refract instances talk to each other.
 *
 * The instance named in an object's GUID owns it, and is the only one that
 * changes it; other instances keep read-only copies. Users never sign in to
 * another instance: their home instance signs every request it makes for them,
 * and an instance may only act for users whose GUIDs name it.
 *
 * Objects are identified by GUID. Soundboard entries also carry the host's
 * numeric sound ID, scoped to their server GUID, for voice entrance attributes.
 * See https://refract.chat/docs/internals/federation-protocol for the protocol as a whole.
 */

export const FEDERATION_PROTOCOL_VERSION = "2.2.0";

/** Instances federate only within one major version of the protocol; there is no compatibility mode. */
export function isCompatibleFederationVersion(version: unknown): boolean {
  return typeof version === "string" && version.split(".")[0] === FEDERATION_PROTOCOL_VERSION.split(".")[0];
}

/**
 * How many of each channel's latest messages an instance is given when it
 * joins a server or conversation, or catches up on one. Older ones are asked
 * of the owner a page at a time as people scroll back.
 */
export const FEDERATION_RECENT_MESSAGES = 100;

/** Where an instance publishes its {@link IRefractWellKnown}. */
export const FEDERATION_WELL_KNOWN_PATH = "/.well-known/refract.json";

/** Served at `/.well-known/refract.json`: how other instances find and verify this one. */
export interface IRefractWellKnown {
  version: string;
  /** the instance domain, as it appears in its GUIDs, e.g. `chat.example.com` */
  base_url: string;
  /** base URL of its server-to-server API */
  federation_url: string;
  /** where calls on this instance connect */
  livekit_url: string | null;
  /** base64 SPKI DER of its Ed25519 signing key */
  public_key: string;
}

/** Headers on every signed server-to-server request (lowercase, as Node presents them). */
export const FEDERATION_HEADERS = {
  /** the sending instance's domain */
  instance: "refract-instance",
  /** the receiving instance's domain, so a request can't be replayed against another */
  target: "refract-target",
  /** when it was signed, ISO 8601; requests more than a few minutes off are refused */
  date: "refract-date",
  /** `sha-256=<base64>` of the body */
  digest: "refract-digest",
  /** the user it is made for, when there is one; their GUID must name the sender */
  actor: "refract-actor",
  /** base64 Ed25519 signature over the request's signing string */
  signature: "refract-signature",
} as const;

// ==================== Objects as they cross instances ====================

/**
 * A picture or file, named by its GUID. The instance the GUID names holds the
 * bytes, and any instance it trusts fetches them from it by that GUID; clients
 * only ever fetch them from their own instance, which keeps a copy.
 */
export interface IFederatedMediaRef {
  guid: GUID;
  mediaType: IMediaType;
  /** lowercase, without the dot */
  extension: string;
  fileName: string | null;
  /** in bytes, as the holder stored it */
  size: number;
}

/** Public profile details; viewer-specific mutuals, badges and preferences stay local. */
export interface IFederatedUserProfile {
  pronouns: string | null;
  bio: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  customCss: string | null;
}

/** A user, as their home instance describes them. */
export interface IFederatedUser {
  guid: GUID;
  /** their handle on their home instance, without the domain */
  username: string;
  displayName: string | null;
  avatarShape: IAvatarShape | null;

  turbo?: boolean;
  /**
   * An account a server's bot acts as, not a person. Only their own instance
   * says so. Absent from instances older than it, which leaves a copy's mark
   * as it is.
   */
  isBot?: boolean;
  /** their profile picture; null for the default */
  avatar: IFederatedMediaRef | null;
  /** their profile banner; null for none. Absent from instances older than it, which leaves a copy's as it is */
  banner?: IFederatedMediaRef | null;
  statusMessage: string | null;
  /** Included in direct lookups and profile changes; omitted from bulk member/history snapshots. */
  profile?: IFederatedUserProfile | null;
  updatedAt: TimeStampISO;
}

/** A role override on a channel or category. Masks are as `serializePermissions` writes them. */
export interface IFederatedRoleOverride {
  roleGuid: GUID;
  allowPermissionMask: string;
  denyPermissionMask: string;
}

export interface IFederatedRole {
  guid: GUID;
  name: string;
  color: string | null;
  position: number;
  systemKey: string | null;
  serverPermissionMask: string;
  defaultChannelPermissionMask: string;
}

export interface IFederatedCategory {
  guid: GUID;
  name: string;
  position: number;
  isPrivate: boolean;
  overrides: IFederatedRoleOverride[];
}

export interface IFederatedChannel {
  guid: GUID;
  /** null for a private conversation (a DM or group chat) */
  serverGuid: GUID | null;
  categoryGuid: GUID | null;
  type: string;
  name: string | null;
  description: string | null;
  position: number;
  isPrivate: boolean;
  slowModeSeconds: number;
  isNsfw?: boolean;
  userLimit: number;
  syncedWithCategory: boolean;
  createdByGuid: GUID | null;
  overrides: IFederatedRoleOverride[];
  /** when its owner made it: of two conversations with the same people, the older one is kept */
  createdAt: TimeStampISO;
}

export interface IFederatedServer {
  afkTimeoutSeconds?: number;
  /** The one welcome channel, named portably across instances. */
  welcomeChannelGuid?: GUID | null;
  guid: GUID;
  name: string;
  description: string | null;
  color: string | null;
  /** always one of the owning instance's users; null once their account is gone */
  ownerGuid: GUID | null;
  defaultRoleGuid: GUID | null;
  icon: IFederatedMediaRef | null;
  banner: IFederatedMediaRef | null;
  /** whether its calendar is on; its events stay with the owner, which is asked for them. Older owners omit it. */
  calendarsEnabled?: boolean;
}

export interface IFederatedServerMember {
  userGuid: GUID;
  nickname: string | null;
  timeoutUntil: TimeStampISO | null;
  roleGuids: GUID[];
}

export interface IFederatedChannelMember {
  userGuid: GUID;
  /** ADMIN for whoever started the conversation, MEMBER for everyone else */
  role: string;
}

/**
 * The whole of a server as its owner sees it. Sent on joining, and again
 * whenever its channels, roles or members change; a copy older than the one
 * held (by `version`) is ignored.
 */
export interface IFederatedServerSnapshot {
  version: TimeStampEpochMsec;
  server: IFederatedServer;
  roles: IFederatedRole[];
  categories: IFederatedCategory[];
  channels: IFederatedChannel[];
  members: IFederatedServerMember[];
  users: IFederatedUser[];
}

/** A DM or group chat, with everyone in it. */
export interface IFederatedPrivateChannelSnapshot {
  version: TimeStampEpochMsec;
  channel: IFederatedChannel;
  members: IFederatedChannelMember[];
  users: IFederatedUser[];
}

/**
 * A message as the channel's owner stored it. Mentions in `content` name
 * people and roles by GUID (`<@guid:user:example.com:...>`), and are turned
 * back into local ids where it lands.
 */
export interface IFederatedMessage {
  guid: GUID;
  channelGuid: GUID;
  authorGuid: GUID | null;
  /** Only channel-owner generated membership events may have no author. */
  systemType?: "member_joined" | "calendar_event_reminder" | null;
  content: string;
  replyToGuid: GUID | null;
  isEdited: boolean;
  isUrgent: boolean;
  mentionEveryone: boolean;
  /** everyone the message pings, however they came to be in it */
  mentionUserGuids: GUID[];
  /** of those, the people named directly, and those reached through a role */
  mentionDirectUserGuids: GUID[];
  mentionRoleUserGuids: GUID[];
  hiddenReason: string | null;
  /** files sent with it, held by the instance of whoever sent them */
  attachments: IFederatedMediaRef[];
  /** Authoritative reaction state, absent on older peers. Its version is independent of text edits. */
  reactions?: IFederatedReactionSnapshot;
  /** A recipient-only invitation, whose authority is its server's home instance. */
  invite?: IFederatedServerInvite | null;
  createdAt: TimeStampISO;
  updatedAt: TimeStampISO;
}

export interface IFederatedReactionEmoji {
  guid: GUID;
  name: string;
  media: IFederatedMediaRef;
}

export interface IFederatedReactionSnapshot {
  version: number;
  entries: {
    emoji: string | null;
    customEmoji: IFederatedReactionEmoji | null;
    userGuids: GUID[];
  }[];
  users: IFederatedUser[];
}

export interface IFederatedServerInvite {
  guid: GUID;
  /** `banner` is absent from older owners; a copy then keeps whatever it has. */
  server: { guid: GUID; name: string; icon: IFederatedMediaRef | null; banner?: IFederatedMediaRef | null };
  inviterGuid: GUID;
  inviteeGuid: GUID;
  status: ServerInviteStatus;
  updatedAt: TimeStampISO;
}

/** Who is in a call, for showing it on the instances of everyone who can see the channel. */
export interface IFederatedChannelLiveUser {
  userGuid: GUID;
  username: string;
  isMuted: boolean;
  isDeaf: boolean;
  isAfk?: boolean;
  streams: IStreamMeta[];
}

export interface IFederatedChannelLive {
  version: TimeStampEpochMsec;
  users: IFederatedChannelLiveUser[];
}

/** An entry of an instance's activity catalog (the web apps a call opens together), as another instance is told it. */
export interface IFederatedCallActivity {
  /** its id in its own instance's catalog: what starting it there names */
  id: number;
  name: string;
  url: string;
  description: string | null;
  revision: number;
}

/**
 * The activity open in a call, as the instance whose call it is tells the
 * others. Each participant is named by GUID, and by the id the activity's
 * page knows them as (the owning instance's own id for them), which every
 * instance's copy of the page must agree on.
 */
export interface IFederatedActivitySession {
  id: string;
  activity: IFederatedCallActivity;
  startedByGuid: GUID | null;
  startedAt: TimeStampEpochMsec;
  /** in the order they joined */
  participants: { userGuid: GUID; pageId: number }[];
}

/** What a page in an activity sent, on its way between instances. */
export interface IFederatedActivityMessage {
  fromGuid: GUID;
  /** from the instance whose call it is: who sent it, as the page knows them */
  fromPageId?: number;
  /** who it is for; everyone else in the activity when left out */
  toGuids?: GUID[];
  data: unknown;
}

/**
 * Activity messages for one session, in the order they were sent. To the
 * instance whose call it is: what the sender's own users' pages sent. From
 * it: what is for the receiver's users.
 */
export interface IFederationActivityRelayRequest {
  channelGuid: GUID;
  sessionId: string;
  messages: IFederatedActivityMessage[];
}

/** What is open in a call of ours, and the catalog it opens from, for a member's instance. */
export interface IFederationChannelActivityResponse {
  session: IFederatedActivitySession | null;
  /** the owner's clock when it read the session: a later update replaces it, an earlier one doesn't */
  version: TimeStampEpochMsec;
  activities?: IFederatedCallActivity[];
}

// ==================== Activities: events between instances ====================

/**
 * What each activity carries. State changes come from the instance that owns
 * the object; friendship and profile changes from the user's home instance.
 */
export interface IFederationActivityPayloads {
  /** someone's public profile changed; sent by their home instance */
  "user.updated": { user: IFederatedUser };
  /** `from` asked `toGuid` to be friends; `friendshipGuid` names it on both instances */
  "friend.requested": { from: IFederatedUser; toGuid: GUID; friendshipGuid: GUID };
  /** `by` accepted the request `requesterGuid` sent them */
  "friend.accepted": { by: IFederatedUser; requesterGuid: GUID; friendshipGuid: GUID };
  /** the friendship, or the request, between the two is gone */
  "friend.removed": { byGuid: GUID; otherGuid: GUID; friendshipGuid: GUID | null };
  "server.snapshot": { snapshot: IFederatedServerSnapshot };
  "server.soundboard.updated": IFederatedSoundboard;
  /** these users left or were removed; null `userGuids` means the server is gone */
  "server.removed": { serverGuid: GUID; userGuids: GUID[] | null };
  "server.invite.updated": { invite: IFederatedServerInvite };
  "channel.snapshot": { snapshot: IFederatedPrivateChannelSnapshot };
  /** these users left the conversation; null `userGuids` means it is gone */
  "channel.removed": { channelGuid: GUID; userGuids: GUID[] | null };
  /**
   * these users, of the sender's, were brought into a conversation they would
   * not be put in at home (a stranger's group, or with someone they blocked):
   * the owner takes them out again
   */
  "channel.members.declined": { channelGuid: GUID; userGuids: GUID[] };
  "message.created": { message: IFederatedMessage; author: IFederatedUser | null };
  "message.updated": { message: IFederatedMessage };
  "message.deleted": { messageGuid: GUID; channelGuid: GUID };
  "channel.live.updated": { channelGuid: GUID; live: IFederatedChannelLive };
  /** someone started a call in a conversation */
  "channel.call.ringing": { channelGuid: GUID; caller: IFederatedUser };
  /** nobody answered a call in a conversation, and its caller hung up: stop ringing */
  "channel.call.cancelled": { channelGuid: GUID; callerGuid: GUID | null };
  /**
   * something the owner of a call did to one of the receiver's users in it,
   * sent to their home instance to tell their client
   */
  "channel.call.user": {
    channelGuid: GUID;
    userGuid: GUID;
    kind: FederatedCallUserEvent;
    /** for `move_requested`: the channel they are asked to move to */
    toChannelGuid?: GUID;
    /** for `move_requested`: they may only be there for this call, without the permission to join it themselves */
    temporary?: boolean;
  };
  /** the actor started or stopped typing in a channel the receiver owns; sent by their home instance */
  "channel.typing.set": { channelGuid: GUID; typing: boolean };
  /** everyone typing in a channel, as its owner holds it */
  "channel.typing.updated": { channelGuid: GUID; users: IFederatedTypingUser[] };
  /** the actor buzzed a conversation the receiver owns; sent by their home instance */
  "channel.buzz.sent": { channelGuid: GUID };
  /** someone buzzed a conversation the sender owns: the receiver's members in it are shaken */
  "channel.buzz": { channelGuid: GUID; senderGuid: GUID };
  /** someone's presence changed; sent by their home instance */
  "user.presence.updated": IFederatedPresence;
  /**
   * an event in a server's calendar was made, changed or deleted. Events are
   * kept only by the owner: this tells the others' apps to ask for them again
   */
  "server.calendar.updated": { serverGuid: GUID; eventId: number; change: "created" | "updated" | "deleted" };
  /** the activity open in a call of the sender's changed, or closed (null) */
  "channel.activity.updated": {
    channelGuid: GUID;
    session: IFederatedActivitySession | null;
    version: TimeStampEpochMsec;
  };
}

/** What the owner of a call can do to someone from elsewhere in it, that their client must hear of. */
export type FederatedCallUserEvent = "disconnected" | "access_revoked" | "move_requested";

export interface IFederatedTypingUser {
  userGuid: GUID;
  username: string;
}

/**
 * Someone's presence. `masks` names those of the receiver's users this person
 * shows another status to; they also see no status message or emoji.
 */
export interface IFederatedPresence {
  userGuid: GUID;
  activeStatus: IUserStatus;
  mobilePlatform?: IMobilePlatform | null;
  statusMessage: string | null;
  statusEmoji: string | null;
  masks: { viewerGuid: GUID; status: IUserStatus }[];
}

export type FederationActivityType = keyof IFederationActivityPayloads;

export const FEDERATION_ACTIVITY_TYPES = [
  "user.updated",
  "friend.requested",
  "friend.accepted",
  "friend.removed",
  "server.snapshot",
  "server.soundboard.updated",
  "server.removed",
  "server.invite.updated",
  "channel.snapshot",
  "channel.removed",
  "channel.members.declined",
  "message.created",
  "message.updated",
  "message.deleted",
  "channel.live.updated",
  "channel.call.ringing",
  "channel.call.cancelled",
  "channel.call.user",
  "channel.typing.set",
  "channel.typing.updated",
  "channel.buzz.sent",
  "channel.buzz",
  "user.presence.updated",
  "channel.activity.updated",
  "server.calendar.updated",
] as const satisfies readonly FederationActivityType[];

/** A host's soundboard. Numeric sound IDs are scoped to serverGuid and retained for voice entrance attributes. */
export interface IFederatedSoundboard {
  serverGuid: GUID;
  version: number;
  /** Omitted by peers without category support. IDs remain scoped to serverGuid; in display order. */
  categories?: { id: number; guid: GUID; name: string }[];
  /** Where Uncategorized sits among the categories; omitted means last. */
  uncategorizedPosition?: number;
  sounds: {
    id: number;
    guid: GUID;
    categoryId?: number | null;
    name: string;
    emoji: string | null;
    volume: number;
    durationMs: number;
    media: IFederatedMediaRef;
    createdAt: TimeStampISO;
  }[];
}

/**
 * Activities about what is happening now rather than what is stored: who is
 * typing, in a call or online. Each is only worth applying while fresh, so a
 * receiver drops one older than {@link FEDERATION_EPHEMERAL_MAX_AGE_MS}, a
 * sender gives up on one past it, and neither is kept for an instance waiting
 * for an admin. The next one carries the state anyway.
 */
export const FEDERATION_EPHEMERAL_ACTIVITY_TYPES = [
  "channel.live.updated",
  "channel.call.ringing",
  "channel.call.cancelled",
  "channel.call.user",
  "channel.typing.set",
  "channel.typing.updated",
  "channel.buzz.sent",
  "channel.buzz",
  "user.presence.updated",
  "channel.activity.updated",
  "server.calendar.updated",
] as const satisfies readonly FederationActivityType[];

export const FEDERATION_EPHEMERAL_MAX_AGE_MS = 30_000;

export function isEphemeralFederationActivity(type: string): boolean {
  return (FEDERATION_EPHEMERAL_ACTIVITY_TYPES as readonly string[]).includes(type);
}

/** One event, delivered to another instance's inbox. */
export type IFederationActivity<T extends FederationActivityType = FederationActivityType> = {
  [K in T]: {
    /** `activity:<origin>:<uuid>`; the inbox ignores one it has seen */
    id: string;
    type: K;
    /** the sending instance's domain */
    origin: string;
    /** the user it is from, if any; their GUID must name the origin */
    actor: GUID | null;
    createdAt: TimeStampISO;
    payload: IFederationActivityPayloads[K];
  };
}[T];

/**
 * What an inbox did with one delivered activity: queued to be applied, held until an admin there
 * approves the sender, ignored (seen before, or stale), or rejected as malformed.
 */
export type FederationInboxStatus = "queued" | "held" | "ignored" | "rejected";

export interface IFederationInboxResult {
  id: string;
  status: FederationInboxStatus;
  reason?: string;
}

/** The answer to a delivery. `results` is absent from instances older than it. */
export interface IFederationInboxResponse {
  accepted: number;
  rejected: number;
  results?: IFederationInboxResult[];
}

/**
 * What became of something a person here sent to another instance, as far as this instance knows:
 * on its way, taken, retried, waiting for the instance to be back or for an administrator, or given up on.
 */
export type FederationDeliveryState = "pending" | "delivered" | "retrying" | "unavailable" | "held" | "failed";

/** What a delivery is about, for telling the person who sent it what became of it. */
export type FederationDeliveryKind = "friendship" | "message";

/**
 * `FEDERATION_DELIVERY_UPDATED`, and `delivery` on messages and friend requests: where the first
 * delivery of something a person here sent stands at one instance. Why it is stuck is for
 * administrators (the instance's delivery problems), not here.
 */
export interface IFederationDeliveryUpdate {
  kind: FederationDeliveryKind;
  id: number;
  channelId?: number;
  domain: string;
  state: FederationDeliveryState;
  /** when it changed, epoch ms */
  at: number;
}

/**
 * A message its writer's instance is holding for a channel another instance
 * owns, because that instance couldn't be reached when it was sent. It is in
 * no channel yet: only its writer sees it, where they wrote it. It is sent, in
 * the order written, as soon as the instance answers, and given up on (`failed`)
 * if that takes longer than the instance's `federation.holdHours`, or if the
 * channel's owner then refuses it.
 */
export interface IQueuedMessage {
  /** the name it will have once its channel's owner stores it */
  guid: GUID;
  /** the nonce it was sent with, which is how the client that sent it finds the row it already shows */
  nonce: string | null;
  channelId: number;
  content: string;
  replyToMessageId: number | null;
  isUrgent: boolean;
  /** its attachments, for sending it again */
  mediaIds: number[];
  /** the instance it waits for */
  domain: string;
  state: "queued" | "failed";
  queuedAt: TimeStampEpochMsec;
  /** when it is given up on, while queued */
  expiresAt: TimeStampEpochMsec;
  /** why it failed */
  code?: string;
  message?: string;
}

/**
 * `FEDERATION_QUEUED_MESSAGE_UPDATED`, to its writer's own devices: a held
 * message was queued (here or on another of their devices), sent, given up
 * on, or discarded by them.
 */
export interface IQueuedMessageUpdate {
  guid: GUID;
  nonce: string | null;
  channelId: number;
  state: "queued" | "sent" | "failed" | "discarded";
  /** as it is held now, while queued or failed */
  queued?: IQueuedMessage;
  /** what it became, once sent */
  message?: IMessage;
}

// ==================== Synchronous server-to-server calls ====================

export interface IFederationUserResponse {
  user: IFederatedUser;
}

export interface IFederationInvitePreview {
  code: string;
  server: {
    guid: GUID;
    name: string;
    description: string | null;
    /** the server's pictures, held by its instance; left out by one from before previews carried them */
    icon?: IFederatedMediaRef | null;
    banner?: IFederatedMediaRef | null;
    memberCount: number;
  };
  inviter: IFederatedUser | null;
  expiresAt: TimeStampISO | null;
  /** the person asking is in the server already */
  isMember: boolean;
}

/** Joining by invite, or reloading a server: the server, and recent messages in each text channel. */
export interface IFederationServerResponse {
  snapshot: IFederatedServerSnapshot;
  messages: IFederatedMessage[];
}

/** Voice rosters for every server voice channel visible to the requesting instance. */
export interface IFederationServerLiveResponse {
  channels: { channelGuid: GUID; live: IFederatedChannelLive }[];
  users: IFederatedUser[];
}

export interface IFederationPrivateChannelResponse {
  snapshot: IFederatedPrivateChannelSnapshot;
  messages: IFederatedMessage[];
}

export interface IFederationMessagesResponse {
  messages: IFederatedMessage[];
  users: IFederatedUser[];
}

/**
 * One of a user's messages for a channel another instance owns, sent there by
 * their home instance. The home names it: its GUID stays the same however
 * often the sending is retried, so the owner stores it once.
 */
export interface IFederationSendMessageRequest {
  guid: GUID;
  content: string;
  replyToGuid?: GUID | null;
  urgent?: boolean;
  /** uploaded to the sender's instance, which serves them by their GUIDs */
  attachments?: IFederatedMediaRef[];
  inviteGuid?: GUID;
}

export interface IFederationMessageResponse {
  message: IFederatedMessage;
}

/**
 * A change to a server, or a read of what only its owner keeps (bans, invite
 * links, the audit log), asked of the instance that owns it by a member's home
 * instance. `route` names one of the routes both instances know (see
 * `backend/src/federation/manage.ts`); wherever the client's request named
 * something by its id, this names it by GUID.
 */
export interface IFederationManageRequest {
  route: string;
  /** the route's path parameters: GUIDs, or text such as an invite code */
  params: Record<string, string>;
  query: Record<string, string>;
  body?: unknown;
}

/**
 * The owner's answer once it has done it, under the same checks as for one of
 * its own members. `body` is what its API answered, with GUIDs for ids. After
 * a change, `snapshot` is the server as the asking instance should now hold
 * it, so whoever asked sees it at once; null once none of theirs are left in it.
 */
export interface IFederationManageResponse {
  status: number;
  body: Record<string, unknown>;
  snapshot?: IFederatedServerSnapshot | null;
  /** after a change to its soundboard: the soundboard as it now is */
  soundboard?: IFederatedSoundboard;
}

/** What a remote client needs to join a call on the instance that owns the channel. */
export interface IFederationVoiceTokenResponse {
  participantToken: string;
  /** that instance's LiveKit, not the caller's */
  serverUrl: string;
  roomName: string;
  encryptionKey?: string;
}
