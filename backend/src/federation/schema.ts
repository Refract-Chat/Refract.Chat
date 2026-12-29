import {
  AVATAR_SHAPES,
  CHANNEL_MEMBER_ROLES,
  ChannelStreamType,
  ChannelType,
  DEFAULT_IMAGE_EXTENSIONS,
  FEDERATION_ACTIVITY_TYPES,
  FederationActivityType,
  GUID,
  IFederatedActivitySession,
  IFederatedCallActivity,
  IFederatedMediaRef,
  IFederatedMessage,
  IFederatedReactionSnapshot,
  CUSTOM_EMOJI_NAME_PATTERN,
  IFederatedServerInvite,
  IFederatedPrivateChannelSnapshot,
  IFederatedServerSnapshot,
  IFederatedSoundboard,
  IFederatedUser,
  IFederationActivity,
  IFederationActivityPayloads,
  IFederationInvitePreview,
  IFederationChannelActivityResponse,
  IFederationManageResponse,
  IFederationMessageResponse,
  IFederationMessagesResponse,
  IFederationPrivateChannelResponse,
  IFederationServerResponse,
  IFederationServerLiveResponse,
  IFederationUserResponse,
  IFederationVoiceTokenResponse,
  IMediaType,
  MAX_ACTIVITIES,
  MAX_ACTIVITY_DESCRIPTION_LENGTH,
  MAX_ACTIVITY_MESSAGE_BYTES,
  MAX_ACTIVITY_NAME_LENGTH,
  MAX_ACTIVITY_URL_LENGTH,
  MAX_GROUP_CONVERSATION_MEMBERS,
  MAX_NAME_LENGTH,
  MAX_SERVER_NAME_LENGTH,
  MAX_STATUS_MESSAGE_LENGTH,
  MAX_BIO_LENGTH,
  MAX_PRONOUNS_LENGTH,
  PROFILE_COLOR_PATTERN,
  PROFILE_CSS_HARD_MAX_BYTES,
  profileCssByteLength,
  validateProfileCss,
  MESSAGE_PAGE_SIZE,
  MediaType,
  PROFILE_VIDEO_EXTENSIONS,
  SOUNDBOARD_AUDIO_EXTENSIONS,
  MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH,
  MAX_SOUNDBOARD_CATEGORIES,
  USERNAME_PATTERN,
  USER_STATUSES,
  guidInstance,
  isInstanceDomain,
  isServerAfkTimeout,
  isStatusEmoji,
  parseGuid,
} from "@refract-chat/sdk";
import { isPlausibleUnicodeEmoji } from "../lib/reactionEmoji";

/**
 * Everything other instances send us is checked here, in one place, before
 * anything acts on it: every inbox activity, every request body, and every
 * answer to a request of ours.
 *
 * A schema checks shape, the size of every part, and which instance may name
 * each GUID in it. It is pure - no database, no network - so a flood of bad
 * input costs little and never reaches a queue or a handler. What passes comes
 * back with unknown fields dropped, and code downstream takes it as given:
 * only checks that need stored data (is this copy really that instance's?)
 * are left to it.
 */

/** Who sent what is being checked. */
export interface SchemaContext {
  /** the instance that signed it */
  origin: string;
  /** our own domain */
  local: string;
  /** the user it was sent for, if any; always one of the origin's */
  actor: GUID | null;
  /** why each item {@link usableItems} left out was unusable, when the caller wants to know */
  dropped?: string[];
}

export class SchemaError extends Error {
  constructor(
    public path: string,
    public reason: string,
  ) {
    super(`${path || "body"} ${reason}`);
  }
}

export type Check<T> = (value: unknown, context: SchemaContext, path: string) => T;
type Shape = Record<string, Check<unknown>>;
type Parsed<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> };

/** Longer than anything a client sends; a cap on what another instance can make us store. */
export const MAX_MESSAGE_CONTENT_LENGTH = 100_000;
/** For descriptions, stored as TEXT: generous, but bounded. */
const LONG_TEXT = 4096;
const MAX_ROLES = 1000;
const MAX_CATEGORIES = 500;
const MAX_CHANNELS = 1000;
const MAX_MEMBERS = 100_000;
const MAX_STREAMS = 8;
const MAX_STREAM_DATA_BYTES = 4096;
const MAX_LIVE_USERS = 1000;
const MAX_TYPING_USERS = 100;
/** Masks a presence update may name, all of them the receiver's users. */
const MAX_PEER_MASKS = 1000;
/** More files than any instance lets a message carry. */
const MAX_ATTACHMENTS = 50;
/** At most this many activities in one inbox delivery. */
export const MAX_ACTIVITIES_PER_DELIVERY = 100;
/** And this many of what pages in a call's activity sent each other, in one request. */
const MAX_ACTIVITY_MESSAGES_PER_DELIVERY = 100;
/** A managed request's body: larger than any change a client makes to a server. */
const MAX_MANAGE_BODY_BYTES = 256 * 1024;
/** Its answer: a page of the audit log, or every ban, with nothing but text and GUIDs in it. */
const MAX_MANAGE_ANSWER_BYTES = 4 * 1024 * 1024;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

const fail = (path: string, reason: string): never => {
  throw new SchemaError(path, reason);
};
const at = (path: string, key: string | number) => (path ? `${path}.${key}` : String(key));

// ==================== Building blocks ====================

export const anything: Check<unknown> = (value) => value;

export const bool: Check<boolean> = (value, _context, path) =>
  typeof value === "boolean" ? value : fail(path, "must be true or false");

const afkTimeout: Check<number> = (value, _context, path) =>
  isServerAfkTimeout(value) ? value : fail(path, "must be a supported AFK timeout");

export function text(max: number, min = 0): Check<string> {
  return (value, _context, path) => {
    if (typeof value !== "string") return fail(path, "must be text");
    if (value.length < min || value.length > max) return fail(path, `must be ${min} to ${max} characters`);
    return value;
  };
}

