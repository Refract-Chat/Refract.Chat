import {
  IChannel,
  IServer,
  IMessage,
  IUserSimple,
  IUserFull,
  IUserOwn,
  IAdminUser,
  IAdminUserSummary,
  IServerRole,
  IServerRoleWithMasks,
  IChannelCategory,
  IChannelPinSimple,
  IChannelPin,
  IFriendship,
  IUserPeerSetting,
  IAuthMethod,
  ISignIn,
  IMessageReaction,
  IMessagePoll,
  ICustomEmoji,
  IEmojiPack,
  IModerationNotice,
  IMessageServerInvite,
  IServerBan,
  IServerNotificationSetting,
  IChannelNotificationSetting,
  IChannelRoleOverride,
  IServerInviteLink,
  IInviteLinkPreview,
  IAuditLogEntry,
  IUserProfile,
  IOwnBadge,
  IBadge,
  IBadgeHolder,
  ISoundboardSound,
  ISoundboardCategory,
} from "./api.base.js";
import type { GifProvider } from "../gifs.js";

import { IClientPreferences, IUserStatus, IMobilePlatform } from "./const.js";

import { IApiErrorResponse } from "./errors.js";

import { IInterstitialReason } from "./instance.js";
import type { FederationDeliveryKind, IQueuedMessage } from "./federation.js";

export interface IApiResponse {
  success: boolean;
  error?: IApiErrorResponse; // structured error with code for i18n
}

export interface IAuthResponse extends IApiResponse {
  message?: string;
  token?: string; // real access token; not provided if interstitial present
  refreshToken?: string; // refresh token; not provided if interstitial present
  loginToken?: string; // temporary token for retrying auth after interstitial is resolved
  user: IUserOwn; // own user is returned here
  interstitial?: IInterstitialReason | null;
  // when another verification email may be requested (ISO timestamp); null when it can be sent now.
  // only present on a pending-email-verification status check
  verificationResendAvailableAt?: string | null;
}

/**
 * A registration. When the instance requires email verification, a new address and one that
 * already has an account get the same answer, an interstitial with no user or LOGIN token,
 * so it reveals nothing; the person verifies, then signs in.
 */
export type IRegisterResponse = Omit<IAuthResponse, "user"> & { user?: IUserOwn };

export interface IRefreshTokenResponse extends IApiResponse {
  token: string; // new access token
  refreshToken?: string; // the sign-in's new refresh token, replacing the one sent; keep it for the next refresh
}

export interface ICredentialChangeResponse extends IApiResponse {
  voiceDisconnectPending?: boolean;
  warning?: string;
}

export interface IUpdateEmailResponse extends ICredentialChangeResponse {
  userId: number;
}

export interface IUpdatePasswordResponse extends ICredentialChangeResponse {
  userId: number;
}

/** the account's sign-in methods after a link, add or removal */
export interface IAuthMethodsResponse extends IApiResponse {
  methods: IAuthMethod[];
}

export interface IListSignInsResponse extends IApiResponse {
  signIns: ISignIn[];
}

export interface IRevokeSignInsResponse extends IApiResponse {
  revoked: number; // how many sign-ins were ended
}

export interface IRequestPasswordResetResponse extends IApiResponse {}
export interface IResetPasswordResponse extends ICredentialChangeResponse {}

export interface IEmailVerifyResponse extends IApiResponse {
  // email verification successful; client sends socket notification to login window
  // when another verification email may be requested (ISO timestamp), set after a resend
  resendAvailableAt?: string;
}

export interface ICheckApprovalStatusResponse extends IApiResponse {
  approved: boolean; // true if user's role has been changed from "NEW" to "USER"
}

export interface IBlockResetResponse extends IApiResponse {
  blockedUntil?: string; // ISO timestamp
}

export interface IOAuthAuthorizeUrlResponse extends IApiResponse {
  authUrl: string;
}

/** poll answer while the browser has not finished the login yet (sent with HTTP 202) */
export interface IHandoffPendingResponse extends IApiResponse {
  pending: true;
}

