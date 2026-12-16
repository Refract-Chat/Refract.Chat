import {
  IAvatarShape,
  IClientPreferences,
  IUserStatus,
  IMobilePlatform,
  IUserInstanceRole,
  IChannelType,
  IFriendShipStatus,
  IChannelMemberRole,
  PollChartType,
  BadgeAction,
  BadgeProfileField,
  IClientKind,
} from "./const.js";
import { TimeStampEpochMsec } from "./global.js";
import type { IFederationDeliveryUpdate, IQueuedMessage } from "./federation.js";
import type { IServerRoleSystemKey } from "./permissions.js";

// simple api response for non-friends
export type IUserSimple = {
  id: number;
  guid: string;
  /** Server-managed automation identity. Absent on older servers. */
  isBot?: boolean;
  turbo?: boolean;

  username: string;
  // shown instead of the username where set; the username stays the unique handle.
  // optional because older servers do not send it
  displayName?: string | null;
  // the profile picture's shape everywhere it is drawn; null or absent is a circle
  avatarShape?: IAvatarShape | null;

  icon: IMedia | null;
  banner: IMedia | null;

  // the domain of their home instance when that is another one; their username
  // is then their full address (alice@other.example). null or absent: local
  instance?: string | null;

  createdAt: string;
  updatedAt: string;
};

/**
 * Settings one user holds about another.
 *
 * Directed: these are *my* settings about them, and say nothing about what they
 * hold about me. Every field at its default means no row exists server side.
 */
export type IUserPeerSetting = {
  peerId: number;

  // what this peer is shown as my status instead of the real one.
  // null means they see the truth, which is not the same as masking to offline.
  maskedStatus: IUserStatus | null;

  // no notifications, no unread counts, no bolding from this peer
  isMuted: boolean;

  // mute their manually played soundboard clips while keeping their entrance
  // sound audible. optional for older servers; absent means false
  soundboardMuted?: boolean;

  // playback volume for this peer in a call, as a percentage.
  // null means the default of 100.
  volumePercent: number | null;

  // their volume while they are in a call from the mobile app, kept apart
  // because a phone's microphone is so much louder. null means the default of
  // 100, not volumePercent. optional for older servers
  mobileVolumePercent?: number | null;

  // a note only I can see, shown on their profile. optional for older servers
  note?: string | null;

  // private labels, in the order they were added. optional for older servers
  tags?: string[];
};

// ==================== Profiles ====================

/**
 * Everything someone chose to put on their profile, plus how the viewer
 * relates to them. Fetched when a profile is opened rather than carried in
 * every user object, because the CSS and the mutuals are too large to send
 * with every member list.
 */
export type IUserProfile = {
  userId: number;
  // the user record, at the detail this viewer may see
  user: IUserSimple | IUserFull;

  pronouns: string | null;
  bio: string | null;
  // theme colours, #rrggbb; the profile's background runs from one to the other
  primaryColor: string | null;
  accentColor: string | null;
  // the tall picture behind the full-height profile panel
  background: IMedia | null;
  // null when the owner has none, or the instance has turned custom CSS off
  customCss: string | null;

  // the badges this viewer may see, instance badges first
  badges: IProfileBadge[];

  // empty when looking at your own profile
  mutualServers: IMutualServer[];
  mutualFriends: IUserSimple[];

  // whether this viewer may start a conversation with them; for someone on another
  // instance their home decides when the conversation starts, so it is true here
  canMessage: boolean;
};

/** A badge as it appears on a profile. */
export type IProfileBadge = {
  badgeId: number;
  // INSTANCE_BADGE_SCOPE (0) for instance badges
  serverId: number;
  // the server's name, for a tooltip saying where the badge is from
  serverName: string | null;
  name: string;
  description: string | null;
  icon: IMedia | null;
  // a unicode emoji shown when there is no icon
  emoji: string | null;
  color: string | null;
  // why this person has it
  reason: string | null;
  assignedAt: string;
};

/** A badge on your own profile, including ones you have hidden. */
export type IOwnBadge = IProfileBadge & {
  hidden: boolean;
  // earned through its auto-assign rule rather than given by someone
  auto: boolean;
  // false until a client has shown the "badge unlocked" popup for it
  seen: boolean;
};