export function matching(pattern: RegExp, what: string): Check<string> {
  return (value, _context, path) =>
    typeof value === "string" && pattern.test(value) ? value : fail(path, `must be ${what}`);
}

export function int(min: number, max: number): Check<number> {
  return (value, _context, path) =>
    Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max
      ? (value as number)
      : fail(path, `must be a whole number from ${min} to ${max}`);
}

/** Milliseconds since the epoch. */
export const epoch: Check<number> = int(1, 8_640_000_000_000_000);

/** An ISO 8601 time. */
export const iso: Check<string> = (value, _context, path) =>
  typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value))
    ? value
    : fail(path, "must be a time");

/** A permission mask as `serializePermissions` writes it: hex, at most 64 bits. */
export const mask: Check<string> = matching(/^[0-9a-f]{1,16}$/, "a permission mask");

export function oneOf<T extends string>(values: readonly T[]): Check<T> {
  return (value, _context, path) =>
    values.includes(value as T) ? (value as T) : fail(path, `must be one of ${values.join(", ")}`);
}

export function exactly<T extends string | null>(expected: T): Check<T> {
  return (value, _context, path) => (value === expected ? expected : fail(path, `must be ${String(expected)}`));
}

export function nullable<T>(check: Check<T>): Check<T | null> {
  return (value, context, path) => (value === null ? null : check(value, context, path));
}

export function optional<T>(check: Check<T>): Check<T | undefined> {
  return (value, context, path) => (value === undefined ? undefined : check(value, context, path));
}

export function list<T>(item: Check<T>, max: number, min = 0): Check<T[]> {
  return (value, context, path) => {
    if (!Array.isArray(value)) return fail(path, "must be a list");
    if (value.length < min || value.length > max) return fail(path, `must hold ${min} to ${max} items`);
    return value.map((entry, index) => item(entry, context, at(path, index)));
  };
}

/**
 * A list in which an item that fails its check is left out, rather than the
 * whole refused: for an answer whose list the receiver can do without part
 * of, such as a server's recent messages. One message it can't take must not
 * stop someone joining a server the owner has already let them into.
 */
export function usableItems<T>(item: Check<T>, max: number): Check<T[]> {
  return (value, context, path) => {
    if (!Array.isArray(value)) return fail(path, "must be a list");
    if (value.length > max) return fail(path, `must hold 0 to ${max} items`);
    return value.flatMap((entry, index) => {
      try {
        return [item(entry, context, at(path, index))];
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        context.dropped?.push(error.message);
        return [];
      }
    });
  };
}

/** A plain object holding these fields; anything else in it is dropped. */
export function object<S extends Shape>(
  shape: S,
  rule?: (value: Parsed<S>, context: SchemaContext, path: string) => void,
): Check<Parsed<S>> {
  return (value, context, path) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail(path, "must be an object");
    const source = value as Record<string, unknown>;
    const parsed = {} as Parsed<S>;
    for (const key of Object.keys(shape) as (keyof S & string)[]) {
      (parsed as any)[key] = shape[key](source[key], context, at(path, key));
    }
    rule?.(parsed, context, path);
    return parsed;
  };
}

/** A plain object of up to `max` named values, each passing `item`. */
export function record<T>(item: Check<T>, max: number): Check<Record<string, T>> {
  return (value, context, path) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail(path, "must be an object");
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > max) return fail(path, `must hold at most ${max} values`);
    const parsed: Record<string, T> = {};
    for (const [key, entry] of entries) {
      if (key.length > 64 || key === "__proto__") return fail(at(path, key), "must be a short name");
      parsed[key] = item(entry, context, at(path, key));
    }
    return parsed;
  };
}

/** Any JSON value, kept as it is, up to a size. */
export function json(maxBytes: number): Check<unknown> {
  return (value, _context, path) => {
    let encoded: string | undefined;
    try {
      encoded = JSON.stringify(value);
    } catch {
      encoded = undefined;
    }
    if (encoded === undefined || encoded.length > maxBytes)
      return fail(path, `must be JSON of at most ${maxBytes} bytes`);
    return value;
  };
}

// ==================== GUIDs ====================

/** A well-formed GUID of this type, from any instance. */
export function guid(type: string): Check<GUID> {
  return (value, _context, path) =>
    parseGuid(value)?.type === type ? (value as GUID) : fail(path, `must be a ${type} GUID`);
}

/** One the sender minted: its own users, and the servers and channels it owns. */
export function owned(type: string): Check<GUID> {
  const shape = guid(type);
  return (value, context, path) => {
    const checked = shape(value, context, path);
    return guidInstance(checked) === context.origin ? checked : fail(path, "must belong to the instance sending it");
  };
}

/** One of ours. */
export function local(type: string): Check<GUID> {
  const shape = guid(type);
  return (value, context, path) => {
    const checked = shape(value, context, path);
    return guidInstance(checked) === context.local ? checked : fail(path, "must belong to this instance");
  };
}

/** Anyone's but ours: another instance never speaks for our users. */
export function foreign(type: string): Check<GUID> {
  const shape = guid(type);
  return (value, context, path) => {
    const checked = shape(value, context, path);
    return guidInstance(checked) !== context.local ? checked : fail(path, "must not belong to this instance");
  };
}

/** The value must be the user the request or activity was sent for. */
function isActor(value: GUID, context: SchemaContext, path: string) {
  if (value !== context.actor) fail(path, "must be the user it was sent for");
}

// ==================== Objects as they cross instances ====================

const PICTURES = [...DEFAULT_IMAGE_EXTENSIONS, "avif"];
/**
 * What each kind of media may be: pictures are shown inline, so only picture
 * formats (or a video for a profile picture or banner); an attachment may be
 * anything, and is only ever downloaded unless it is a format checked to be so.
 */