export interface IGetCurrentUserResponse extends IApiResponse {
  user: IUserOwn;
  methods: IAuthMethod[];
}

export interface ILivekitTokenResponse extends IApiResponse {
  serverUrl: string;
  participantToken: string;
  roomName: string;

  encryptionKey?: string; // returned if encryption is enabled for the channel
}

export interface IChannelLiveResponse extends IApiResponse {
  channels: Array<{
    channelId: number;
    channelGuid: string;
    /** the server the channel is in; null or absent for a private conversation */
    serverId?: number | null;
    users: Array<{
      id: number;
      guid: string;
      username: string;
      isMuted: boolean;
      isDeaf: boolean;
      isAfk?: boolean;
      streams: Array<{
        streamType: "audio" | "webcam" | "screen";
        streamData: any;
      }>;
    }>;
    typing: Array<{
      userId: number;
      userGuid: string;
      username: string;
    }>;
    lastUpdated: number;
  }>;
}

export interface IServerChannelsLiveResponse extends IApiResponse {
  channels: Array<{
    channelId: number;
    channelGuid: string;
    users: Array<{
      id: number;
      guid: string;
      username: string;
      isMuted: boolean;
      isDeaf: boolean;
      isAfk?: boolean;
      streams: Array<{
        streamType: "audio" | "webcam" | "screen";
        streamData: any;
      }>;
    }>;
    typing: Array<{
      userId: number;
      userGuid: string;
      username: string;
    }>;
    lastUpdated: number;
  }>;
}

export interface IUserServersResponse extends IApiResponse {
  servers: IServer[];
}

export interface ICreateServerResponse extends IApiResponse {
  server: IServer;
  roles: {
    owner: IServerRole;
    admin: IServerRole;
    moderator: IServerRole;
    member: IServerRole;
    guest: IServerRole;
  };
  category: IChannelCategory;
  channels: {
    text: IChannel;
    voice: IChannel;
  };
}

export interface ISingleServerResponse extends IApiResponse {
  server: IServer;
}

export interface IUpdateServerResponse extends IApiResponse {
  server: IServer;
}

export interface ISearchServerMembersResponse extends IApiResponse {
  members: IUserFull[];
}

/** where the caller could add a user: servers they may invite to that the user is not in */
export interface IInvitableServersResponse extends IApiResponse {
  serverIds: number[];
  /** servers the caller could invite to, but the user is banned from */
  bannedServerIds: number[];
  /** servers the caller has already invited the user to, still unanswered */
  pendingServerIds: number[];
}

export interface ISendServerInviteResponse extends IApiResponse {
  /** the direct message carrying the invite */
  message: IMessage;
}

/** `invite` is the card as it now reads; null if the message carrying it is gone */
export interface IAcceptServerInviteResponse extends IApiResponse {
  serverId: number;
  invite: IMessageServerInvite | null;
}

export interface IDeclineServerInviteResponse extends IApiResponse {
  invite: IMessageServerInvite | null;
}

export interface IServerChannelsResponse extends IApiResponse {
  channels: IChannel[];
  categories: IChannelCategory[];
}

export interface ILeaveServerResponse extends IApiResponse {}
export interface IKickServerMemberResponse extends IApiResponse {}
export interface IDeleteServerResponse extends IApiResponse {}

export interface ISingleChannelResponse extends IApiResponse {
  channel: IChannel;
}

export interface IChannelMessagesResponse extends IApiResponse {
  items: IMessage[];
  newestTimestamp: number; // max createdAt in result
  oldestTimestamp: number; // min createdAt in result
  /**
   * With the latest page of a channel another instance owns: what the viewer wrote for it that
   * their instance still holds, or gave up on, because that instance couldn't be reached.
   */
  queued?: IQueuedMessage[];
}

/** where a search matched, as UTF-16 offsets (JavaScript string indices) into the message's `content` */
export interface ISearchMatch {
  start: number;
  length: number;
}