/**
 * What an auto-assign rule can ask about:
 * - `action.<name>`: how often someone has done something (see BADGE_ACTIONS)
 * - `account.created`: when their account was made
 * - `profile.avatar_shape`: the shape of their picture
 * - `profile.<part>`: whether a part of their profile is filled in
 */
export type BadgeRuleField =
  `action.${BadgeAction}` | "account.created" | "profile.avatar_shape" | `profile.${BadgeProfileField}`;

export type BadgeRuleOperator =
  // actions: done once (so earned the first time), or at least `value` times
  | "first_time"
  | "at_least"
  // account.created: at least `value` years or days old, or made before / on or after a YYYY-MM-DD date
  | "years_at_least"
  | "days_at_least"
  | "before"
  | "on_or_after"
  // profile.avatar_shape
  | "is"
  | "is_not"
  // profile parts
  | "is_set"
  | "is_empty";

/** One test in an auto-assign rule, such as "Sent a /buzz" "for the first time". */
export type IBadgeCondition = {
  field: BadgeRuleField;
  operator: BadgeRuleOperator;
  // a count, a YYYY-MM-DD date or a shape, as the operator needs; absent when it needs none
  value?: number | string | null;
};

/**
 * When a badge is given automatically. Every condition in a group must hold,
 * and the rule matches when any group does - ServiceNow's "New criteria".
 */
export type IBadgeRule = {
  groups: { conditions: IBadgeCondition[] }[];
};

/** What the server knows about someone when checking a rule; only the parts a rule asks about need filling. */
export type IBadgeFacts = {
  now: number;
  accountCreatedAt: number | null;
  avatarShape: IAvatarShape;
  actions: Partial<Record<BadgeAction, number>>;
  profile: Partial<Record<BadgeProfileField, boolean>>;
};

/** A badge definition, as the people who manage it see it. */
export type IBadge = {
  id: number;
  serverId: number;
  name: string;
  description: string | null;
  icon: IMedia | null;
  emoji: string | null;
  color: string | null;
  createdBy: IUserSimple | null;
  holderCount: number;
  // instance badges only: given to anyone who meets `autoRule`, while on
  autoAssign: boolean;
  // kept while auto-assign is off, so switching it back on needs no rebuilding
  autoRule: IBadgeRule | null;
  createdAt: string;
  updatedAt: string;
};

/** Someone who holds a badge, as its managers see them. */
export type IBadgeHolder = {
  badgeId: number;
  user: IUserSimple;
  assignedBy: IUserSimple | null;
  reason: string | null;
  // the holder chose not to show it
  hidden: boolean;
  // earned through the badge's auto-assign rule
  auto: boolean;
  assignedAt: string;
};

export type IBadgeInput = {
  name?: string;
  description?: string | null;
  // pending media of type badge_icon, or null to remove the picture
  icon?: number | null;
  emoji?: string | null;
  color?: string | null;
  // instance badges only; switching it on needs a rule, here or saved before
  autoAssign?: boolean;
  autoRule?: IBadgeRule | null;
};

/** A named group on a server's soundboard; IDs are scoped to that server's host. */
export type ISoundboardCategory = {
  id: number;
  guid: string;
  serverId: number;
  name: string;
};

/** A clip on a server's soundboard. */
export type ISoundboardSound = {
  id: number;
  guid: string;
  serverId: number;
  /** Stable server identity for soundboard playback across federated instances. */
  serverGuid?: string;
  /** Missing on older hosts; null means Uncategorized. */
  categoryId?: number | null;
  name: string;
  /** Unicode emoji or an instance custom emoji key (`custom:<id>`). */
  emoji: string | null;
  // 0-100, how loud the sound is sent into the call
  volume: number;
  durationMs: number;
  url: string;
  createdBy: IUserSimple | null;
  createdAt: string;
};

export type ISoundboardSoundInput = {
  name?: string;
  /** A category from this server, or null to move to Uncategorized. */
  categoryId?: number | null;
  /** Unicode emoji, an instance custom emoji key (`custom:<id>`), or null to clear. */
  emoji?: string | null;
  volume?: number;
};