const EXTENSIONS: Record<IMediaType, readonly string[] | null> = {
  [MediaType.SERVER_ICON]: PICTURES,
  [MediaType.SERVER_BANNER]: PICTURES,
  [MediaType.USER_ICON]: [...PICTURES, ...PROFILE_VIDEO_EXTENSIONS],
  [MediaType.USER_BANNER]: [...PICTURES, ...PROFILE_VIDEO_EXTENSIONS],
  [MediaType.USER_BACKGROUND]: PICTURES,
  [MediaType.BADGE_ICON]: PICTURES,
  [MediaType.CUSTOM_EMOJI]: PICTURES,
  [MediaType.SOUNDBOARD_SOUND]: SOUNDBOARD_AUDIO_EXTENSIONS,
  [MediaType.MESSAGE_ATTACHMENT]: null,
};

/** A reference to media of one type, by a GUID `guidCheck` allows. */
export function mediaRef(mediaType: IMediaType, guidCheck: Check<GUID>): Check<IFederatedMediaRef> {
  return object(
    {
      guid: guidCheck,
      mediaType: exactly(mediaType) as Check<IMediaType>,
      extension: matching(/^[a-z0-9]{1,16}$/, "a lowercase file extension"),
      fileName: nullable(text(128)),
      size: int(0, Number.MAX_SAFE_INTEGER),
    },
    (ref, _context, path) => {
      const allowed = EXTENSIONS[mediaType];
      if (allowed && !allowed.includes(ref.extension)) fail(at(path, "extension"), `can't be ${ref.extension}`);
    },
  );
}

/** Media someone uploaded is held by their own instance. */
function heldByHomeOf(ref: IFederatedMediaRef | null, userGuid: GUID, path: string) {
  if (ref && guidInstance(ref.guid) !== guidInstance(userGuid)) fail(path, "must be held by the user's own instance");
}

const publicProfileCss: Check<string> = (value, _context, path) => {
  if (typeof value !== "string" || profileCssByteLength(value) > PROFILE_CSS_HARD_MAX_BYTES)
    return fail(path, "must be bounded profile CSS");
  if (validateProfileCss(value).length) return fail(path, "must be safe profile CSS");
  return value;
};

const publicProfile = object({
  pronouns: nullable(text(MAX_PRONOUNS_LENGTH)),
  bio: nullable(text(MAX_BIO_LENGTH)),
  primaryColor: nullable(matching(PROFILE_COLOR_PATTERN, "a profile colour")),
  accentColor: nullable(matching(PROFILE_COLOR_PATTERN, "a profile colour")),
  customCss: nullable(publicProfileCss),
});

const userFields = (guidCheck: Check<GUID>) =>
  object(
    {
      guid: guidCheck,
      username: matching(USERNAME_PATTERN, "a username"),
      displayName: nullable(text(32)),
      avatarShape: nullable(oneOf(AVATAR_SHAPES)),
      turbo: optional(bool),
      isBot: optional(bool),
      avatar: nullable(mediaRef(MediaType.USER_ICON, guid("media"))),
      banner: optional(nullable(mediaRef(MediaType.USER_BANNER, guid("media")))),
      statusMessage: nullable(text(MAX_STATUS_MESSAGE_LENGTH)),
      profile: optional(nullable(publicProfile)),
      updatedAt: iso,
    },
    (user, _context, path) => {
      heldByHomeOf(user.avatar, user.guid, at(path, "avatar.guid"));
      heldByHomeOf(user.banner ?? null, user.guid, at(path, "banner.guid"));
    },
  );

/** A user, from any instance: someone a server or conversation lists. */
export const federatedUser: Check<IFederatedUser> = userFields(guid("user"));

/** A user described by their own home instance. */
const ownUser: Check<IFederatedUser> = userFields(owned("user"));

const roleOverride = object({ roleGuid: owned("role"), allowPermissionMask: mask, denyPermissionMask: mask });

const serverChannel = object({
  guid: owned("channel"),
  serverGuid: owned("server") as Check<GUID | null>,
  categoryGuid: nullable(owned("category")),
  type: oneOf([ChannelType.SERVER_TEXT, ChannelType.SERVER_VOICE]) as Check<string>,
  name: nullable(text(128)),
  description: nullable(text(LONG_TEXT)),
  position: int(INT32_MIN, INT32_MAX),
  isPrivate: bool,
  slowModeSeconds: int(0, INT32_MAX),
  isNsfw: optional(bool),
  userLimit: int(0, INT32_MAX),
  syncedWithCategory: bool,
  // channels are made by the owner's own people; never one of ours
  createdByGuid: nullable(foreign("user")),
  overrides: list(roleOverride, MAX_ROLES),
  createdAt: iso,
});

const conversationChannel = object({
  guid: owned("channel"),
  serverGuid: exactly(null) as Check<GUID | null>,
  categoryGuid: exactly(null) as Check<GUID | null>,
  type: exactly(ChannelType.PRIVATE) as Check<string>,
  name: nullable(text(128)),
  description: nullable(text(LONG_TEXT)),
  position: int(INT32_MIN, INT32_MAX),
  isPrivate: bool,
  slowModeSeconds: int(0, INT32_MAX),
  userLimit: int(0, INT32_MAX),
  syncedWithCategory: bool,
  // whoever started it, whose instance owns it
  createdByGuid: nullable(owned("user")),
  overrides: list(roleOverride, 0),
  createdAt: iso,
});

