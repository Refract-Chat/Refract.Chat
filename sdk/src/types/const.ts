import { MIN_CUSTOM_EMOJI_NAME_LENGTH, MAX_CUSTOM_EMOJI_NAME_LENGTH } from "./limits.js";
import type { IHotkeyBindings } from "../hotkeys.js";

// ==================== User Status ====================

/**
 * User active status values
 * - ONLINE: User is actively using the app
 * - IDLE: User hasn't interacted for a period of time
 * - BUSY: User is busy but can still receive notifications
 * - DND: Do Not Disturb - user is available but doesn't want interruptions
 * - OFFLINE: User is not connected
 */
export const UserActiveStatus = {
  ONLINE: "online",
  IDLE: "idle",
  BUSY: "busy",
  DND: "dnd",
  OFFLINE: "offline",
} as const;

export type IUserStatus = (typeof UserActiveStatus)[keyof typeof UserActiveStatus];

/** Mobile operating system reported by the user's active client. */
export type IMobilePlatform = "ios" | "android";

export function parseMobilePlatform(value: unknown): IMobilePlatform | null {
  return value === "ios" || value === "android" ? value : null;
}

// Array of all status values for iteration
export const USER_STATUSES = Object.values(UserActiveStatus);

// User active status labels for UI display
export const UserActiveStatusLabels: Record<IUserStatus, string> = {
  online: "Online",
  idle: "Away",
  busy: "Busy",
  dnd: "Do Not Disturb",
  offline: "Offline",
};

// ==================== Client Kind ====================

/**
 * Which of Refract's apps someone is using: the mobile app, or the desktop
 * app or a browser. A call tells them apart, so each person can be heard at a
 * volume for each: a phone's microphone is usually far louder than a headset's.
 */
export const ClientKind = {
  DESKTOP: "desktop",
  MOBILE: "mobile",
} as const;

export type IClientKind = (typeof ClientKind)[keyof typeof ClientKind];

/** the request header the mobile app names itself with; a request without it is the desktop kind */
export const CLIENT_KIND_HEADER = "X-Refract-Client";

/** the LiveKit participant attribute that carries it into a call */
export const CLIENT_KIND_ATTRIBUTE = "client";

/** The selected entrance clip for a client that can play it, so listeners can omit the usual join cue. */
export const ENTRANCE_SOUND_ATTRIBUTE = "entranceSound";

/** a client kind from a header or an attribute: anything but the mobile app's is the desktop kind */
export function parseClientKind(value: unknown): IClientKind {
  return value === ClientKind.MOBILE ? ClientKind.MOBILE : ClientKind.DESKTOP;
}

// ==================== User Instance Roles ====================

/**
 * Global user roles at the instance (system) level
 * - ADMIN: Full system administrator
 * - MOD: Global moderator
 * - USER: Regular user
 * - NEW: Newly registered user pending approval or email verification
 */
export const UserInstanceRole = {
  ADMIN: "ADMIN",
  MOD: "MOD",
  USER: "USER",
  NEW: "NEW",
  DENIED: "DENIED",
} as const;

export type IUserInstanceRole = (typeof UserInstanceRole)[keyof typeof UserInstanceRole];

export const USER_INSTANCE_ROLES = Object.values(UserInstanceRole);

/**
 * The only roles a copy of someone from another instance can hold here: let in,
 * or shut out. Their own instance manages their account.
 */
export const REMOTE_USER_INSTANCE_ROLES: readonly IUserInstanceRole[] = [
  UserInstanceRole.USER,
  UserInstanceRole.DENIED,
];

// ==================== User Auth Methods ====================

/**
 * Authentication methods a user can use to sign in
 * - LOCAL: Local email/password authentication
 * - OAUTH: Generic OAuth provider
 * - OAUTH_GOOGLE: Google OAuth specifically
 */
export const UserAuthMethod = {
  LOCAL: "local",
  OAUTH: "oauth",
  OAUTH_GOOGLE: "oauth-google",
} as const;

export type IUserAuthMethod = (typeof UserAuthMethod)[keyof typeof UserAuthMethod];

export const USER_AUTH_METHODS = Object.values(UserAuthMethod);

// ==================== Channel Types ====================