/** A server both you and someone else are in. */
export type IMutualServer = {
  id: number;
  name: string;
  icon: IMedia | null;
  // their nickname there, if they have one
  nickname: string | null;
};

/** Who can find someone in search and send them friend requests. */
export const USER_SEARCH_VISIBILITIES = ["everyone", "mutual_servers", "nobody"] as const;
export type IUserSearchVisibility = (typeof USER_SEARCH_VISIBILITIES)[number];

/**
 * Who can start a one-to-one conversation with someone, add them to a group, and
 * send to them in a one-to-one conversation. Friends always can.
 * `friends_of_friends`: anyone with an accepted friend in common.
 * `mutual_servers`: anyone in a server with them.
 */
export const USER_MESSAGE_POLICIES = ["friends", "friends_of_friends", "mutual_servers", "everyone"] as const;
export type IUserMessagePolicy = (typeof USER_MESSAGE_POLICIES)[number];

/** The profile fields a user can change about themselves. undefined leaves a field alone, null clears nullable fields. */
export type IProfileUpdate = {
  username?: string;
  searchVisibility?: IUserSearchVisibility;
  messagePolicy?: IUserMessagePolicy;
  displayName?: string | null;
  pronouns?: string | null;
  bio?: string | null;
  avatarShape?: IAvatarShape | null;
  primaryColor?: string | null;
  accentColor?: string | null;
  customCss?: string | null;
  // pending media of the matching type, or null to remove the picture
  icon?: number | null;
  banner?: number | null;
  background?: number | null;
};

// for friends and server comrades, we include more details
export type IUserFull = {
  activeStatus: IUserStatus;
  mobilePlatform?: IMobilePlatform | null;
  statusMessage: string | null;
  statusEmoji: string | null;
} & IUserSimple;

// what instance admins see in their user list: the account's instance role too
export type IAdminUser = {
  instanceRole: IUserInstanceRole;
} & IUserFull;

// one row of the instance admin user list: the account plus the counts admins sort and filter on
export type IAdminUserSummary = {
  /** servers they are a member of */
  serverCount: number;
  /** bans on them from servers that have not run out */
  banCount: number;
  /** how many people have blocked them */
  blockedByCount: number;
  /** when one of their addresses was last seen, null if never. Instance admins only: absent for moderators */
  lastSeenAt?: number | null;
} & IAdminUser;

// for current user context, we also include role details + prefs
export type IUserOwn = {
  instanceRole: IUserInstanceRole;
  /** Who may find this account in user search and send it friend requests. Defaults to people who share a server. */
  searchVisibility?: IUserSearchVisibility;
  /** Who may message this account. Defaults to friends. */
  messagePolicy?: IUserMessagePolicy;
  preferences: IClientPreferences | null;
  authMethods: IAuthMethod[]; // which auth methods are linked to this account (email, google, etc)
} & IUserFull;

// this is based on their membership with a server, so it includes roles and details for that server
export type IServerMember = {
  userId: number;
  serverId: number;

  nickname: string | null;
  user: IUserFull;

  // server list contains roles
  roles: IServerRole[];

  // while this is in the future the member cannot send, react, or join voice
  timeoutUntil?: string | null;

  createdAt: string;
  updatedAt: string;
};

// this is the server rolele assigned to a user, which maps to permissions (channel permissions are mapped in ChannelServerRole?)
export type IServerRole = {
  id: number;
  serverId?: number;
  name: string;
  color: string | null;
  // lower is more authority; the owner role is always 0
  position: number;
  permissions?: number; // bitfield for permissions in the server

  // serialized bigints (hex), see serializePermissions
  serverPermissionMask?: string;
  defaultChannelPermissionMask?: string;

  // set on the standard roles every server starts with, null on custom roles
  systemKey?: IServerRoleSystemKey | null;
};

/** a role as its own routes and SERVER_ROLES_UPDATED send it: both masks always set */
export type IServerRoleWithMasks = IServerRole & { serverPermissionMask: string; defaultChannelPermissionMask: string };