export const serverSnapshot: Check<IFederatedServerSnapshot> = object(
  {
    version: epoch,
    server: object({
      guid: owned("server"),
      name: text(MAX_SERVER_NAME_LENGTH, 1),
      description: nullable(text(LONG_TEXT)),
      color: nullable(text(7)),
      afkTimeoutSeconds: optional(afkTimeout),
      welcomeChannelGuid: optional(nullable(owned("channel"))),
      // ownership can't pass to someone elsewhere; null once the owner's account is gone
      ownerGuid: nullable(owned("user")),
      defaultRoleGuid: nullable(owned("role")),
      icon: nullable(mediaRef(MediaType.SERVER_ICON, owned("media"))),
      banner: nullable(mediaRef(MediaType.SERVER_BANNER, owned("media"))),
      calendarsEnabled: optional(bool),
    }),
    roles: list(
      object({
        guid: owned("role"),
        name: text(MAX_NAME_LENGTH),
        color: nullable(text(7)),
        position: int(INT32_MIN, INT32_MAX),
        systemKey: nullable(text(16)),
        serverPermissionMask: mask,
        defaultChannelPermissionMask: mask,
      }),
      MAX_ROLES,
    ),
    categories: list(
      object({
        guid: owned("category"),
        name: text(MAX_NAME_LENGTH),
        position: int(INT32_MIN, INT32_MAX),
        isPrivate: bool,
        overrides: list(roleOverride, MAX_ROLES),
      }),
      MAX_CATEGORIES,
    ),
    channels: list(serverChannel, MAX_CHANNELS),
    members: list(
      object({
        userGuid: guid("user"),
        nickname: nullable(text(64)),
        timeoutUntil: nullable(iso),
        roleGuids: list(owned("role"), MAX_ROLES),
      }),
      MAX_MEMBERS,
    ),
    users: list(federatedUser, MAX_MEMBERS),
  },
  (snapshot, _context, path) => {
    snapshot.channels.forEach((channel, index) => {
      if (channel.serverGuid !== snapshot.server.guid)
        fail(at(path, `channels.${index}.serverGuid`), "must be this server");
    });
    if (
      snapshot.server.welcomeChannelGuid &&
      !snapshot.channels.some(
        (channel) => channel.guid === snapshot.server.welcomeChannelGuid && channel.type === ChannelType.SERVER_TEXT,
      )
    ) {
      snapshot.server.welcomeChannelGuid = null;
    }
  },
);

export const conversationSnapshot: Check<IFederatedPrivateChannelSnapshot> = object({
  version: epoch,
  channel: conversationChannel,
  members: list(
    object({ userGuid: guid("user"), role: oneOf(CHANNEL_MEMBER_ROLES) as Check<string> }),
    MAX_GROUP_CONVERSATION_MEMBERS,
  ),
  users: list(federatedUser, MAX_GROUP_CONVERSATION_MEMBERS),
});

/**
 * A message as its channel's owner stored it. Its GUID was minted by that
 * owner, or by the instance of the person who wrote it.
 */
export const directedInvite: Check<IFederatedServerInvite> = object(
  {
    guid: guid("invite"),
    server: object({
      guid: guid("server"),
      name: text(MAX_SERVER_NAME_LENGTH, 1),
      icon: nullable(mediaRef(MediaType.SERVER_ICON, guid("media"))),
      // older owners don't send it
      banner: optional(nullable(mediaRef(MediaType.SERVER_BANNER, guid("media")))),
    }),
    inviterGuid: guid("user"),
    inviteeGuid: guid("user"),
    status: oneOf(["pending", "accepted", "declined", "cancelled"] as const),
    updatedAt: iso,
  },
  (invite, _context, path) => {
    if (guidInstance(invite.guid) !== guidInstance(invite.server.guid))
      fail(path, "an invitation belongs to its server owner");
    if (invite.server.icon && guidInstance(invite.server.icon.guid) !== guidInstance(invite.server.guid))
      fail(path, "the server owner holds its icon");
    if (invite.server.banner && guidInstance(invite.server.banner.guid) !== guidInstance(invite.server.guid))
      fail(path, "the server owner holds its banner");
    if (invite.inviterGuid === invite.inviteeGuid) fail(path, "an invitation must name another recipient");
  },
);
const ownDirectedInvite: Check<IFederatedServerInvite> = (value, context, path) => {
  const invite = directedInvite(value, context, path);
  if (guidInstance(invite.guid) !== context.origin)
    fail(path, "only the server owner may issue or resolve an invitation");
  return invite;
};

const statusEmoji: Check<string> = (value, _context, path) =>
  isStatusEmoji(value) ? value : fail(path, "must be a single emoji");

const reactionEmoji = object(
  {
    guid: guid("emoji"),
    name: matching(CUSTOM_EMOJI_NAME_PATTERN, "an emoji name"),
    media: mediaRef(MediaType.CUSTOM_EMOJI, guid("media")),
  },
  (emoji, _context, path) => {
    if (guidInstance(emoji.guid) !== guidInstance(emoji.media.guid))
      fail(path, "an emoji's media belongs to its source");
  },
);

const reactionSnapshot: Check<IFederatedReactionSnapshot> = object(
  {
    version: int(0, Number.MAX_SAFE_INTEGER),
    entries: list(
      object({
        emoji: nullable(text(64, 1)),
        customEmoji: nullable(reactionEmoji),
        userGuids: list(guid("user"), MAX_MEMBERS, 1),
      }),
      100_000,
    ),
    users: list(federatedUser, MAX_MEMBERS),
  },
  (snapshot, _context, path) => {
    const users = new Set(snapshot.users.map((user) => user.guid));
    const entries = new Set<string>();
    for (const entry of snapshot.entries) {
      if ((entry.emoji === null) === (entry.customEmoji === null)) fail(path, "choose Unicode or custom emoji");
      if (entry.emoji !== null && !isPlausibleUnicodeEmoji(entry.emoji)) fail(path, "choose a single Unicode emoji");
      const key = entry.customEmoji?.guid ?? entry.emoji!;
      if (entries.has(key)) fail(path, "reaction entries must be unique");
      entries.add(key);
      if (new Set(entry.userGuids).size !== entry.userGuids.length || entry.userGuids.some((guid) => !users.has(guid)))
        fail(path, "reaction users must be unique and described");
    }
  },
);