export interface ISearchMessageHit {
  /** carries `serverId`: null for a direct message */
  message: IMessage;
  /** the channel's name, since a client only holds the open server's channels; null for a direct message */
  channelName: string | null;
  /** empty when the message changed after it was indexed */
  matches: ISearchMatch[];
}

export interface ISearchMessagesResponse extends IApiResponse {
  items: ISearchMessageHit[];
  /** how many messages matched in all, approximately; for "load more" */
  estimatedTotal: number;
  query: string;
}

export interface IPermissionsCacheData {
  userId: number;
  serverId: number | null; // null when channel is private
  channelId?: number; // present for channel-level permissions
  channelPermissionMask: string; // serialized bigint (hex)
  roleIds: number[]; // ids of roles the user holds - used for invalidation logic
}

export interface IChannelMembersResponse extends IApiResponse {
  members: IUserFull[];

  permissions?: {
    byMemberId: Record<number, IPermissionsCacheData>;
  };

  roles?: IServerRole[]; // server roles referenced by the members list
}

// this is shared for private and server channels
export interface ICreateChannelResponse extends IApiResponse {
  channel: IChannel;
}

export interface IUpdateChannelResponse extends IApiResponse {
  channel: IChannel;
}

export interface IDeleteChannelResponse extends IApiResponse {}

export interface ICreateCategoryResponse extends IApiResponse {
  category: IChannelCategory;
}

export interface IUpdateCategoryResponse extends IApiResponse {
  category: IChannelCategory;
}

export interface IDeleteCategoryResponse extends IApiResponse {}

export interface IPrivateChannelsResponse extends IApiResponse {
  channels: IChannel[];
}

/** where a direct message stands in your own list, after hiding, showing or deleting it */
export interface IPrivateChannelVisibilityResponse extends IApiResponse {
  hiddenAt: string | null;
  clearedAt: string | null;
}

export interface IGetChannelPinsResponse extends IApiResponse {
  pins: IChannelPin[];
}

export interface ICreatePinResponse extends IApiResponse {
  pin: IChannelPinSimple;
}

export interface IDeletePinResponse extends IApiResponse {}

/** returned by every reaction mutation so the client can replace the bar wholesale */
export interface IMessageReactionsResponse extends IApiResponse {
  reactions: IMessageReaction[];
}

/** returned by voting and ending a poll, as the requester now sees it */
export interface IMessagePollResponse extends IApiResponse {
  poll: IMessagePoll;
}

export interface IListCustomEmojiResponse extends IApiResponse {
  packs: IEmojiPack[];
}

export interface IEmojiPackResponse extends IApiResponse {
  pack: IEmojiPack;
}

export interface IDeleteEmojiPackResponse extends IApiResponse {}

export interface ICustomEmojiResponse extends IApiResponse {
  emoji: ICustomEmoji;
}

export interface IDeleteCustomEmojiResponse extends IApiResponse {}

/** result of a bulk emoji import, plus the refreshed list */
export interface IEmojiImportResponse extends IApiResponse {
  imported: string[];
  skippedExisting: string[];
  skippedInvalid: { source: string; reason: string }[];
  packName: string;
  packs: IEmojiPack[];
}

export interface ISendMessageResponse extends IApiResponse {
  message: IMessage;
}

/**
 * What sending with `queueIfUnreachable` answers: the message as stored, or, for a channel on an
 * instance that can't be reached, the message as the sender's instance holds it until it can.
 */
export type ISendOrQueueMessageResponse = IApiResponse &
  ({ message: IMessage; queued?: undefined } | { message?: undefined; queued: IQueuedMessage });

export interface IDiscardQueuedMessageResponse extends IApiResponse {}

/**
 * Where a message named by its GUID is, for opening a link to it. Only ever
 * answered for a message the caller can read; anything else is not found.
 */
export interface IMessageLocationResponse extends IApiResponse {
  messageId: number;
  channelId: number;
  serverId: number | null;
}

export interface IEditMessageResponse extends IApiResponse {
  message: IMessage;
}