/**
 * Types of channels in the system
 * - SERVER_TEXT: Text-based channel in a server
 * - SERVER_VOICE: Voice/video channel in a server
 * - PRIVATE: Private direct message channel between users
 */
export const ChannelType = {
  SERVER_TEXT: "SERVER_TEXT",
  SERVER_VOICE: "SERVER_VOICE",
  PRIVATE: "PRIVATE",
} as const;

export type IChannelType = (typeof ChannelType)[keyof typeof ChannelType];

export const CHANNEL_TYPE = Object.values(ChannelType);

// ==================== Channel Member Roles ====================

/**
 * Roles for members within a specific channel
 * - ADMIN: Channel administrator
 * - MEMBER: Regular channel member
 */
export const ChannelMemberRole = {
  ADMIN: "ADMIN",
  MEMBER: "MEMBER",
} as const;

export type IChannelMemberRole = (typeof ChannelMemberRole)[keyof typeof ChannelMemberRole];

export const CHANNEL_MEMBER_ROLES = Object.values(ChannelMemberRole);

/** the most people a group conversation can hold, its creator included */
export const MAX_GROUP_CONVERSATION_MEMBERS = 25;

// ==================== Token Types ====================

/**
 * FEDERATED stands in for a session for someone from another instance in a
 * call here; it is never issued to anyone as a credential.
 */
export type ITokenType = "LOGIN" | "SESSION" | "REFRESH" | "RESET" | "VALIDATION" | "LIVEKIT" | "BOT" | "FEDERATED";

// ==================== Friendship Status ====================

/**
 * States of friendship relationships between users
 * - PENDING: Friendship request has been sent, awaiting acceptance
 * - ACCEPTED: Users are friends
 * - BLOCKED: One user has blocked the other
 */
export const FriendshipStatus = {
  PENDING: "PENDING",
  ACCEPTED: "ACCEPTED",
  BLOCKED: "BLOCKED",
} as const;

export type IFriendShipStatus = (typeof FriendshipStatus)[keyof typeof FriendshipStatus];

export const FRIENDSHIP_STATUSES = Object.values(FriendshipStatus);

// ==================== Media Types ====================

/**
 * Types of media files that can be uploaded
 * - SERVER_ICON: Server icon image
 * - SERVER_BANNER: Server banner image
 * - USER_ICON: User icon image
 * - USER_BANNER: User banner image
 * - MESSAGE_ATTACHMENT: Message attachment file
 * - CUSTOM_EMOJI: Custom emoji image, usable in messages and reactions
 * - USER_BACKGROUND: The tall image behind a user's full-height profile panel
 * - BADGE_ICON: A badge's picture, for server and instance badges
 * - SOUNDBOARD_SOUND: A short clip on a server's soundboard, played into voice calls
 */
export const MediaType = {
  SERVER_ICON: "server_icon",
  SERVER_BANNER: "server_banner",
  USER_ICON: "user_icon",
  USER_BANNER: "user_banner",
  MESSAGE_ATTACHMENT: "message_attachment",
  CUSTOM_EMOJI: "custom_emoji",
  USER_BACKGROUND: "user_background",
  BADGE_ICON: "badge_icon",
  SOUNDBOARD_SOUND: "soundboard_sound",
} as const;

export type IMediaType = (typeof MediaType)[keyof typeof MediaType];

export const MEDIA_TYPES = Object.values(MediaType);

// ==================== Upload Limits ====================

/**
 * Extensions accepted for image-only uploads (avatars, icons, banners).
 *
 * These are the built-in defaults. An instance can override them via
 * the `uploads.imageExtensions` instance setting.
 */
export const DEFAULT_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"];

/**
 * Extensions accepted as message attachments.
 *
 * Override via the `uploads.attachmentExtensions` instance setting.
 */
export const DEFAULT_ATTACHMENT_EXTENSIONS = [
  ...DEFAULT_IMAGE_EXTENSIONS,
  "pdf",
  "txt",
  "md",
  "json",
  "csv",
  "zip",
  "mp4",
  "webm",
  "mp3",
  "wav",
  "ogg",
];

/**
 * Maximum media items accepted on a single message.
 *
 * Override via the `uploads.maxAttachmentsPerMessage` instance setting.
 */
export const DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE = 10;