export const federatedMessage: Check<IFederatedMessage> = object(
  {
    guid: guid("message"),
    channelGuid: owned("channel"),
    authorGuid: nullable(guid("user")),
    systemType: optional(nullable(oneOf(["member_joined", "calendar_event_reminder"] as const))),
    content: text(MAX_MESSAGE_CONTENT_LENGTH),
    replyToGuid: nullable(guid("message")),
    isEdited: bool,
    isUrgent: bool,
    mentionEveryone: bool,
    mentionUserGuids: list(guid("user"), MAX_MEMBERS),
    mentionDirectUserGuids: list(guid("user"), MAX_MEMBERS),
    mentionRoleUserGuids: list(guid("user"), MAX_MEMBERS),
    hiddenReason: nullable(text(16)),
    attachments: list(mediaRef(MediaType.MESSAGE_ATTACHMENT, guid("media")), MAX_ATTACHMENTS),
    reactions: optional(reactionSnapshot),
    invite: optional(nullable(directedInvite)),
    createdAt: iso,
    updatedAt: iso,
  },
  (message, context, path) => {
    const minter = guidInstance(message.guid);
    if (message.systemType) {
      if (
        message.authorGuid !== null ||
        minter !== context.origin ||
        message.attachments.length ||
        message.replyToGuid ||
        message.isEdited ||
        message.isUrgent ||
        message.invite
      ) {
        fail(path, "a server event must be authored only by its channel owner, without user content");
      }
      return;
    }
    if (message.authorGuid === null) {
      // the channel owner's record of a message whose author has deleted their account: kept as
      // written, by nobody, with only files the owner or the message's minter holds
      if (message.invite) fail(at(path, "invite"), "must be sent by its inviter");
      message.attachments.forEach((ref, index) => {
        if (ref && guidInstance(ref.guid) !== context.origin && guidInstance(ref.guid) !== minter)
          fail(at(path, `attachments.${index}.guid`), "must be held by the channel's owner or the message's minter");
      });
      return;
    }
    const authorGuid = message.authorGuid;
    if (message.invite && message.invite.inviterGuid !== authorGuid)
      fail(at(path, "invite.inviterGuid"), "must be the message author");
    if (minter !== context.origin && minter !== guidInstance(message.authorGuid)) {
      fail(at(path, "guid"), "must be minted by the channel's owner or its author's instance");
    }
    message.attachments.forEach((ref, index) => heldByHomeOf(ref, authorGuid, at(path, `attachments.${index}.guid`)));
  },
);

const liveUser = object({
  userGuid: guid("user"),
  username: text(256),
  isMuted: bool,
  isDeaf: bool,
  isAfk: optional(bool),
  streams: list(
    object({
      streamType: oneOf(Object.values(ChannelStreamType)),
      streamData: json(MAX_STREAM_DATA_BYTES),
    }),
    MAX_STREAMS,
  ),
});
/** How far ahead of our clock another instance's may run. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
/**
 * A roster's version is the sender's clock, and every later roster must be
 * newer: one stamped far in the future would lock out all that follow.
 */
const liveVersion: Check<number> = (value, context, path) => {
  const version = epoch(value, context, path);
  return version > Date.now() + CLOCK_SKEW_MS ? fail(path, "must not be ahead of the current time") : version;
};
const channelLive = object({ version: liveVersion, users: list(liveUser, MAX_LIVE_USERS) });

/** An activity's page: a web address, with nothing in it but where the page is. */
const activityUrl: Check<string> = (value, context, path) => {
  const checked = text(MAX_ACTIVITY_URL_LENGTH, 1)(value, context, path);
  let url: URL | null = null;
  try {
    url = new URL(checked);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    return fail(path, "must be a web address");
  }
  return checked;
};

const callActivity: Check<IFederatedCallActivity> = object({
  id: int(1, Number.MAX_SAFE_INTEGER),
  name: text(MAX_ACTIVITY_NAME_LENGTH, 1),
  url: activityUrl,
  description: nullable(text(MAX_ACTIVITY_DESCRIPTION_LENGTH)),
  revision: int(0, INT32_MAX),
});

/** What is open in a call, as the instance whose call it is tells it. */
const activitySession: Check<IFederatedActivitySession> = object(
  {
    id: text(64, 1),
    activity: callActivity,
    startedByGuid: nullable(guid("user")),
    startedAt: epoch,
    participants: list(object({ userGuid: guid("user"), pageId: int(1, Number.MAX_SAFE_INTEGER) }), MAX_LIVE_USERS),
  },
  (session, _context, path) => {
    // a page tells its people apart by these
    if (new Set(session.participants.map((entry) => entry.pageId)).size !== session.participants.length)
      fail(at(path, "participants"), "must each have a page id of their own");
  },
);