/**
 * The result of a `/buzz`.
 *
 * `retryAfterSeconds` is present whether or not the buzz landed, so a client
 * can show the cooldown counting down rather than only reporting it on refusal.
 */
export interface IBuzzResponse extends IApiResponse {
  retryAfterSeconds: number;
}

/**
 * One GIF from a search, ready to put in a message.
 *
 * `token` is what goes into the message text; the rest is for showing it in
 * the picker. `width` and `height` are the size the GIF is drawn at in a
 * message, and are the ones inside the token.
 */
export interface IGifResult {
  provider: GifProvider;
  /** the provider's own id for the GIF */
  id: string;
  title: string;
  token: string;
  width: number;
  height: number;
  /** a small animated rendition for the picker grid */
  previewUrl: string;
  previewWidth: number;
  previewHeight: number;
}

export interface IGifSearchResponse extends IApiResponse {
  results: IGifResult[];
  /** pass as `page` for the next page; null when there are no more */
  nextPage: number | null;
}

/** The urgent messages the caller still has not read, newest first. */
export interface IPendingUrgentResponse extends IApiResponse {
  messages: IMessage[];
}

export interface IDeleteMessageResponse extends IApiResponse {}

export interface IUpdateUserResponse extends IApiResponse {
  user: IUserOwn;
}

export interface IUpdateUserPreferencesResponse extends IApiResponse {
  preferences: IClientPreferences | null;
}

export interface IBlockPasswordResetResponse extends IApiResponse {
  blockedUntil: string; // ISO timestamp
}

export interface IUpdateUserStatusResponse extends IApiResponse {
  userId: number;
  activeStatus: IUserStatus;
  mobilePlatform?: IMobilePlatform | null;
  statusMessage: string | null;
  statusEmoji: string | null;
  message: string;
}

// a deletion that succeeded still reports a voice removal that has to be retried
export interface IDeleteUserResponse extends ICredentialChangeResponse {}

export interface ISearchUsersResponse extends IApiResponse {
  users: IUserSimple[];
}

export interface IGetUserFriendsResponse extends IApiResponse {
  friendships: IFriendship[]; // accepted friendships with full user data
}

export interface IGetIncomingFriendsResponse extends IApiResponse {
  requests: IFriendship[]; // pending incoming requests with user data
}

export interface IGetOutgoingFriendsResponse extends IApiResponse {
  requests: IFriendship[]; // pending outgoing requests with user data
}

export interface IGetBlockedUsersResponse extends IApiResponse {
  blocked: IFriendship[]; // blocked users with friendship metadata
}

export interface ISendFriendRequestResponse extends IApiResponse {
  friendship: IFriendship;
}

export interface IAcceptFriendRequestResponse extends IApiResponse {
  friendship: IFriendship;
}

export interface IRejectFriendRequestResponse extends IApiResponse {}

export interface IRemoveFriendshipResponse extends IApiResponse {}

export interface IBlockUserResponse extends IApiResponse {
  friendship: IFriendship;
}

export interface IUnblockUserResponse extends IApiResponse {}

// ==================== media endpoints ====================

export interface IUploadMediaResponse extends IApiResponse {
  media: { id: number; guid: string; url: string };
}

// ==================== admin endpoints ====================

export interface IAdminUsersResponse extends IApiResponse {
  users: IAdminUserSummary[];
}

/** A server an account belongs to, as an instance admin sees it. */
export interface IAdminUserMembership {
  serverId: number;
  serverName: string;
  /** the domain of the instance that owns the server when it is another one */
  instance: string | null;
  isOwner: boolean;
  nickname: string | null;
  /** names of the roles they hold there, highest first */
  roles: string[];
  joinedAt: number;
  /** while in the future they cannot send, react or join voice */
  timeoutUntil: number | null;
}

/** A ban on an account from one server that has not run out. */
export interface IAdminUserServerBan {
  serverId: number;
  serverName: string;
  reason: string | null;
  /** null when the moderator's account is gone */
  bannedByUsername: string | null;
  createdAt: number;
  /** null is permanent */
  expiresAt: number | null;
}