export type IServer = {
  id: number;
  guid: string;

  createdBy: number;
  name: string;
  description: string | null;

  icon: IMedia | null;
  banner: IMedia | null;

  color: string | null;
  config: string | null; // JSON config

  // the role new members are given
  defaultRoleId?: number | null;

  // the domain of the instance that owns it when that is another one: this is
  // a copy, changed only there. null or absent: it belongs to this instance
  instance?: string | null;

  createdAt: string;
  updatedAt: string;

  // TODO: page this list
  members: IServerMember[]; // this will be all users in the server
};

export type IModerationAction = "timeout" | "voice_kick" | "ban";

/**
 * A message a moderator sent along with an action against this user.
 *
 * Kept until the user acknowledges it, so one sent while they were offline -
 * or that came with a ban, after which they can no longer open the server -
 * still reaches them on their next visit.
 */
export type IModerationNotice = {
  id: number;
  action: IModerationAction;
  serverId: number;
  // copied at the time, because a banned user can no longer look the server up
  serverName: string;
  // the call they were removed from, for a voice kick
  channelName: string | null;
  message: string;
  // when a timeout ends
  expiresAt: string | null;
  createdAt: string;
};

/**
 * A ban, as the people who can lift it see it.
 *
 * `reason` is the message the banned user was sent with it. `note` is for the
 * moderators: the banned user never sees it.
 */
export type IServerBan = {
  serverId: number;
  userId: number;
  // null once the account is gone
  user: IUserSimple | null;
  bannedBy: IUserSimple | null;
  reason: string | null;
  note: string | null;
  noteUpdatedBy: IUserSimple | null;
  noteUpdatedAt: string | null;
  // when a temporary ban lifts itself; null for a permanent one
  expiresAt: string | null;
  createdAt: string;
};

/**
 * A link anyone signed in can use to join a server, until it expires or is
 * used up. `code` is the part after `/invite/`.
 */
export type IServerInviteLink = {
  code: string;
  serverId: number;
  createdBy: IUserSimple | null;
  // null for a link that never expires
  expiresAt: string | null;
  // null for no limit
  maxUses: number | null;
  uses: number;
  createdAt: string;
};

/** what someone opening an invite link sees before joining */
export type IInviteLinkPreview = {
  code: string;
  server: {
    id: number;
    name: string;
    description: string | null;
    icon: IMedia | null;
    banner: IMedia | null;
    memberCount: number;
  };
  inviter: IUserSimple | null;
  expiresAt: string | null;
  // already in the server: joining just opens it
  isMember: boolean;
};

/** everything the audit log records, grouped by what it happened to */
export const AUDIT_LOG_ACTIONS = [
  "server_update",
  "ownership_transfer",
  "channel_create",
  "channel_update",
  "channel_delete",
  "channel_overrides_update",
  "category_create",
  "category_update",
  "category_delete",
  "category_overrides_update",
  "role_create",
  "role_update",
  "role_delete",
  "member_roles_update",
  "member_nickname_update",
  "member_kick",
  "member_ban",
  "member_unban",
  "ban_note_update",
  "member_timeout",
  "member_timeout_remove",
  "member_join_link",
  "invite_link_create",
  "invite_link_revoke",
  "badge_create",
  "badge_update",
  "badge_delete",
  "badge_assign",
  "badge_unassign",
  "soundboard_create",
  "soundboard_update",
  "soundboard_delete",
  "bot_create",
  "bot_update",
  "bot_rotate",
  "bot_delete",
] as const;
export type AuditLogAction = (typeof AUDIT_LOG_ACTIONS)[number];

export type AuditLogTargetType =
  "server" | "channel" | "category" | "role" | "user" | "invite" | "badge" | "sound" | "bot";

/**
 * Something done in a server, and who did it. `targetName` is copied at the
 * time, so an entry about a deleted channel or role still says which.
 */
export type IAuditLogEntry = {
  id: number;
  serverId: number;
  action: AuditLogAction;
  // null when nobody is to blame: a system action
  actor: IUserSimple | null;
  targetType: AuditLogTargetType | null;
  targetId: number | null;
  targetName: string | null;
  // what changed; the shape depends on the action
  details: Record<string, unknown> | null;
  createdAt: string;
};