/** Default structured-request ceiling; the server can override media.uploads.jsonBodyLimitBytes. */
export const JSON_PAYLOAD_LIMIT_BYTES = 100 * 1024;
/** File limits shown as MB in settings; one MB is 1024 * 1024 bytes. */
export const DEFAULT_MAX_FILE_SIZE_MB = 100;
export const DEFAULT_MAX_FILE_SIZE_BYTES = DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024;
export const MIN_FILE_SIZE_MB = 1;
export const MAX_FILE_SIZE_MB = 1024;
/** Default emoji limits; instances advertise their configured values in uploads.emoji. */
export const MAX_EMOJI_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MAX_EMOJI_IMAGE_BYTES = 1024 * 1024;
export const MAX_EMOJI_FILES_PER_IMPORT = 250;
export const MAX_EMOJI_ARCHIVE_ENTRIES = 1000;

// ==================== Soundboard ====================

/** Supported soundboard containers; codec support depends on the browser decoding the clip. */
export const SOUNDBOARD_AUDIO_EXTENSIONS = ["mp3", "wav", "ogg", "webm", "m4a", "aac", "flac", "opus"];
export const MAX_SOUNDBOARD_SOUND_BYTES = 5 * 1024 * 1024;
export const MAX_SOUNDBOARD_SOUND_DURATION_MS = 30_000;
export const MAX_SOUNDBOARD_SOUNDS_PER_SERVER = 50;
export const MAX_SOUNDBOARD_NAME_LENGTH = 32;
export const MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH = 32;
export const MAX_SOUNDBOARD_CATEGORIES = 100;
/** The name a soundboard track is published under, so other clients can tell it from someone's voice. */
export const SOUNDBOARD_TRACK_NAME = "soundboard";

/**
 * How long one person must wait between `/buzz` nudges in the same channel.
 *
 * Override via the `servers.buzzCooldownSeconds` instance setting.
 */
export const DEFAULT_BUZZ_COOLDOWN_SECONDS = 60;

/**
 * Where Refract.Chat's own source is published. The apps link to it as their
 * source, and an instance that sets no `config.sourceCodeUrl` reports it.
 * An instance running modified code must point `config.sourceCodeUrl` at its own
 * source instead: the AGPL requires offering it to the people who use the server.
 */
export const DEFAULT_SOURCE_CODE_URL = "https://github.com/Refract-Chat/Refract.Chat";

/**
 * The cooldown cannot be turned off by setting it to nothing - an instance
 * that wants no buzzing sets `config.buzz.enabled: false` instead, which says
 * so plainly rather than leaving a nudge that can be repeated continuously.
 */
export const MIN_BUZZ_COOLDOWN_SECONDS = 1;
export const MAX_BUZZ_COOLDOWN_SECONDS = 86_400;

/**
 * Extensions are interpolated into stored file names and S3 object keys, so an
 * instance may only configure plain alphanumeric values - no dots, slashes or
 * path segments.
 */
export const UPLOAD_EXTENSION_PATTERN = /^[a-z0-9]+$/;

// ==================== Custom Emoji ====================

/**
 * Custom emoji are referenced in message content and reactions as `:name:`, so
 * the name has to be unambiguous to parse and safe to store.
 *
 * Hyphens are allowed because emote packs name their files that way
 * (`5450-pepe-dab.png` imports as `:pepe-dab:`). A name must still start with
 * an alphanumeric so it cannot be confused with punctuation, and `:` is
 * excluded so the delimiter stays unambiguous.
 */
const CUSTOM_EMOJI_NAME_SOURCE = `[a-zA-Z0-9][a-zA-Z0-9_-]{${MIN_CUSTOM_EMOJI_NAME_LENGTH - 1},${MAX_CUSTOM_EMOJI_NAME_LENGTH - 1}}`;
export const CUSTOM_EMOJI_NAME_PATTERN = new RegExp(`^${CUSTOM_EMOJI_NAME_SOURCE}$`);
/** Build a fresh global RegExp from this source so consumers do not share lastIndex. */
export const CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE = `:(${CUSTOM_EMOJI_NAME_SOURCE}):`;

/** serverId value meaning "available across the whole instance" */
export const INSTANCE_WIDE_EMOJI_SCOPE = 0;

// ==================== Profiles ====================

/**
 * Shapes a profile picture can take wherever it is shown. Circle is the
 * default, and what a user with no choice saved gets.
 */