const soundboard: Check<IFederatedSoundboard> = object(
  {
    serverGuid: owned("server"),
    version: epoch,
    categories: optional(
      list(
        object({
          id: int(1, Number.MAX_SAFE_INTEGER),
          guid: owned("soundcategory"),
          name: text(MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH * 2, 1),
        }),
        MAX_SOUNDBOARD_CATEGORIES,
      ),
    ),
    uncategorizedPosition: optional(int(0, MAX_SOUNDBOARD_CATEGORIES)),
    sounds: list(
      object({
        id: int(1, Number.MAX_SAFE_INTEGER),
        guid: owned("sound"),
        categoryId: optional(nullable(int(1, Number.MAX_SAFE_INTEGER))),
        name: text(32, 1),
        emoji: nullable(text(64, 1)),
        volume: int(0, 100),
        durationMs: int(1, INT32_MAX),
        media: mediaRef(MediaType.SOUNDBOARD_SOUND, owned("media")),
        createdAt: iso,
      }),
      10_000,
    ),
  },
  (value, _context, path) => {
    const categories = value.categories ?? [];
    if (
      categories.some(
        (category) => !category.name.trim() || [...category.name].length > MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH,
      )
    )
      fail(at(path, "categories.name"), "must be a visible category name within the character limit");
    const categoryIds = new Set(categories.map((category) => category.id));
    if (
      categoryIds.size !== categories.length ||
      new Set(categories.map((category) => category.guid)).size !== categories.length ||
      new Set(categories.map((category) => category.name.trim().toLowerCase())).size !== categories.length
    )
      fail(at(path, "categories"), "must have unique category IDs, GUIDs and names");
    if (
      new Set(value.sounds.map((sound) => sound.id)).size !== value.sounds.length ||
      new Set(value.sounds.map((sound) => sound.guid)).size !== value.sounds.length
    )
      fail(at(path, "sounds"), "must have unique sound IDs and GUIDs");
    for (const sound of value.sounds) {
      if (sound.categoryId != null && !categoryIds.has(sound.categoryId))
        fail(at(path, "sounds.categoryId"), "must refer to a category in this soundboard");
      if (sound.emoji !== null && !isPlausibleUnicodeEmoji(sound.emoji))
        fail(at(path, "sounds.emoji"), "must be a Unicode emoji");
    }
  },
);

// ==================== Activities ====================

const activityPayloads: { [K in FederationActivityType]: Check<IFederationActivityPayloads[K]> } = {
  "server.invite.updated": object({ invite: ownDirectedInvite }),
  "user.updated": object({ user: ownUser }, (payload, context, path) =>
    isActor(payload.user.guid, context, at(path, "user.guid")),
  ),

  // the asker's instance names the friendship
  "friend.requested": object(
    { from: ownUser, toGuid: local("user"), friendshipGuid: owned("friendship") },
    (payload, context, path) => isActor(payload.from.guid, context, at(path, "from.guid")),
  ),
  "friend.accepted": object(
    { by: ownUser, requesterGuid: local("user"), friendshipGuid: guid("friendship") },
    (payload, context, path) => isActor(payload.by.guid, context, at(path, "by.guid")),
  ),
  "friend.removed": object(
    { byGuid: owned("user"), otherGuid: local("user"), friendshipGuid: nullable(guid("friendship")) },
    (payload, context, path) => isActor(payload.byGuid, context, at(path, "byGuid")),
  ),

  "server.snapshot": object({ snapshot: serverSnapshot }),
  "server.soundboard.updated": soundboard,
  "server.removed": object({ serverGuid: owned("server"), userGuids: nullable(list(guid("user"), MAX_MEMBERS)) }),

  "channel.snapshot": object({ snapshot: conversationSnapshot }),
  "channel.removed": object({
    channelGuid: owned("channel"),
    userGuids: nullable(list(guid("user"), MAX_GROUP_CONVERSATION_MEMBERS)),
  }),
  // a conversation of ours, and the sender's own people it won't put in it
  "channel.members.declined": object({
    channelGuid: local("channel"),
    userGuids: list(owned("user"), MAX_GROUP_CONVERSATION_MEMBERS, 1),
  }),

  "message.created": object(
    { message: federatedMessage, author: nullable(federatedUser) },
    (payload, _context, path) => {
      if (payload.message.systemType ? payload.author !== null : payload.author?.guid !== payload.message.authorGuid)
        fail(at(path, "author.guid"), "must be the message's author");
    },
  ),
  "message.updated": object({ message: federatedMessage }),
  "message.deleted": object({ messageGuid: guid("message"), channelGuid: owned("channel") }),

  "channel.live.updated": object({
    channelGuid: owned("channel"),
    live: channelLive,
  }),
  "channel.call.ringing": object({ channelGuid: owned("channel"), caller: federatedUser }),
  "channel.call.cancelled": object({ channelGuid: owned("channel"), callerGuid: nullable(guid("user")) }),
  // the owner of a call, telling one of our users' clients what it did to them
  "channel.call.user": object({
    channelGuid: owned("channel"),
    userGuid: local("user"),
    kind: oneOf(["disconnected", "access_revoked", "move_requested"] as const),
    toChannelGuid: optional(owned("channel")),
    temporary: optional(bool),
  }),

  // someone of the sender's typing in one of our channels
  "channel.typing.set": object({ channelGuid: local("channel"), typing: bool }, (_payload, context, path) => {
    if (!context.actor) fail(at(path, "actor"), "is required");
  }),
  "channel.typing.updated": object({
    channelGuid: owned("channel"),
    users: list(object({ userGuid: guid("user"), username: text(256) }), MAX_TYPING_USERS),
  }),
  // someone of the sender's buzzing one of our conversations
  "channel.buzz.sent": object({ channelGuid: local("channel") }, (_payload, context, path) => {
    if (!context.actor) fail(at(path, "actor"), "is required");
  }),
  // a buzz in a conversation the sender owns, from someone not of ours: ours shake their own screens
  "channel.buzz": object({ channelGuid: owned("channel"), senderGuid: foreign("user") }),
  "user.presence.updated": object(
    {
      userGuid: owned("user"),
      activeStatus: oneOf(USER_STATUSES),
      mobilePlatform: optional(nullable(oneOf(["ios", "android"] as const))),
      statusMessage: nullable(text(MAX_STATUS_MESSAGE_LENGTH)),
      statusEmoji: nullable(statusEmoji),
      masks: list(object({ viewerGuid: local("user"), status: oneOf(USER_STATUSES) }), MAX_PEER_MASKS),
    },
    (payload, context, path) => isActor(payload.userGuid, context, at(path, "userGuid")),
  ),
  // an event of a server the sender owns changed: ours ask it again
  "server.calendar.updated": object({
    serverGuid: owned("server"),
    eventId: int(1, Number.MAX_SAFE_INTEGER),
    change: oneOf(["created", "updated", "deleted"] as const),
  }),
  // what is open in a call of the sender's
  "channel.activity.updated": object({
    channelGuid: owned("channel"),
    session: nullable(activitySession),
    version: liveVersion,
  }),
};