/**
 * What a server or channel notifies about.
 *
 * - `all`: every message, like a direct message
 * - `mentions`: only messages that mention you
 * - `nothing`: no popups or desktop notifications, though badges still show
 */
export type NotificationLevel = "all" | "mentions" | "nothing";
export const NOTIFICATION_LEVELS: readonly NotificationLevel[] = ["all", "mentions", "nothing"];

/**
 * One user's notification settings for a server.
 *
 * A server with every setting at its default has none stored, and reads as
 * `DEFAULT_SERVER_NOTIFICATION_SETTING`.
 */
export type IServerNotificationSetting = {
  serverId: number;
  /**
   * No notifications or mention badges, including direct and broadcast mentions. Stays
   * muted until `mutedUntil`, or until turned off when that is null.
   */
  muted: boolean;
  mutedUntil: string | null;
  level: NotificationLevel;
  // @everyone and @channel notify you and count as mentions unless these are set
  suppressEveryone: boolean;
  suppressRoles: boolean;
};

/**
 * One user's settings for a server channel, subject to the server's restrictions.
 *
 * Muting either the channel or its server mutes it. `level` null means the
 * server's level applies. A channel can reduce notifications but cannot bypass server restrictions.
 */
export type IChannelNotificationSetting = {
  channelId: number;
  serverId: number;
  muted: boolean;
  mutedUntil: string | null;
  level: NotificationLevel | null;
};

export const DEFAULT_SERVER_NOTIFICATION_SETTING: Omit<IServerNotificationSetting, "serverId"> = {
  muted: false,
  mutedUntil: null,
  level: "all",
  suppressEveryone: false,
  suppressRoles: false,
};

export const DEFAULT_CHANNEL_NOTIFICATION_SETTING: Omit<IChannelNotificationSetting, "channelId" | "serverId"> = {
  muted: false,
  mutedUntil: null,
  level: null,
};

/** a role's allow and deny for one channel, as serialized channel masks */
export type IChannelRoleOverride = {
  roleId: number;
  allowPermissionMask: string;
  denyPermissionMask: string;
};

export type IChannelCategory = {
  id: number;
  serverId: number;
  name: string;
  position: number;
  // Who can see the channels synced to it, like a channel's own settings:
  // private hides them from every role not on the access list.
  isPrivate?: boolean;
  accessRoleIds?: number[];
  createdAt: string;
  updatedAt: string;
};

export type IChannel = {
  id: number;
  guid: string;
  serverId: number;
  categoryId: number | null;
  name: string | null;
  type: IChannelType;
  position: number;
  description: string | null;
  config: string | null;

  createdBy: number;

  // The owning instance for messages and membership. Server voice uses its
  // LiveKit; private calls use the initiating instance's host for that call.
  // null or absent: the channel belongs to this instance.
  instance?: string | null;

  createdAt: string;
  updatedAt: string;

  // TODO: move members to their own endpoint
  members?: IChannelMember[]; // only included for private channels, otherwise based on server membership

  // Server channels only. A private channel ignores role defaults: only roles
  // on its access list (`accessRoleIds`) can see it, plus the owner and admins.
  isPrivate?: boolean;
  // roles with an entry for this channel; for a private channel, who can see it
  accessRoleIds?: number[];

  // Server channels only: what the requesting user may do here, as a
  // serialized channel mask. Worked out by the server from roles, the channel's
  // access list and overrides. Timeouts are left for the client to apply,
  // because they end on their own.
  permissions?: string;

  // One-to-one direct messages only: why the requesting user can't send here,
  // or null when they can. `messaging_blocked`: either person has blocked the
  // other, so both see it read-only. `messaging_not_allowed`: they aren't
  // friends and the other person's "Who can message me" doesn't let them in.
  // The server refuses new messages regardless; this is for the client to say so.
  messagingRefusal?: "messaging_blocked" | "messaging_not_allowed" | null;

  // Direct messages, in the list of your conversations: when the last message
  // was sent (ISO), or null for one nobody has written in yet
  lastMessageAt?: string | null;
  // and the message itself, shortened, to show under the conversation's name
  lastMessage?: IChannelLastMessage | null;

  // Direct messages, your own choices only (never another member's): when you
  // hid it from your list (ISO), cleared again by the next message in it
  hiddenAt?: string | null;
  // and when you deleted it for yourself: nothing said before then is yours to see
  clearedAt?: string | null;

  // Text channels: how long each member waits between messages, in seconds.
  // 0 is off. Members who can delete others' messages are not held to it.
  slowModeSeconds?: number;
  /** Requires an 18+ content warning before opening. Absent means unrestricted. */
  isNsfw?: boolean;
  // Voice channels: how many can be in the call at once. 0 is no limit.
  // Members who can move others, and anyone moved in, are not held to it.
  userLimit?: number;
  // Server channels in a category: when true, who can see the channel and
  // each role's overrides follow the category's, and change when it does.
  syncedWithCategory?: boolean;
};