export const AVATAR_SHAPES = ["circle", "square", "squircle", "hexagon"] as const;
export type IAvatarShape = (typeof AVATAR_SHAPES)[number];

/** The name shown instead of the username; the username stays the unique handle. */
export const MAX_DISPLAY_NAME_LENGTH = 32;
export const MAX_PRONOUNS_LENGTH = 40;
export const MAX_BIO_LENGTH = 400;
/** Private note one user keeps about another, shown only to its author. */
export const MAX_PEER_NOTE_LENGTH = 256;
/** Private labels one user keeps on another, such as "spam" on someone they blocked. */
export const MAX_PEER_TAGS = 10;
export const MAX_PEER_TAG_LENGTH = 24;

/** Profile colours are six-digit hex, like #5865f2. */
export const PROFILE_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Default size limits for profile pictures, in KiB. Instance admins can change
 * them, within MIN/MAX_PROFILE_IMAGE_KB, and the instance's general file limit
 * always applies as well.
 */
export const DEFAULT_PROFILE_AVATAR_MAX_KB = 8 * 1024;
export const DEFAULT_PROFILE_BANNER_MAX_KB = 10 * 1024;
export const DEFAULT_PROFILE_BACKGROUND_MAX_KB = 10 * 1024;
export const MIN_PROFILE_IMAGE_KB = 16;
export const MAX_PROFILE_IMAGE_KB = 50 * 1024;

/**
 * Video accepted for profile pictures and banners, where the instance allows
 * it and its server can process video. The server re-encodes each one: cropped,
 * scaled down, silent and stripped of metadata.
 */
export const PROFILE_VIDEO_EXTENSIONS = ["webm"];
/** Default length a profile video is cut to when it is processed; instance admins choose up to the MAX. */
export const DEFAULT_PROFILE_VIDEO_MAX_SECONDS = 15;
/** Kept short because each video is re-encoded on the server, under a time limit. */
export const MAX_PROFILE_VIDEO_MAX_SECONDS = 30;

/** Default custom CSS allowance per profile, in bytes; instance admins choose within MIN/MAX. */
export const DEFAULT_PROFILE_CSS_MAX_BYTES = 16 * 1024;
export const MIN_PROFILE_CSS_MAX_BYTES = 1024;
export const MAX_PROFILE_CSS_MAX_BYTES = 64 * 1024;

// ==================== Streaming ====================

/**
 * Ceilings on call streams, in kbps, that instance admins can set within
 * MIN/MAX. They only ever lower what a client sends: each client clamps its
 * own quality choice to them. The video defaults sit at the top of what the
 * app's presets use, so an instance that never sets them streams as before.
 */
export const DEFAULT_SCREEN_SHARE_MAX_KBPS = 12_000;
export const DEFAULT_CAMERA_MAX_KBPS = 3_000;
export const MIN_VIDEO_MAX_KBPS = 250;
export const MAX_VIDEO_MAX_KBPS = 50_000;
/** Covers microphones and shared screen audio. 128 kbps is transparent stereo Opus. */
export const DEFAULT_AUDIO_MAX_KBPS = 128;
export const MIN_AUDIO_MAX_KBPS = 16;
/** Opus tops out here. */
export const MAX_AUDIO_MAX_KBPS = 510;

// ==================== Badges ====================

/**
 * serverId value for badges instance admins create, shown on profiles
 * everywhere. Any other value scopes a badge to that server.
 */
export const INSTANCE_BADGE_SCOPE = 0;

export const MAX_BADGE_NAME_LENGTH = 32;
export const MAX_BADGE_DESCRIPTION_LENGTH = 190;
/** why someone was given a badge, e.g. "Won the pumpkin carving contest" */
export const MAX_BADGE_REASON_LENGTH = 190;
/** badges one server, or the instance, can define */
export const MAX_BADGES_PER_SCOPE = 250;
export const MAX_BADGE_ICON_BYTES = 1024 * 1024;

/**
 * What people do that auto-assigned badges can count. Counts are stored under
 * these names (`UserActionCounts.action`), so add to the end; never rename one.
 */