export interface IAdminUserDetailsResponse extends IApiResponse {
  memberships: IAdminUserMembership[];
  bans: IAdminUserServerBan[];
}

export interface IAdminServersResponse extends IApiResponse {
  servers: IServer[];
}

export interface IAdminStatsResponse extends IApiResponse {
  stats: {
    totalUsers: number;
    totalServers: number;
    totalChannels: number;
    pendingApprovals: number;
  };
}

export interface IAdminPendingUsersResponse extends IApiResponse {
  users: IUserFull[];
}

export interface IAdminUpdateUserRoleResponse extends IApiResponse {
  user: IAdminUser;
}

export interface IAdminUpdateUserRolesResponse extends IApiResponse {
  users: IAdminUser[];
}

export interface IAdminDeleteUsersResponse extends IApiResponse {
  deletedUserIds: number[];
}

// ==================== Federation, for instance admins ====================

/** approved, waiting for an admin (with `approvalRequired`), or refused by one */
export type IFederationTrust = "approved" | "pending" | "rejected";

/** What to do with what an instance sent while it waited for an admin: apply it, or throw it away. */
export type IFederationHeldDecision = "process" | "discard";

/** Another instance, as an admin sees it. */
export interface IAdminFederatedInstance {
  id: number;
  domain: string;
  /** what the config's lists say: allowed, blocked by name, or missing from a non-empty allow list */
  policy: "allowed" | "blocked" | "not_allowed";
  trust: IFederationTrust;
  /** unavailable once deliveries kept failing and a check found it down */
  status: "available" | "unavailable";
  unavailableSince: number | null;
  lastSeenAt: number | null;
  lastErrorAt: number | null;
  /** a short SHA-256 of the key it signs with, as pinned here */
  keyFingerprint: string | null;
  keyPinnedAt: number | null;
  /** a new key it shows, which waits for an admin to accept or refuse */
  pendingKey: { fingerprint: string; seenAt: number | null } | null;
  /** it shows a key an admin refused; nothing is sent to it until it shows the pinned one again */
  showsRefusedKey: boolean;
  /** events it sent while waiting for an admin, held until one decides */
  held: number;
  /** deliveries to it waiting until it is approved, or can be reached again */
  undelivered: number;
  /** things sent to it that have a problem; see the issues list */
  issues: number;
  /** what we hold that it owns */
  copies: { users: number; servers: number; conversations: number };
}

export interface IAdminFederationResponse extends IApiResponse {
  enabled: boolean;
  /** this instance's own domain and key fingerprint, for comparing with what others show */
  domain: string | null;
  keyFingerprint: string | null;
  approvalRequired: boolean;
  allowedInstances: string[];
  blockedInstances: string[];
  /** events from other instances that failed every retry, set aside */
  setAside: number;
  instances: IAdminFederatedInstance[];
}

export interface IAdminFederatedInstanceResponse extends IApiResponse {
  instance: IAdminFederatedInstance;
}

/** Where a delivery with a problem stands: being retried, waiting for the instance or an admin, or given up on. */
export type IAdminFederationIssueState = "retrying" | "unavailable" | "held" | "failed";

/** Something sent to another instance that has a problem: retried, refused, given up on, or waiting. */
export interface IAdminFederationIssue {
  /** names it among that instance's deliveries: its activity id, or the snapshot it builds */
  key: string;
  /** what a person here sent that it is about, when it is about one */
  kind: FederationDeliveryKind | null;
  subjectId: number | null;
  channelId: number | null;
  /** the person here who sent it */
  userId: number | null;
  activityType: string;
  state: IAdminFederationIssueState;
  code: string | null;
  message: string | null;
  attempts: number;
  firstAt: number;
  lastAt: number;
  /** when a retrying delivery is tried next, epoch ms */
  nextAt: number | null;
}

export interface IAdminFederationIssuesResponse extends IApiResponse {
  /** newest first, up to a limit */
  issues: IAdminFederationIssue[];
  /** how many there are in all */
  total: number;
}