/** The last thing said in a conversation, as a list of conversations previews it. */
export type IChannelLastMessage = {
  id: number;
  /** at most MAX_LAST_MESSAGE_PREVIEW characters, with mention tokens left as they are */
  content: string;
  createdBy: number | null;
  createdAt: string;
  /** it carries files; with no text, the preview says so instead */
  hasMedia: boolean;
};

/** how much of a conversation's last message its preview carries */
export const MAX_LAST_MESSAGE_PREVIEW = 200;

/** the longest slow mode a channel can have: six hours */
export const MAX_SLOW_MODE_SECONDS = 6 * 60 * 60;
/** the most people a voice channel can be limited to */
export const MAX_VOICE_USER_LIMIT = 99;

export type IChannelMember = {
  userId: number;
  channelId: number;

  user: IUserFull;

  // channel list contains roles, which map to permissions in that channel
  role: IChannelMemberRole;

  createdAt: string;
  updatedAt: string;
};

/**
 * The part of a picture to keep when uploading it, in the picture's own
 * pixels once turned the right way up. Lets people frame a photo when they
 * choose it rather than cropping it beforehand.
 * Banner uploads may use negative x/y or extend beyond the source, adding
 * padding. Other picture types must remain within the source bounds.
 */
export type ICropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Degrees the picture is turned clockwise about its centre before the crop
   * is measured. x and y then count from the top-left corner of the box
   * around the turned picture (`rotatedImageSize`), not of the picture itself.
   */
  rotation?: number;
};

export type IMedia = {
  /** the instance named in it holds the file; this one serves it at `url` either way */
  guid: string;
  url: string;
  filename: string | null;
  extension: string | null;
  size: number | null;
  createdAt: string | null;
  /**
   * A still frame of a video profile picture or banner, for places that need
   * an image (desktop notifications) or should not move (reduced motion).
   * Absent for everything else.
   */
  posterUrl?: string | null;
};

/**
 * A custom emoji image.
 *
 * `serverId` is 0 for instance-wide emoji. Per-server packs write a real server
 * id instead, which is the hook for scoping emoji to a server later without a
 * schema change.
 */
/**
 * A named group of custom emoji.
 *
 * Users enable or disable packs individually, keyed on `slug` rather than `id`
 * so a rename does not quietly switch a pack back on.
 */
export type IEmojiPack = {
  id: number;
  guid: string;
  name: string;
  slug: string;
  serverId: number; // 0 = instance-wide
  position: number;
  createdBy: number | null;
  createdAt: TimeStampEpochMsec;
  updatedAt: TimeStampEpochMsec;
  emojis: ICustomEmoji[];
};

export type ICustomEmoji = {
  id: number;
  guid: string;
  name: string; // referenced in content as `:name:`
  serverId: number; // 0 = instance-wide
  packId: number | null;
  media: IMedia | null;
  createdBy: number | null;
  createdAt: TimeStampEpochMsec;
  updatedAt: TimeStampEpochMsec;
};

/** A reaction request identifies either a Unicode emoji or a custom emoji. */
export type IMessageReactionInput = { emoji: string } | { customEmojiId: number };