export const BADGE_ACTIONS = [
  "message",
  "attachment",
  "gif",
  "reaction",
  "buzz",
  "urgent_message",
  "poll_create",
  "poll_vote",
  "message_pin",
  "voice_join",
  "screen_share",
  "webcam",
  "server_create",
  "server_join",
  "friend_add",
] as const;
export type BadgeAction = (typeof BADGE_ACTIONS)[number];

/** Parts of a profile a rule can ask about: filled in, or left empty. */
export const BADGE_PROFILE_FIELDS = [
  "display_name",
  "pronouns",
  "bio",
  "avatar",
  "banner",
  "background",
  "colors",
  "custom_css",
] as const;
export type BadgeProfileField = (typeof BADGE_PROFILE_FIELDS)[number];

/** A rule's criteria groups (either may match), and the conditions in each (all must hold). */
export const MAX_BADGE_RULE_GROUPS = 5;
export const MAX_BADGE_RULE_CONDITIONS = 10;
/** the most an "at least N times" condition may ask for */
export const MAX_BADGE_RULE_COUNT = 1_000_000;

// ==================== Polls ====================

/**
 * How a poll's results are drawn. The creator picks one; anyone looking at the
 * results can switch to the other.
 */
export const POLL_CHART_TYPES = ["bar", "pie"] as const;
export type PollChartType = (typeof POLL_CHART_TYPES)[number];

export const MAX_POLL_QUESTION_LENGTH = 300;
export const MAX_POLL_OPTION_LENGTH = 80;
export const MIN_POLL_OPTIONS = 2;
// one answer per colour of the results palette, which is validated for eight
export const MAX_POLL_OPTIONS = 8;
/** Voting stays open for between a minute and 30 days; a day unless the creator says otherwise. */
export const MIN_POLL_DURATION_SECONDS = 60;
export const MAX_POLL_DURATION_SECONDS = 30 * 24 * 60 * 60;
export const DEFAULT_POLL_DURATION_SECONDS = 24 * 60 * 60;

// ==================== Channel Stream Types ====================

/**
 * Types of media streams in a voice/video channel
 * - AUDIO: Audio stream
 * - WEBCAM: Webcam/video stream
 * - SCREEN: Screen share stream
 */
export const ChannelStreamType = {
  AUDIO: "audio",
  WEBCAM: "webcam",
  SCREEN: "screen",
} as const;

export type IChannelStreamType = (typeof ChannelStreamType)[keyof typeof ChannelStreamType];

export const CHANNEL_STREAM_TYPES = Object.values(ChannelStreamType);

/** orderings for the direct messages and friends beside a conversation */
export const FRIENDS_SORTS = ["recent", "name", "online"] as const;
export type IFriendsSort = (typeof FRIENDS_SORTS)[number];

// ==================== User Preferences ====================

/** how many servers one account can have an entrance sound set for */
export const MAX_ENTRANCE_SOUNDS = 200;

/** Longest personal colour stylesheet, in characters, well inside the JSON request limit. */
export const MAX_COLOR_CSS_LENGTH = 32 * 1024;

/**
 * Stands for the standard (unicode) emoji wherever emoji preferences are keyed
 * by pack slug. A slug is only ever lowercase letters, digits and dashes, so
 * the colon keeps this from colliding with a pack.
 */
export const STANDARD_EMOJI_PACK_ID = ":standard";
/** Most entries an emoji pack order or expansion preference may hold, far beyond any real instance. */
export const MAX_EMOJI_PACK_PREFERENCES = 500;

/**
 * Most emoji the usage tally behind quick reactions keeps. The least used fall
 * off as new ones arrive, so it stays small enough to save with every change.
 */
export const MAX_EMOJI_USAGE_ENTRIES = 50;
/** Longest key in the emoji usage tally: one emoji sequence, or `custom:<id>`. */
export const MAX_EMOJI_USAGE_KEY_LENGTH = 64;
/** How many quick reactions a message's hover toolbar shows, and so how many can be pinned there. */
export const MAX_PINNED_REACTIONS = 5;

/** One emoji in the usage tally: how often it was used, and when last (ms since the epoch). */
export interface IEmojiUsage {
  count: number;
  lastUsedAt: number;
}

/**
 * Ready-made colour themes laid over Fusion's palette (colorThemes.ts holds
 * their colours). Rainbow and Purple Haze stay hidden until the first six
 * have been picked in turn; PURE GOLD is hidden....
 */