const envelope = object({
  // `activity:<origin>:<uuid>`, so ids from different instances never collide
  id: owned("activity"),
  type: oneOf(FEDERATION_ACTIVITY_TYPES),
  origin: (value: unknown, context: SchemaContext, path: string) =>
    value === context.origin ? context.origin : fail(path, "must be the instance sending it"),
  actor: nullable(owned("user")),
  createdAt: iso,
  payload: anything,
});

/** Check one activity from `origin`; throws a SchemaError naming what is wrong. */
export function checkActivity(origin: string, local: string, value: unknown): IFederationActivity {
  const context: SchemaContext = { origin, local, actor: null };
  const head = envelope(value, context, "");
  const payload = activityPayloads[head.type](head.payload, { ...context, actor: head.actor }, "payload");
  return { ...head, payload } as IFederationActivity;
}

// ==================== Requests to us ====================

export const requestBodies = {
  reaction: object(
    { emoji: nullable(text(64, 1)), customEmojiGuid: nullable(guid("emoji")), remove: bool },
    (body, _context, path) => {
      if ((body.emoji === null) === (body.customEmojiGuid === null)) fail(path, "choose Unicode or custom emoji");
      if (body.emoji !== null && !isPlausibleUnicodeEmoji(body.emoji)) fail(path, "choose a single Unicode emoji");
    },
  ),
  inbox: object({ activities: list(anything, MAX_ACTIVITIES_PER_DELIVERY, 1) }),
  conversationMembers: object({ userGuids: list(guid("user"), MAX_GROUP_CONVERSATION_MEMBERS, 1) }),
  issueServerInvite: object({ inviteeGuid: guid("user"), requestId: owned("message") }),
  sendMessage: object({
    // the writer's own instance names their message
    guid: owned("message"),
    content: text(MAX_MESSAGE_CONTENT_LENGTH),
    replyToGuid: optional(nullable(guid("message"))),
    urgent: optional(bool),
    attachments: optional(list(mediaRef(MediaType.MESSAGE_ATTACHMENT, owned("media")), MAX_ATTACHMENTS)),
    inviteGuid: optional(guid("invite")),
  }),
  editMessage: object({ content: text(MAX_MESSAGE_CONTENT_LENGTH, 1) }),
  // one of the sender's users opening, joining, leaving or closing the activity of a call of ours
  channelActivity: object(
    {
      action: oneOf(["start", "join", "leave", "end"] as const),
      activityId: optional(int(1, Number.MAX_SAFE_INTEGER)),
    },
    (body, context, path) => {
      if (!context.actor) fail(at(path, "actor"), "is required");
      if (body.action === "start" && body.activityId === undefined) fail(at(path, "activityId"), "is required");
    },
  ),
  // what pages in an activity sent: to the instance whose call it is, from the sender's own users;
  // from it, for ours
  activityMessages: object(
    {
      channelGuid: guid("channel"),
      sessionId: text(64, 1),
      messages: list(
        object({
          fromGuid: guid("user"),
          fromPageId: optional(int(1, Number.MAX_SAFE_INTEGER)),
          toGuids: optional(list(guid("user"), MAX_LIVE_USERS)),
          data: json(MAX_ACTIVITY_MESSAGE_BYTES),
        }),
        MAX_ACTIVITY_MESSAGES_PER_DELIVERY,
        1,
      ),
    },
    (body, context, path) => {
      const owner = guidInstance(body.channelGuid);
      if (owner !== context.local && owner !== context.origin)
        fail(at(path, "channelGuid"), "must be a channel of this instance or of the one sending");
      // to the owner of the call, an instance speaks only for its own users
      if (owner === context.local && body.messages.some((message) => guidInstance(message.fromGuid) !== context.origin))
        fail(at(path, "messages.fromGuid"), "must belong to the instance sending it");
    },
  ),
  // a change to one of our servers by a member from the sender; what it names is checked against
  // the route it is for (federation/manage.ts), and the rest by that route's own handlers
  manage: object(
    {
      route: text(64, 1),
      params: record(text(256), 8),
      query: record(text(256), 16),
      body: optional(json(MAX_MANAGE_BODY_BYTES)),
    },
    (_body, context, path) => {
      if (!context.actor) fail(at(path, "actor"), "is required");
    },
  ),
  voiceRoute: object({
    channelGuid: local("channel"),
    // the instance the caller asks to host a new call on; checked against the conversation by the owner
    host: optional((value, _context, path) =>
      isInstanceDomain(value) ? value : fail(path, "must be an instance domain"),
    ),
  }),
  voiceVerify: object({ channelGuid: local("channel"), userGuid: guid("user"), callId: text(64, 1) }),
  voiceEnforce: object({
    channelGuid: owned("channel"),
    callId: text(64, 1),
    action: oneOf(["reconcile", "delete"] as const),
  }),
  voiceLive: object({
    channelGuid: local("channel"),
    callId: text(64, 1),
    live: channelLive,
    finished: bool,
  }),
  voiceToken: object(
    {
      channelGuid: guid("channel"),
      callId: optional(text(64, 1)),
      entranceSoundId: optional(int(1, Number.MAX_SAFE_INTEGER)),
      client: optional(oneOf(["desktop", "mobile"] as const)),
    },
    (body, context, path) => {
      if (guidInstance(body.channelGuid) !== context.local && !body.callId)
        fail(at(path, "channelGuid"), "must belong to this instance unless a reserved call is specified");
    },
  ),
  voiceAfk: object({ channelGuid: guid("channel"), isAfk: bool }),
  voiceState: object({
    channelGuid: guid("channel"),
    isMuted: bool,
    isDeaf: bool,
    participantSid: optional(text(128, 1)),
  }),
};