export interface IAdminFederationIssuesActionResponse extends IApiResponse {
  /** how many issues were retried or dismissed */
  count: number;
}

/** What an instance wipe removed. The instance itself is forgotten too, key and all. */
export interface IAdminFederationWipeResponse extends IApiResponse {
  wiped: { servers: number; conversations: number; users: number; messages: number; media: number };
}

/** An instance-wide ban on one address or a CIDR range. Only instance admins see these. */
export interface IIpBan {
  id: number;
  /** `203.0.113.7`, `2001:db8::1` or a range such as `203.0.113.0/24` */
  address: string;
  reason: string | null;
  /** the account the address was banned from, if it came from one */
  userId: number | null;
  username: string | null;
  createdBy: number;
  createdByUsername: string | null;
  createdAt: number;
}

/** An address an account has connected from. */
export interface IUserIpAddress {
  address: string;
  firstSeenAt: number;
  lastSeenAt: number;
  /** whether an existing ban already covers it */
  banned: boolean;
}

export interface IIpBansResponse extends IApiResponse {
  bans: IIpBan[];
}

export interface ICreateIpBansResponse extends IApiResponse {
  /** the bans that were added */
  bans: IIpBan[];
  /** addresses of the user that were left alone, with why */
  skipped: { address: string; reason: string }[];
}

export interface IUserIpAddressesResponse extends IApiResponse {
  addresses: IUserIpAddress[];
}

// ==================== role management endpoints ====================

export interface IListServerRolesResponse extends IApiResponse {
  roles: IServerRole[];
}

export interface IGetServerRoleResponse extends IApiResponse {
  role: IServerRoleWithMasks;
}

export interface ICreateServerRoleResponse extends IApiResponse {
  role: IServerRoleWithMasks;
}

export interface IUpdateServerRoleResponse extends IApiResponse {
  role: IServerRoleWithMasks;
}

export interface IDeleteServerRoleResponse extends IApiResponse {}

export interface IAssignRoleResponse extends IApiResponse {}

export interface IRemoveRoleResponse extends IApiResponse {}

export interface IGetMemberRolesResponse extends IApiResponse {
  roles: IServerRole[];
}

export interface IUpdateRolePositionsResponse extends IApiResponse {
  roles: IServerRole[];
}

// who holds a role, for the role's member picker
export interface IRoleMembersResponse extends IApiResponse {
  userIds: number[];
}

// the result of replacing a role's members or a member's roles in one go
export interface ISetRoleMembersResponse extends IApiResponse {
  added: number[];
  removed: number[];
}

export interface ISetMemberRolesResponse extends IApiResponse {
  roles: IServerRole[];
}

// ==================== permissions endpoints ====================

export type IChannelPermissionEntry = {
  permissionMask: string; // bigint as string
  categoryId?: number;

  // convenience boolean flags for common permissions
  canView: boolean;
  canSendMessages: boolean;
  canUploadFiles: boolean;
  canManageMessages: boolean;
  canManagePins: boolean;
  canConnect: boolean;
  canSpeak: boolean;
  canVideo: boolean;
  canStream: boolean;
  canMuteMembers: boolean;
  canDeafenMembers: boolean;
  canMoveMembers: boolean;
};

export interface IServerPermissionsContextResponse extends IApiResponse {
  serverId: number;
  userRoles: IServerRole[];
  serverPermissionsMask: string; // bigint as string
  channelPermissions: Record<number, IChannelPermissionEntry>;
}

// ==================== channel read tracking endpoints ====================

export interface IChannelReadStateResponse extends IApiResponse {
  channelRead?: {
    userId: number;
    channelId: number;
    lastReadAt: string; // ISO timestamp
    unreadCount?: number;
    mentionCount?: number; // the unread messages that mention this user
  } | null;
}

export interface IPeerSettingsResponse extends IApiResponse {
  peerSettings: IUserPeerSetting[];
}

export interface IPeerSettingResponse extends IApiResponse {
  peerSetting: IUserPeerSetting;
}