export const COLOR_THEMES = [
  "oasis",
  "midnight",
  "daylight",
  "coral",
  "camel",
  "seaweed",
  "rainbow",
  "purple-haze",
  "pure-gold",
] as const;
export type IColorTheme = (typeof COLOR_THEMES)[number];

/** The English dictionaries the composer's spellchecker can use. */
export const SPELLCHECK_LANGUAGES = ["en-US", "en-GB", "en-AU", "en-CA"] as const;
export type ISpellcheckLanguage = (typeof SPELLCHECK_LANGUAGES)[number];

/** Which server messages reach a phone: mentions of you, everything the server's settings let through, or none. */
export const PUSH_SERVER_MESSAGE_CHOICES = ["mentions", "all", "none"] as const;
export type IPushServerMessages = (typeof PUSH_SERVER_MESSAGE_CHOICES)[number];

/** Minutes without input on every client before pushes go to the phone; 0 pushes even while active. */
export const PUSH_IDLE_MINUTE_CHOICES = [0, 1, 5, 10, 30] as const;
export type IPushIdleMinutes = (typeof PUSH_IDLE_MINUTE_CHOICES)[number];

/** What a notification shows: sender, place and text; sender and place only; or nothing identifying. */
export const PUSH_PREVIEW_CHOICES = ["full", "sender", "none"] as const;
export type IPushPreview = (typeof PUSH_PREVIEW_CHOICES)[number];

/**
 * User-configurable preferences for their account and UI
 */