export type FederationRequestBody = keyof typeof requestBodies;

// ==================== Answers to our requests ====================

export const responses = {
  serverSoundboard: soundboard,
  presence: object({
    updatedAt: iso,
    presence: object({
      userGuid: owned("user"),
      activeStatus: oneOf(USER_STATUSES),
      mobilePlatform: optional(nullable(oneOf(["ios", "android"] as const))),
      statusMessage: nullable(text(MAX_STATUS_MESSAGE_LENGTH)),
      statusEmoji: nullable(statusEmoji),
      masks: list(object({ viewerGuid: local("user"), status: oneOf(USER_STATUSES) }), MAX_PEER_MASKS),
    }),
  }),
  reactionEmoji: object({ emoji: reactionEmoji }, (body, context, path) => {
    if (guidInstance(body.emoji.guid) !== context.origin) fail(path, "only an emoji's source describes it");
  }),
  reactions: object({ messageGuid: guid("message"), channelGuid: owned("channel"), reactions: reactionSnapshot }),
  emojiMedia: object({ media: mediaRef(MediaType.CUSTOM_EMOJI, owned("media")) }),
  directedInvite: object({ invite: ownDirectedInvite }),
  directedInviteAnswer: object(
    {
      invite: ownDirectedInvite,
      snapshot: optional(serverSnapshot),
      messages: optional(usableItems(federatedMessage, MAX_CHANNELS * MESSAGE_PAGE_SIZE)),
    },
    (answer, _context, path) => {
      if ((answer.snapshot || answer.messages) && answer.invite.status !== "accepted")
        fail(path, "only accepted invitations admit membership");
      if (answer.snapshot && answer.snapshot.server.guid !== answer.invite.server.guid)
        fail(at(path, "snapshot.server.guid"), "must be the invited server");
      if (answer.messages && !answer.snapshot) fail(at(path, "messages"), "requires its server snapshot");
      if (
        answer.snapshot &&
        answer.messages?.some(
          (message) => !answer.snapshot!.channels.some((channel) => channel.guid === message.channelGuid),
        )
      )
        fail(at(path, "messages"), "must belong to the invited server snapshot");
    },
  ),
  user: object({ user: ownUser }) as Check<IFederationUserResponse>,
  invite: object({
    invite: object({
      code: text(64, 1),
      server: object({
        guid: owned("server"),
        name: text(MAX_SERVER_NAME_LENGTH, 1),
        description: nullable(text(LONG_TEXT)),
        // an instance from before previews carried the server's pictures sends neither
        icon: optional(nullable(mediaRef(MediaType.SERVER_ICON, owned("media")))),
        banner: optional(nullable(mediaRef(MediaType.SERVER_BANNER, owned("media")))),
        memberCount: int(0, Number.MAX_SAFE_INTEGER),
      }),
      inviter: nullable(ownUser),
      expiresAt: nullable(iso),
      isMember: bool,
    }),
  }) as Check<{ invite: IFederationInvitePreview }>,
  server: object({
    snapshot: serverSnapshot,
    messages: usableItems(federatedMessage, MAX_CHANNELS * MESSAGE_PAGE_SIZE),
    alreadyMember: optional(bool),
  }) as Check<IFederationServerResponse & { alreadyMember?: boolean }>,
  serverLive: object({
    channels: list(object({ channelGuid: owned("channel"), live: channelLive }), MAX_CHANNELS),
    users: list(federatedUser, MAX_MEMBERS),
  }) as Check<IFederationServerLiveResponse>,
  conversation: object({
    snapshot: conversationSnapshot,
    messages: usableItems(federatedMessage, MESSAGE_PAGE_SIZE),
  }) as Check<IFederationPrivateChannelResponse>,
  messages: object({
    messages: usableItems(federatedMessage, MESSAGE_PAGE_SIZE),
    users: list(federatedUser, MESSAGE_PAGE_SIZE),
  }) as Check<IFederationMessagesResponse>,
  message: object({ message: federatedMessage }) as Check<IFederationMessageResponse>,
  channelActivity: object({
    session: nullable(activitySession),
    version: liveVersion,
    activities: optional(list(callActivity, MAX_ACTIVITIES)),
  }) as Check<IFederationChannelActivityResponse>,
  manage: object({
    status: int(200, 299),
    body: (value: unknown, context: SchemaContext, path: string) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return fail(path, "must be an object");
      return json(MAX_MANAGE_ANSWER_BYTES)(value, context, path) as Record<string, unknown>;
    },
    snapshot: optional(nullable(serverSnapshot)),
    soundboard: optional(soundboard),
  }) as Check<IFederationManageResponse>,
  voiceRoute: object({
    callId: text(64, 1),
    generation: int(1, Number.MAX_SAFE_INTEGER),
    hostDomain: text(253, 1),
    encryptionKey: text(1024, 1),
    started: bool,
    initiatorGuid: optional(guid("user")),
  }),
  voiceToken: object({
    participantToken: text(8192, 1),
    serverUrl: text(2048, 1),
    roomName: text(256),
    encryptionKey: optional(text(1024)),
  }) as Check<IFederationVoiceTokenResponse>,
  voiceAfk: object({ isAfk: bool }),
  voiceState: object({ isMuted: bool, isDeaf: bool }),
};

export type FederationResponse = keyof typeof responses;
export type FederationResponseOf<K extends FederationResponse> = ReturnType<(typeof responses)[K]>;

/** Check another instance's answer to one of our requests. */
export function checkResponse<K extends FederationResponse>(
  name: K,
  origin: string,
  local: string,
  value: unknown,
  dropped?: string[],
): FederationResponseOf<K> {
  return responses[name](value, { origin, local, actor: null, dropped }, "") as FederationResponseOf<K>;
}