export interface IServerBansResponse extends IApiResponse {
  bans: IServerBan[];
}

export interface IServerBanResponse extends IApiResponse {
  ban: IServerBan;
}

export interface INotificationSettingsResponse extends IApiResponse {
  // only settings away from their defaults; anything missing is at its default
  servers: IServerNotificationSetting[];
  channels: IChannelNotificationSetting[];
}

export interface IServerNotificationSettingResponse extends IApiResponse {
  setting: IServerNotificationSetting;
}

export interface IChannelNotificationSettingResponse extends IApiResponse {
  setting: IChannelNotificationSetting;
}

export interface IChannelRoleOverridesResponse extends IApiResponse {
  overrides: IChannelRoleOverride[];
}

export interface IServerInviteLinksResponse extends IApiResponse {
  links: IServerInviteLink[];
}

export interface IServerInviteLinkResponse extends IApiResponse {
  link: IServerInviteLink;
}

export interface IInviteLinkPreviewResponse extends IApiResponse {
  invite: IInviteLinkPreview;
}

export interface IJoinInviteLinkResponse extends IApiResponse {
  serverId: number;
  // they were in it already; nothing changed
  alreadyMember: boolean;
}

export interface IAuditLogResponse extends IApiResponse {
  entries: IAuditLogEntry[];
  // there are older entries; ask again with `before` set to the last id
  hasMore: boolean;
}

export interface ISetNicknameResponse extends IApiResponse {
  member: { serverId: number; userId: number; nickname: string | null };
}

export interface IMarkServerReadResponse extends IApiResponse {
  // the channels now read
  channelIds: number[];
}

export interface IModerationNoticesResponse extends IApiResponse {
  notices: IModerationNotice[];
}

export interface ITimeoutMemberResponse extends IApiResponse {
  timeoutUntil: string | null; // null once lifted
}

/** Most recent unread message in one visible, unmuted server channel. */
export interface IUnreadServerSource {
  channelId: number;
  serverId: number;
  lastMessageAt: string;
  lastMessageId: number;
}

export interface IChannelUnreadCountsResponse extends IApiResponse {
  unreadCounts: Record<number, number>; // channelId -> unreadCount
  // rolled up server side, because a client only holds the channels of the
  // server it currently has open
  serverUnreadCounts?: Record<number, number>; // serverId -> unreadCount
  privateUnreadCount?: number; // unread across all direct messages
  // the same three, counting only unread messages that mention this user
  mentionCounts?: Record<number, number>; // channelId -> mentionCount
  serverMentionCounts?: Record<number, number>; // serverId -> mentionCount
  privateMentionCount?: number;
  /** Absent on older instances; lets clients order unread channels across unopened servers. */
  unreadServerSources?: IUnreadServerSource[];
}

// ==================== Profiles and badges ====================

export interface IUserProfileResponse extends IApiResponse {
  profile: IUserProfile;
}

export interface IOwnBadgesResponse extends IApiResponse {
  badges: IOwnBadge[];
}

export interface IOwnBadgeResponse extends IApiResponse {
  badge: IOwnBadge;
}

export interface IBadgesResponse extends IApiResponse {
  badges: IBadge[];
}

export interface IBadgeResponse extends IApiResponse {
  badge: IBadge;
}

export interface IBadgeHoldersResponse extends IApiResponse {
  holders: IBadgeHolder[];
}

export interface IBadgeHolderResponse extends IApiResponse {
  holder: IBadgeHolder;
}

export interface ISoundboardSoundsResponse extends IApiResponse {
  sounds: ISoundboardSound[];
  /** Omitted by older instances; in the server's chosen order. */
  categories?: ISoundboardCategory[];
  /** Where Uncategorized sits among the categories; omitted means last. */
  uncategorizedPosition?: number;
}

export interface ISoundboardCategoryResponse extends IApiResponse {
  category: ISoundboardCategory;
}

export interface ISoundboardSoundResponse extends IApiResponse {
  sound: ISoundboardSound;
}