export type IClientPreferences = {
  hideLeftSidebar: boolean;
  hideRightSidebar: boolean;
  disableAnimation: boolean;

  enableAnimation: boolean;
  /** Solid panels without transparency or backdrop blur. Absent follows the operating system. */
  reduceTransparency?: boolean;
  /**
   * No backdrop blur and no decorative animation, keeping the glass see-through,
   * for slower devices. Absent follows the system's reduced motion setting.
   */
  reduceEffects?: boolean;
  /**
   * How see-through Fusion's glass is, 0-100: 0 (or absent) is Fusion's own
   * frosted glass, 100 is clear glass with only its blur, edges and sheen left.
   * Reduce transparency still makes every panel solid.
   */
  glassTransparency?: number;
  /**
   * The user's own CSS for the interface's colours, applied only in their own
   * clients. Declarations that are not colours are dropped when it is applied.
   */
  colorCss?: string;
  /** A ready-made colour theme in place of Fusion's own colours, which absent keeps. Colour CSS applies over it. */
  colorTheme?: IColorTheme;
  /** Whether the hidden colour themes have been found, so they stay on offer. */
  colorThemesUnlocked?: boolean;

  // emoji packs the user has switched off, by pack slug. absent means all on,
  // so a newly added pack is available without anyone opting in
  disabledEmojiPacks?: string[];
  // the emoji picker's sections in the user's order: pack slugs, with
  // STANDARD_EMOJI_PACK_ID for the standard set. absent keeps standard first
  // and then the instance's order; a pack added since goes after the rest
  emojiPackOrder?: string[];
  // picker sections the user has opened (true) or closed (false), by the same
  // ids. one missing here keeps its default: standard open, packs closed
  emojiPackExpanded?: Record<string, boolean>;
  // turn emoticons typed in the composer, like :) and :P, into emoji. on when absent
  convertEmoticons?: boolean;
  // how often each emoji was reacted with or sent, for the quick reactions on a
  // message's hover toolbar. keyed by the emoji itself, or `custom:<id>`
  emojiUsage?: Record<string, IEmojiUsage>;
  // quick reactions the user chose, in order, keyed as emojiUsage is. they lead
  // the hover toolbar, and the most used only fill the slots left after them
  pinnedReactions?: string[];
  // underline misspelt words in the composer and offer corrections. on when absent
  spellcheck?: boolean;
  // the dictionary spellchecking uses; absent follows the browser's language
  spellcheckLanguage?: ISpellcheckLanguage;

  /** Skip 18+ channel warnings after explicitly accepting one. Off when absent. */
  alwaysShowNsfwChannels?: boolean;

  // notifications. all default to on when absent, so an existing account gets
  // the feature without having to go and enable it
  enableToastNotifications?: boolean; // in-app popups for messages and calls
  enableDesktopNotifications?: boolean; // os-level notifications while the window is in the background
  enableUnreadBadge?: boolean; // unread pills in the sidebars and the count in the title
  enableCallRinging?: boolean; // ring on an incoming call in a direct message
  /** Private system reminders for events you created or accepted an invitation to; on when absent. */
  calendarRemindersEnabled?: boolean;
  /** Minutes before an event starts, from 1 to 10080; 15 when absent. */
  calendarReminderMinutes?: number;
  flashOnNotification?: boolean; // desktop app: flash the taskbar button and tray icon for notifications while in the background
  notificationVolume?: number; // 0-100, how loud message, call and voice sounds play; 100 when absent
  soundboardVolume?: number; // 0-100, how loud other people's soundboard sounds (and your own, heard locally) play; 100 when absent
  // a soundboard sound played into the call for everyone when you join a voice
  // channel, as sound id by server id; a server missing here plays none
  entranceSounds?: Record<string, number>;

  // push notifications to the account's phones. resolvePushPreferences fills
  // in the defaults, so the backend and every client agree on an absent key
  pushEnabled?: boolean; // master switch; on when absent
  pushDirectMessages?: boolean; // direct messages and group chats; on when absent
  pushServerMessages?: IPushServerMessages; // "mentions" when absent
  pushCalls?: boolean; // incoming calls; on when absent
  pushEvents?: boolean; // event invitations, and reminders for events accepted; on when absent
  pushRingAllDevices?: boolean; // ring phones even while active on desktop; off when absent
  pushAfterIdleMinutes?: IPushIdleMinutes; // how long every client must be idle first; 5 when absent, 0 always pushes
  pushDuringDnd?: boolean; // push while Do Not Disturb is set; off when absent
  pushPreview?: IPushPreview; // what a notification shows; "full" when absent

  // play GIFs in messages as they arrive. on when absent; off shows a still
  // frame that plays while hovered
  autoplayGifs?: boolean;
  /** Legacy preference, read when beamEnabled has not been saved yet. */
  flickEnabled?: boolean;
  /** Show Beam's automatic weather cameos in the member sidebar. */
  beamEnabled?: boolean;
  /** Selected Open-Meteo city; absent means the original Perth default. */
  beamLocation?: import("./beam.js").BeamLocation;
  beamTemperatureUnit?: "celsius" | "fahrenheit";

  // Profile CSS for this viewer, including their own profile outside the editor.
  // On when absent; off keeps colours and pictures but disables custom CSS.
  showProfileStyles?: boolean;
  // Additional viewer-only CSS exclusions. Any disable takes precedence:
  // user exclusions apply everywhere; server exclusions apply in that server.
  disabledProfileStylesForUsers?: number[];
  disabledProfileStylesForServers?: number[];
  // animations and transitions in other people's profile CSS. on when absent,
  // unless the system asks for reduced motion
  playProfileAnimations?: boolean;
  // GIF/WebM pictures in other people's profiles. On when absent, and only
  // while viewing their profile or while they are speaking.
  animateOtherProfiles?: boolean;
  // with animateOtherProfiles on, play their pictures everywhere, all the
  // time, not just while viewing or speaking. Off when absent.
  alwaysAnimateOtherProfiles?: boolean;

  // how the direct messages and friends in the sidebar are ordered; "recent" when absent
  friendsSort?: IFriendsSort;
  // how sounds are ordered within each soundboard category; "name" when absent
  soundboardSort?: "name" | "newest";
  /**
   * Favourite server IDs in display order: the Home page's favourites, which are also the servers
   * pinned to the top bar, right of the command bar. Retains the legacy key for saved preferences.
   */
  pinnedServerIds?: number[];

  // media settings
  // show your own camera flipped, as a mirror would. on when absent. Only your
  // own view of it: everyone else sees it the right way round
  mirrorCamera?: boolean;
  livekitAudioConfig?: Record<string, any>;
  livekitVideoConfig?: Record<string, any>;
  livekitScreenshareConfig?: Record<string, any>;

  // the desktop app's hotkeys: the call's controls, run from anywhere on the computer.
  // none until bound; a control with no binding is simply absent (see hotkeys.ts)
  hotkeys?: IHotkeyBindings;
};