/**
 * Reactions are returned precalc'd: one entry per distinct emoji with the
 * tally, whether the requesting user is part of it, and the names to show on hover.
 */
export type IMessageReaction = {
  // unicode grapheme, or "custom:<id>" - the stable identity of the reaction
  emojiKey: string;
  // set when this is a unicode reaction
  emoji: string | null;
  // set when this is a custom emoji reaction
  customEmoji: ICustomEmoji | null;
  count: number;
  // whether the requesting user has reacted with this emoji
  me: boolean;
  // minimal public user details for the people who reacted
  users: Pick<IUserSimple, "id" | "username">[];
};

/**
 * A compact view of another message, enough to render a reply preview or a
 * forward attribution without a second request.
 *
 * `unavailable` is set when the referenced message has been deleted - the
 * reference survives so the UI can say so rather than silently dropping it.
 */
export type IMessageReference = {
  id: number | null;
  channelId: number | null;
  channelName: string | null;
  author: IUserSimple | null;
  // truncated; the full message is fetched by jumping to it
  content: string;
  hasAttachments: boolean;
  unavailable: boolean;
};

/**
 * Where a server invite sent as a message stands. Only a pending one can be
 * answered; the others are how it ended.
 */
export type ServerInviteStatus = "pending" | "accepted" | "declined" | "cancelled";

/**
 * A server invite carried by a direct message, as the card in it shows it.
 *
 * `id` is set only while the invite can still be answered: accepting or
 * declining deletes the invite itself, and the message keeps what it was for
 * and how it ended.
 */
export type IMessageServerInvite = {
  id: number | null;
  serverId: number;
  // null once the server no longer exists
  serverName: string | null;
  serverIcon: IMedia | null;
  // optional because older servers do not send it
  serverBanner?: IMedia | null;
  status: ServerInviteStatus;
  // the message author
  inviterId: number;
  // who it was sent to: the other person in the conversation
  inviteeId: number | null;
};

/** One answer in a poll, with its tally. */
export type IPollOption = {
  // 1, 2, 3... in the order the creator listed them; stable for the poll's life
  id: number;
  text: string;
  votes: number;
  // the viewer picked this answer
  me: boolean;
};

/**
 * A poll carried by a message, as the card in it shows it.
 *
 * Votes are anonymous: tallies only, never who chose what. Voting closes at
 * `endsAt`, which ending the poll early brings forward to that moment.
 */
export type IMessagePoll = {
  id: number;
  messageId: number;
  createdBy: number | null;
  question: string;
  options: IPollOption[];
  // several answers each (checkboxes) rather than one (radio buttons)
  allowMultiple: boolean;
  chartType: PollChartType;
  // ISO timestamp
  endsAt: string;
  // people who voted; with allowMultiple, fewer than the votes cast
  totalVoters: number;
};

/** What creating a poll takes. */
export type IPollInput = {
  question: string;
  // MIN_POLL_OPTIONS to MAX_POLL_OPTIONS answers, in the order shown
  options: string[];
  allowMultiple: boolean;
  chartType: PollChartType;
  // how long voting stays open, counted from when the server creates it
  durationSeconds: number;
};

/** where a channel sits in its server's sidebar */
export type IChannelPlacement = {
  id: number;
  categoryId: number | null;
  // order within its category, from 0
  position: number;
};

export type ICategoryPlacement = {
  id: number;
  position: number;
};

export type IMessage = {
  /**
   * What the viewer did to this message (sent, edited, reacted) that hasn't reached every
   * instance yet. Only the viewer's own deliveries, and only while there is a problem.
   */
  delivery?: IFederationDeliveryUpdate[];
  /** A server-generated event, with no user author. */
  systemType?: "member_joined" | "calendar_event_reminder" | null;
  /** null/absent means ordinary messaging; an array is the server-resolved mention audience. */
  mentionUserIds?: number[] | null;
  /**
   * Why each member of `mentionUserIds` is in it, so a member can turn off
   * @everyone or @role notifications without turning off being named. Only
   * mentions that took effect are recorded: an @everyone from someone without
   * `mention_everyone` is not. All three are absent on messages sent before
   * they were recorded, which count every member of the audience as named.
   */
  mentionDirectUserIds?: number[] | null;
  mentionRoleUserIds?: number[] | null;
  mentionEveryone?: boolean;
  /**
   * The server the message was posted in, or null for a direct message. Set on
   * messages delivered live, so a client can apply that server's notification
   * settings to a message from a server whose channels it has not loaded.
   */
  serverId?: number | null;
  id: number;
  guid: string;
  channelId: number;
  createdBy: number | null;
  content: string;
  createdAt: TimeStampEpochMsec;
  updatedAt: TimeStampEpochMsec;
  isEdited?: boolean;

  /**
   * Sent with `/!`. Recipients are reminded about it until they read it, so it
   * stays true after the fact - "was urgent", not "is still outstanding".
   */
  isUrgent?: boolean;

  // TODO: always send this?
  author?: IUserSimple | null;

  media?: IMedia[];

  // aggregated reaction bar; absent means none
  reactions?: IMessageReaction[];

  // set when this message replies to another
  replyToMessageId?: number | null;
  replyTo?: IMessageReference | null;

  // set when this message was forwarded from elsewhere
  forwardedFromMessageId?: number | null;
  forwardedFrom?: IMessageReference | null;

  /**
   * Set when the message is hidden: still in the log, but shown collapsed
   * until someone chooses to reveal it. `ban` - its author was banned and their
   * messages hidden with it.
   */
  hiddenReason?: MessageHiddenReason | null;
  hiddenAt?: string | null;

  // set when this message carries a server invite; `content` is its plain-text fallback
  inviteServerId?: number | null;
  inviteStatus?: ServerInviteStatus | null;
  invite?: IMessageServerInvite | null;

  // set when this message carries a poll; `content` is its plain-text fallback
  poll?: IMessagePoll | null;

  // these are used client-side
  isPending?: boolean;
  isFailed?: boolean;
  /** the nonce a row still being sent went with, to find it again when the server speaks of it */
  nonce?: string;
  /** set on a row for a message held for an instance that can't be reached; see IQueuedMessage */
  queued?: IQueuedMessage;
};

/** why a message is hidden; more reasons can join `ban` */
export type MessageHiddenReason = "ban";

export type IChannelPinSimple = {
  id: number;
  channelId: number;
  messageId: number;

  createdBy: number | null;

  createdAt: string;
  updatedAt: string;
};

export type IChannelPin = {
  message: IMessage;
  pinnedBy: IUserSimple | null;
} & IChannelPinSimple;

export type IFriendship = {
  id: number;
  initiatorId: number;
  recipientId: number;
  status: IFriendShipStatus;
  // simple when type is used for friendship operation responses (send, accept, reject, block)
  user: IUserSimple | IUserFull; // the "other" user (not the requester)
  createdAt: string;
  updatedAt: string;
  /** a request sent elsewhere that hasn't arrived there yet; only for the person who sent it */
  delivery?: IFederationDeliveryUpdate[];
};

// "email", or the key of an OAuth provider configured on this instance
export type IAuthMethods = "email" | (string & {});

// a sign-in method on the account. Secrets and provider tokens are never included.
export type IAuthMethod = {
  id: number;
  method: IAuthMethods;
  methodIdent: string; // the email address for "email", the provider's account id otherwise
  // what to show for the method: the email address, or the provider account's email (or name)
  label: string | null;
  emailVerified: boolean | null; // only meaningful for "email"
  // true when the account keeps a usable sign-in method if this one is removed
  removable: boolean;
  createdAt: string;
  updatedAt: string;
};

// one sign-in (a REFRESH token and the sessions made from it), as the account's device list shows it
export type ISignIn = {
  id: string; // the sign-in's guid
  current: boolean; // the sign-in making this request
  clientKind: IClientKind | null;
  userAgent: string | null;
  ip: string | null;
  persistent: boolean;
  createdAt: string;
  lastUsedAt: string; // the latest use of any session made from this sign-in, or when it was made
  lastIp: string | null; // where that latest use came from
  expiresAt: string;
};
