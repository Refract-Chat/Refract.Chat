import {
  DEFAULT_ATTACHMENT_EXTENSIONS,
  DEFAULT_AUDIO_MAX_KBPS,
  DEFAULT_BUZZ_COOLDOWN_SECONDS,
  DEFAULT_CAMERA_MAX_KBPS,
  DEFAULT_IMAGE_EXTENSIONS,
  DEFAULT_INSTANCE_RATE_LIMITS,
  DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  DEFAULT_MAX_FILE_SIZE_MB,
  DEFAULT_PROFILE_AVATAR_MAX_KB,
  DEFAULT_PROFILE_BACKGROUND_MAX_KB,
  DEFAULT_PROFILE_BANNER_MAX_KB,
  DEFAULT_PROFILE_CSS_MAX_BYTES,
  DEFAULT_PROFILE_VIDEO_MAX_SECONDS,
  DEFAULT_SCREEN_SHARE_MAX_KBPS,
  MAX_AUDIO_MAX_KBPS,
  MAX_BUZZ_COOLDOWN_SECONDS,
  MAX_EMOJI_ARCHIVE_BYTES,
  MAX_EMOJI_ARCHIVE_ENTRIES,
  MAX_EMOJI_FILES_PER_IMPORT,
  MAX_EMOJI_IMAGE_BYTES,
  MAX_INSTANCE_RATE_LIMIT_PER_MINUTE,
  MAX_PROFILE_CSS_MAX_BYTES,
  MAX_PROFILE_IMAGE_KB,
  MAX_PROFILE_VIDEO_MAX_SECONDS,
  MAX_SOUNDBOARD_SOUND_BYTES,
  MAX_SOUNDBOARD_SOUND_DURATION_MS,
  MAX_SOUNDBOARD_SOUNDS_PER_SERVER,
  MAX_VIDEO_MAX_KBPS,
  MIN_AUDIO_MAX_KBPS,
  MIN_BUZZ_COOLDOWN_SECONDS,
  MIN_FILE_SIZE_MB,
  MIN_PROFILE_CSS_MAX_BYTES,
  MIN_PROFILE_IMAGE_KB,
  MIN_VIDEO_MAX_KBPS,
  SOUNDBOARD_AUDIO_EXTENSIONS,
  UPLOAD_EXTENSION_PATTERN,
  IUserInstanceRole,
} from "./types/index.js";
import { normalizeInstanceDomain } from "./guid.js";

/**
 * The instance's configuration catalogue: every setting an instance admin can change, with its type,
 * default and limits. The database holds only values that differ from these defaults; the backend
 * validates every save against this list and the admin screens are built from it.
 *
 * Settings the server only reads at startup, or that only its operator would change (storage, ports,
 * the hard upload ceiling), are environment variables instead and are not listed here.
 *
 * Keys are stored, so renaming one loses its saved value: add keys, don't rename them.
 */

export type ConfigValueType =
  | "boolean"
  | "integer"
  /** a whole or decimal number, 0 or more */
  | "number"
  | "string"
  /** letters, numbers, hyphens and underscores, for a key that travels inside a URL */
  | "token"
  | "enum"
  | "url"
  /** a server's address alone, such as https://gif.example.com */
  | "origin"
  /** file extensions, normalized to lowercase without dots */
  | "extensions"
  /** instance domains, normalized as federation compares them */
  | "domains";

export interface IConfigKey {
  /** a dotted path; a `*` segment stands for a name the admin chooses, such as an OAuth provider's */
  key: string;
  label: string;
  group: ConfigGroup;
  type: ConfigValueType;
  default: unknown;
  description: string;
  min?: number;
  max?: number;
  /** what an `enum` accepts, or what an `extensions` list may contain */
  options?: readonly string[];
  /** stored encrypted, never sent back to a client */
  secret?: boolean;
  /** can't be left empty; for a provider, every one of these must be set before it is saved */
  required?: boolean;
  /** a size in MB or bytes that may not be above the operator's upload ceiling (MEDIA_MAX_FILE_SIZE_MB) */
  uploadCeiling?: "mb" | "bytes";
  /** who may change it; admins may always change what mods can */
  editRole: Extract<IUserInstanceRole, "ADMIN" | "MOD">;
}

/**
 * The admin screens, in order: each page shows its groups as sections. Pages and sections come from here,
 * so a key added to CONFIG_KEYS appears on its group's page without any screen of its own.
 */
export const CONFIG_PAGES = [
  {
    id: "signin",
    title: "Sign-in",
    description: "Registration, email sign-in, approval and OAuth providers.",
    groups: [
      { id: "auth", title: "Registration and sign-in" },
      { id: "authProviders", title: "Sign-in providers" },
    ],
  },
  {
    id: "media",
    title: "Media",
    description: "Uploads, emoji, the soundboard and GIF search.",
    groups: [
      { id: "uploads", title: "Uploads" },
      { id: "soundboard", title: "Soundboard" },
      { id: "gifs", title: "GIF search" },
    ],
  },
  {
    id: "profiles",
    title: "Profiles",
    description: "Profile images, animation and custom styles.",
    groups: [{ id: "profiles", title: "Profiles" }],
  },
  {
    id: "streaming",
    title: "Voice & video",
    description: "Quality limits for calls and screen sharing.",
    groups: [{ id: "streaming", title: "Voice and video" }],
  },
  {
    id: "servers",
    title: "Servers",
    description: "Server creation, the default server, buzz, bots and reactions.",
    groups: [
      { id: "servers", title: "Servers and messages" },
      { id: "rateLimits", title: "Request limits" },
    ],
  },
  {
    id: "federation",
    title: "Federation",
    description: "Which other instances this one talks to. Whether it federates at all is the server operator's.",
    groups: [{ id: "federation", title: "Federation" }],
  },
] as const;

export type ConfigGroup = (typeof CONFIG_PAGES)[number]["groups"][number]["id"];

/** An OAuth or OpenID Connect provider's name, as it appears in its keys and on linked accounts. */
export const AUTH_PROVIDER_ID_PATTERN = /^[a-z0-9_-]{1,32}$/;
export const AUTH_PROVIDER_PREFIX = "auth.providers.";

const admin = "ADMIN" as const;

const provider = (field: string, entry: Omit<IConfigKey, "key" | "group" | "editRole">): IConfigKey => ({
  key: `${AUTH_PROVIDER_PREFIX}*.${field}`,
  group: "authProviders",
  editRole: admin,
  ...entry,
});

/** A request allowance per client. The minimum keeps normal use working and the limit from being switched off. */
const requestLimit = (
  key: string,
  group: ConfigGroup,
  label: string,
  defaultLimit: number,
  min: number,
  description: string,
): IConfigKey => ({
  key,
  label,
  group,
  type: "integer",
  min,
  max: MAX_INSTANCE_RATE_LIMIT_PER_MINUTE,
  default: defaultLimit,
  editRole: admin,
  description,
});

export const CONFIG_KEYS: readonly IConfigKey[] = [
  // sign-in and registration
  {
    key: "auth.registrationPolicy",
    label: "Registration",
    group: "auth",
    type: "enum",
    options: ["open", "invite-only", "closed"],
    default: "open",
    editRole: admin,
    description: "Who can create an account. Invite-only and closed turn sign-up off, by email and by provider.",
  },
  {
    key: "auth.adminApprovalRequired",
    label: "New accounts need approval",
    group: "auth",
    type: "boolean",
    default: false,
    editRole: admin,
    description: "An admin approves each new account before it can be used.",
  },
  {
    key: "auth.email.enabled",
    label: "Email and password sign-in",
    group: "auth",
    type: "boolean",
    default: true,
    editRole: admin,
    description: "Email and password sign-in. It can be turned off only while a sign-in provider is on.",
  },
  {
    key: "auth.email.verificationRequired",
    label: "Verify email addresses",
    group: "auth",
    type: "boolean",
    default: false,
    editRole: admin,
    description:
      "New accounts confirm their email address before signing in, and sign-up stops revealing which addresses have accounts. Needs working email delivery.",
  },
  {
    key: "auth.email.resendCooldownSeconds",
    label: "Verification email cooldown (seconds)",
    group: "auth",
    type: "integer",
    min: 30,
    max: 86_400,
    default: 120,
    editRole: admin,
    description: "Shortest gap between verification emails to one account.",
  },
  {
    key: "auth.sessionIdleDays",
    label: "Idle sign-in expiry (days)",
    group: "auth",
    type: "integer",
    min: 1,
    max: 3650,
    default: 7,
    editRole: admin,
    description: 'A sign-in made without "remember me" ends after this long unused. Applies from its next use.',
  },
  provider("enabled", {
    label: "Enabled",
    type: "boolean",
    default: true,
    description: "Offer this provider on the sign-in page.",
  }),
  provider("type", {
    label: "Type",
    type: "enum",
    options: ["oidc", "oauth2"],
    default: "oidc",
    description: "OpenID Connect or plain OAuth 2.",
  }),
  provider("position", {
    label: "Position",
    type: "integer",
    min: 0,
    max: 1000,
    default: 0,
    description: "Order on the sign-in page, lowest first.",
  }),
  provider("clientId", {
    label: "Client ID",
    type: "string",
    required: true,
    default: "",
    description: "The client ID.",
  }),
  provider("clientSecret", {
    label: "Client secret",
    type: "string",
    required: true,
    secret: true,
    default: "",
    description: "The client secret.",
  }),
  provider("authUrl", {
    label: "Authorization URL",
    type: "url",
    required: true,
    default: "",
    description: "Authorization endpoint.",
  }),
  provider("tokenUrl", {
    label: "Token URL",
    type: "url",
    required: true,
    default: "",
    description: "Token endpoint.",
  }),
  provider("userInfoUrl", {
    label: "User info URL",
    type: "url",
    required: true,
    default: "",
    description: "User info endpoint.",
  }),
  provider("idField", {
    label: "Account ID field",
    type: "string",
    required: true,
    default: "sub",
    description: "The profile field that identifies the account, such as sub (OIDC) or id.",
  }),
  provider("scope", {
    label: "Scope",
    type: "string",
    required: true,
    default: "openid profile email",
    description: "The scopes requested.",
  }),

  // servers and messaging
  {
    key: "servers.usersCanCreate",
    label: "Everyone can create servers",
    group: "servers",
    type: "boolean",
    default: true,
    editRole: admin,
    description: "Everyone can create servers. Moderators and admins always can.",
  },
  {
    key: "servers.joinDefault",
    label: "Join the default server",
    group: "servers",
    type: "boolean",
    default: false,
    editRole: admin,
    description: "New accounts join the default server.",
  },
  {
    key: "servers.defaultServerId",
    label: "Default server ID",
    group: "servers",
    type: "integer",
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    default: 0,
    editRole: admin,
    description: "The server new accounts join; 0 for none.",
  },
  {
    key: "servers.buzzEnabled",
    label: "Buzz",
    group: "servers",
    type: "boolean",
    default: true,
    editRole: admin,
    description: "/buzz, which shakes the other person's window in a direct message.",
  },
  {
    key: "servers.buzzCooldownSeconds",
    label: "Buzz cooldown (seconds)",
    group: "servers",
    type: "integer",
    min: MIN_BUZZ_COOLDOWN_SECONDS,
    max: MAX_BUZZ_COOLDOWN_SECONDS,
    default: DEFAULT_BUZZ_COOLDOWN_SECONDS,
    editRole: admin,
    description: "Seconds between one person's buzzes in a conversation.",
  },
  {
    key: "servers.botsPerServer",
    label: "Bots per server",
    group: "servers",
    type: "integer",
    min: 1,
    max: 1000,
    default: 50,
    editRole: admin,
    description: "Bots a server may have, including disabled ones.",
  },
  {
    key: "servers.botsPerCreator",
    label: "Bots per creator",
    group: "servers",
    type: "integer",
    min: 1,
    max: 1000,
    default: 10,
    editRole: admin,
    description: "Bots one person may create in a server.",
  },
  {
    key: "servers.botTokenDays",
    label: "Bot token lifetime (days)",
    group: "servers",
    type: "integer",
    min: 1,
    max: 3650,
    default: 90,
    editRole: admin,
    description: "How long a bot's token lasts. Applies to tokens created or rotated from now on.",
  },
  {
    key: "servers.maxDistinctReactions",
    label: "Different reactions per message",
    group: "servers",
    type: "integer",
    min: 1,
    max: 1000,
    default: 20,
    editRole: admin,
    description: "Different reactions one message may have.",
  },

  // uploads
  {
    key: "uploads.maxFileSizeMb",
    label: "Maximum file size (MB)",
    group: "uploads",
    type: "integer",
    min: MIN_FILE_SIZE_MB,
    max: Number.MAX_SAFE_INTEGER,
    uploadCeiling: "mb",
    default: DEFAULT_MAX_FILE_SIZE_MB,
    editRole: admin,
    description: "Largest file anyone may upload, in MB.",
  },
  {
    key: "uploads.maxAttachmentsPerMessage",
    label: "Files per message",
    group: "uploads",
    type: "integer",
    min: 1,
    max: 100,
    default: DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
    editRole: admin,
    description: "Files one message may carry.",
  },
  {
    key: "uploads.attachmentExtensions",
    label: "Attachment types",
    group: "uploads",
    type: "extensions",
    default: DEFAULT_ATTACHMENT_EXTENSIONS,
    editRole: admin,
    description: "File types accepted as attachments.",
  },
  {
    key: "uploads.imageExtensions",
    label: "Image types",
    group: "uploads",
    type: "extensions",
    default: DEFAULT_IMAGE_EXTENSIONS,
    editRole: admin,
    description: "Image types accepted for avatars, icons and banners.",
  },
  {
    key: "uploads.emojiMaxImageBytes",
    label: "Emoji image size (bytes)",
    group: "uploads",
    type: "integer",
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
    uploadCeiling: "bytes",
    default: MAX_EMOJI_IMAGE_BYTES,
    editRole: admin,
    description: "Largest custom emoji image, in bytes.",
  },
  {
    key: "uploads.emojiMaxArchiveBytes",
    label: "Emoji pack size (bytes)",
    group: "uploads",
    type: "integer",
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
    uploadCeiling: "bytes",
    default: MAX_EMOJI_ARCHIVE_BYTES,
    editRole: admin,
    description: "Largest emoji pack archive, in bytes, also bounding its unpacked size.",
  },
  {
    key: "uploads.emojiMaxFilesPerImport",
    label: "Emoji per import",
    group: "uploads",
    type: "integer",
    min: 1,
    max: 10_000,
    default: MAX_EMOJI_FILES_PER_IMPORT,
    editRole: admin,
    description: "Emoji one import may add.",
  },
  {
    key: "uploads.emojiMaxArchiveEntries",
    label: "Emoji pack entries",
    group: "uploads",
    type: "integer",
    min: 1,
    max: 100_000,
    default: MAX_EMOJI_ARCHIVE_ENTRIES,
    editRole: admin,
    description: "Entries an emoji pack archive may hold.",
  },

  // soundboard
  {
    key: "soundboard.maxDurationSeconds",
    label: "Longest sound (seconds)",
    group: "soundboard",
    type: "integer",
    min: 1,
    // the 32-bit ServerSounds.durationMs column
    max: Math.floor((2 ** 31 - 1) / 1000),
    default: MAX_SOUNDBOARD_SOUND_DURATION_MS / 1000,
    editRole: admin,
    description: "Longest sound, in seconds.",
  },
  {
    key: "soundboard.maxFileSizeMb",
    label: "Sound file size (MB)",
    group: "soundboard",
    type: "integer",
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
    uploadCeiling: "mb",
    default: MAX_SOUNDBOARD_SOUND_BYTES / 1024 / 1024,
    editRole: admin,
    description: "Largest sound file, in MB.",
  },
  {
    key: "soundboard.maxSoundsPerServer",
    label: "Sounds per server",
    group: "soundboard",
    type: "integer",
    min: 1,
    max: 10_000,
    default: MAX_SOUNDBOARD_SOUNDS_PER_SERVER,
    editRole: admin,
    description: "Sounds one server may have.",
  },
  {
    key: "soundboard.audioExtensions",
    label: "Audio types",
    group: "soundboard",
    type: "extensions",
    options: SOUNDBOARD_AUDIO_EXTENSIONS,
    default: SOUNDBOARD_AUDIO_EXTENSIONS,
    editRole: admin,
    description: "Audio formats accepted.",
  },

  // GIF search
  {
    key: "gifs.enabled",
    label: "GIF search",
    group: "gifs",
    type: "boolean",
    default: true,
    editRole: admin,
    description: "GIF search in the composer, once a provider is set up.",
  },
  {
    key: "gifs.contentFilter",
    label: "KLIPY content filter",
    group: "gifs",
    type: "enum",
    options: ["high", "medium", "low", "off"],
    default: "medium",
    editRole: admin,
    description: "How strictly KLIPY results are filtered.",
  },
  {
    key: "gifs.klipyApiKey",
    label: "KLIPY API key",
    group: "gifs",
    type: "token",
    secret: true,
    default: "",
    editRole: admin,
    description: "A KLIPY API key, free from https://partner.klipy.com.",
  },
  {
    key: "gifs.gifgooderUrl",
    label: "gifgooder address",
    group: "gifs",
    type: "origin",
    default: "",
    editRole: admin,
    description: "A gifgooder server's address, with no path. Needs its token too.",
  },
  {
    key: "gifs.gifgooderToken",
    label: "gifgooder token",
    group: "gifs",
    type: "string",
    secret: true,
    default: "",
    editRole: admin,
    description: "The token gifgooder's admin issued for this instance.",
  },

  // profiles
  {
    key: "profiles.avatarMaxKb",
    label: "Profile picture size (KB)",
    group: "profiles",
    type: "integer",
    min: MIN_PROFILE_IMAGE_KB,
    max: MAX_PROFILE_IMAGE_KB,
    default: DEFAULT_PROFILE_AVATAR_MAX_KB,
    editRole: admin,
    description: "Largest profile picture, in KB.",
  },
  {
    key: "profiles.bannerMaxKb",
    label: "Banner size (KB)",
    group: "profiles",
    type: "integer",
    min: MIN_PROFILE_IMAGE_KB,
    max: MAX_PROFILE_IMAGE_KB,
    default: DEFAULT_PROFILE_BANNER_MAX_KB,
    editRole: admin,
    description: "Largest profile banner, in KB.",
  },
  {
    key: "profiles.backgroundMaxKb",
    label: "Background size (KB)",
    group: "profiles",
    type: "integer",
    min: MIN_PROFILE_IMAGE_KB,
    max: MAX_PROFILE_IMAGE_KB,
    default: DEFAULT_PROFILE_BACKGROUND_MAX_KB,
    editRole: admin,
    description: "Largest profile background, in KB.",
  },
  {
    key: "profiles.animatedImages",
    label: "Animated pictures",
    group: "profiles",
    type: "boolean",
    default: true,
    editRole: admin,
    description: "Animated profile pictures and banners.",
  },
  {
    key: "profiles.videoImages",
    label: "Video pictures",
    group: "profiles",
    type: "boolean",
    default: false,
    editRole: admin,
    description: "Video (WebM) profile pictures and banners. Needs ffmpeg on the server.",
  },
  {
    key: "profiles.videoMaxSeconds",
    label: "Video picture length (seconds)",
    group: "profiles",
    type: "integer",
    min: 1,
    max: MAX_PROFILE_VIDEO_MAX_SECONDS,
    default: DEFAULT_PROFILE_VIDEO_MAX_SECONDS,
    editRole: admin,
    description: "Longer videos are cut to this when uploaded.",
  },
  {
    key: "profiles.customCssEnabled",
    label: "Custom profile CSS",
    group: "profiles",
    type: "boolean",
    default: true,
    editRole: admin,
    description: "Custom profile CSS.",
  },
  {
    key: "profiles.customCssMaxBytes",
    label: "Custom CSS size (bytes)",
    group: "profiles",
    type: "integer",
    min: MIN_PROFILE_CSS_MAX_BYTES,
    max: MAX_PROFILE_CSS_MAX_BYTES,
    default: DEFAULT_PROFILE_CSS_MAX_BYTES,
    editRole: admin,
    description: "Largest custom profile CSS, in bytes.",
  },

  // voice and video
  {
    key: "streaming.screenShareMaxKbps",
    label: "Screen shares (kbps)",
    group: "streaming",
    type: "integer",
    min: MIN_VIDEO_MAX_KBPS,
    max: MAX_VIDEO_MAX_KBPS,
    default: DEFAULT_SCREEN_SHARE_MAX_KBPS,
    editRole: admin,
    description: "Screen share bitrate ceiling, in kbps.",
  },
  {
    key: "streaming.cameraMaxKbps",
    label: "Cameras (kbps)",
    group: "streaming",
    type: "integer",
    min: MIN_VIDEO_MAX_KBPS,
    max: MAX_VIDEO_MAX_KBPS,
    default: DEFAULT_CAMERA_MAX_KBPS,
    editRole: admin,
    description: "Camera bitrate ceiling, in kbps.",
  },
  {
    key: "streaming.audioMaxKbps",
    label: "Audio (kbps)",
    group: "streaming",
    type: "integer",
    min: MIN_AUDIO_MAX_KBPS,
    max: MAX_AUDIO_MAX_KBPS,
    default: DEFAULT_AUDIO_MAX_KBPS,
    editRole: admin,
    description: "Audio bitrate ceiling, in kbps.",
  },

  // request limits; for these three, 0 is unlimited
  {
    key: "rateLimits.messagesPerMinute",
    label: "Messages per minute",
    group: "rateLimits",
    type: "integer",
    min: 0,
    max: MAX_INSTANCE_RATE_LIMIT_PER_MINUTE,
    default: DEFAULT_INSTANCE_RATE_LIMITS.messagesPerMinute,
    editRole: admin,
    description: "New messages, forwards and polls per account per minute.",
  },
  {
    key: "rateLimits.messageActionsPerMinute",
    label: "Message actions per minute",
    group: "rateLimits",
    type: "integer",
    min: 0,
    max: MAX_INSTANCE_RATE_LIMIT_PER_MINUTE,
    default: DEFAULT_INSTANCE_RATE_LIMITS.messageActionsPerMinute,
    editRole: admin,
    description: "Reactions, edits, deletes, pins, votes and attachment uploads per account per minute.",
  },
  {
    key: "rateLimits.mediaRequestsPerMinute",
    label: "Media requests per minute",
    group: "rateLimits",
    type: "integer",
    min: 0,
    max: MAX_INSTANCE_RATE_LIMIT_PER_MINUTE,
    default: DEFAULT_INSTANCE_RATE_LIMITS.mediaRequestsPerMinute,
    editRole: admin,
    description: "Media views and downloads per minute.",
  },
  requestLimit(
    "rateLimits.readsPerMinute",
    "rateLimits",
    "Reads per minute",
    100,
    60,
    "Read requests per address per minute.",
  ),
  requestLimit(
    "rateLimits.writesPerMinute",
    "rateLimits",
    "Writes per minute",
    30,
    10,
    "Write requests per address per minute.",
  ),
  requestLimit(
    "rateLimits.uploadsPerMinute",
    "rateLimits",
    "Uploads per minute",
    10,
    5,
    "Uploads per address per minute.",
  ),
  requestLimit(
    "rateLimits.adminRequestsPerMinute",
    "rateLimits",
    "Admin requests per minute",
    50,
    20,
    "Admin requests per address per minute.",
  ),
  requestLimit(
    "rateLimits.signInsPer15Minutes",
    "rateLimits",
    "Sign-in attempts per 15 minutes",
    10,
    5,
    "Sign-in and sign-up attempts per address per 15 minutes.",
  ),
  requestLimit(
    "rateLimits.sessionRefreshesPer15Minutes",
    "rateLimits",
    "Session renewals per 15 minutes",
    60,
    20,
    "Session renewals per address per 15 minutes; count every tab behind a shared address.",
  ),
  requestLimit(
    "rateLimits.signInStatusChecksPerMinute",
    "rateLimits",
    "Sign-in status checks per minute",
    30,
    15,
    "A person waiting on verification or approval polls about 12 times a minute per tab.",
  ),
  requestLimit(
    "rateLimits.emailVerificationsPer15Minutes",
    "rateLimits",
    "Email verification requests per 15 minutes",
    20,
    5,
    "Verification resends and link opens per address per 15 minutes.",
  ),
  requestLimit(
    "rateLimits.passwordResetsPerHour",
    "rateLimits",
    "Password resets per hour",
    3,
    2,
    "Password reset requests and resets per address per hour.",
  ),

  // federation
  {
    key: "federation.enabled",
    label: "Federation",
    group: "federation",
    type: "boolean",
    default: false,
    editRole: admin,
    description: "Talk to other Refract instances. Applied at once; needs this instance's domain to be set.",
  },
  {
    key: "federation.allowedInstances",
    label: "Allowed instances",
    group: "federation",
    type: "domains",
    default: [],
    editRole: admin,
    description: "When not empty, only these instances may federate with this one.",
  },
  {
    key: "federation.blockedInstances",
    label: "Blocked instances",
    group: "federation",
    type: "domains",
    default: [],
    editRole: admin,
    description: "Never federate with these, whatever the allow list says.",
  },
  {
    key: "federation.approvalRequired",
    label: "New instances need approval",
    group: "federation",
    type: "boolean",
    default: true,
    editRole: admin,
    description:
      "Each new instance waits for an admin to approve it, unless it is on the allow list. Off: new instances are trusted at once. A changed key always waits for an admin.",
  },
  {
    key: "federation.unavailableAfterMinutes",
    label: "Mark unreachable after (minutes)",
    group: "federation",
    type: "integer",
    min: 1,
    max: 1440,
    default: 15,
    editRole: admin,
    description:
      "An instance nothing has got through to for this long is marked unreachable: what is sent to it waits until it is back.",
  },
  {
    key: "federation.unavailableProbeMinutes",
    label: "Check unreachable instances every (minutes)",
    group: "federation",
    type: "integer",
    min: 5,
    max: 60,
    default: 10,
    editRole: admin,
    description: "How often an unreachable instance is checked, and what waits for it sent once it answers.",
  },
  {
    key: "federation.holdHours",
    label: "Hold messages for unreachable instances (hours)",
    group: "federation",
    type: "integer",
    min: 1,
    max: 168,
    default: 4,
    editRole: admin,
    description:
      "A message written for a channel on an instance that can't be reached is held here and sent when it answers. After this long it is given up on, and its writer is told.",
  },
  {
    key: "federation.mediaPruneDays",
    label: "Drop unopened media after (days)",
    group: "federation",
    type: "integer",
    min: 0,
    max: 100_000,
    default: 0,
    editRole: admin,
    description: "Drop copies of other instances' media nobody here opened in this many days; 0 never.",
  },
  {
    key: "federation.mediaPruneMaxGb",
    label: "Media copies limit (GB)",
    group: "federation",
    type: "number",
    min: 0,
    max: 1_000_000,
    default: 0,
    editRole: admin,
    description: "Drop the least recently opened copies while together over this many GB; 0 no limit.",
  },
  requestLimit(
    "federation.requestsPerMinute",
    "federation",
    "Requests per minute",
    600,
    100,
    "Requests from each other instance per minute.",
  ),
  requestLimit(
    "federation.mediaRequestsPerMinute",
    "federation",
    "Media requests per minute",
    1200,
    100,
    "Media fetches from each other instance per minute.",
  ),
  requestLimit(
    "federation.activityRequestsPerMinute",
    "federation",
    "Activity requests per minute",
    3000,
    100,
    "Deliveries of activity messages (what pages open together in a call send each other) from each other instance per minute.",
  ),
];

const byKey = new Map(CONFIG_KEYS.map((entry) => [entry.key, entry]));

/** The catalogue entry for a stored key, matching a provider's keys by their `*` pattern. */
export function findConfigKey(key: string): IConfigKey | undefined {
  const exact = byKey.get(key);
  if (exact) return exact;
  const providerId = configProviderId(key);
  return providerId
    ? byKey.get(key.replace(`${AUTH_PROVIDER_PREFIX}${providerId}.`, `${AUTH_PROVIDER_PREFIX}*.`))
    : undefined;
}

/** The provider a key belongs to, as in `auth.providers.<id>.clientId`, or null. */
export function configProviderId(key: string): string | null {
  if (!key.startsWith(AUTH_PROVIDER_PREFIX)) return null;
  const id = key.slice(AUTH_PROVIDER_PREFIX.length).split(".")[0];
  return AUTH_PROVIDER_ID_PATTERN.test(id) ? id : null;
}

export class ConfigValueError extends Error {}

/**
 * Check a value against its catalogue entry and return it as it is stored: extensions and domains
 * normalized, urls trimmed. Throws a ConfigValueError naming the key. The operator's upload ceiling
 * is checked by the server, which knows it.
 */
export function normalizeConfigValue(entry: IConfigKey, key: string, value: unknown): unknown {
  const fail = (message: string): never => {
    throw new ConfigValueError(`${key} ${message}`);
  };
  const range = () =>
    entry.min === undefined
      ? ""
      : entry.max === undefined || entry.max >= Number.MAX_SAFE_INTEGER
        ? ` of at least ${entry.min}`
        : ` from ${entry.min} to ${entry.max}`;
  switch (entry.type) {
    case "boolean":
      if (typeof value !== "boolean") fail("must be true or false");
      return value;
    case "integer":
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        (entry.min !== undefined && value < entry.min) ||
        (entry.max !== undefined && value > entry.max)
      )
        fail(`must be a whole number${range()}`);
      return value;
    case "number":
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (entry.min !== undefined && value < entry.min) ||
        (entry.max !== undefined && value > entry.max)
      )
        fail(`must be a number${range()}`);
      return value;
    case "enum":
      if (typeof value !== "string" || !entry.options?.includes(value))
        fail(`must be one of: ${entry.options?.join(", ")}`);
      return value;
    case "string":
      if (typeof value !== "string") fail("must be text");
      if ((value as string).length > 4096) fail("is too long");
      if (entry.required && !(value as string).trim()) fail("can't be empty");
      return (value as string).trim();
    case "token": {
      if (typeof value !== "string") fail("must be text");
      const text = (value as string).trim();
      // empty is "not set", as for an address
      if (!text) {
        if (entry.required) fail("can't be empty");
        return "";
      }
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(text)) fail("must be letters, numbers, hyphens or underscores");
      return text;
    }
    case "url":
    case "origin": {
      if (typeof value !== "string") fail("must be an address");
      const text = (value as string).trim();
      if (!text) {
        if (entry.required) fail("can't be empty");
        return "";
      }
      let url: URL | null = null;
      try {
        url = new URL(text);
      } catch {
        url = null;
      }
      if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
        fail("must be an http(s) address");
      if (entry.type === "origin") {
        if (url!.pathname !== "/" || url!.search || url!.hash) fail("must be a server's address alone, with no path");
        return url!.origin;
      }
      return text;
    }
    case "extensions": {
      if (!Array.isArray(value)) fail("must be a list of file extensions");
      const extensions: string[] = [];
      for (const item of value as unknown[]) {
        // ".PNG" and "png" are the same extension
        const extension = typeof item === "string" ? item.trim().replace(/^\.+/, "").toLowerCase() : "";
        if (!UPLOAD_EXTENSION_PATTERN.test(extension))
          fail(`contains an invalid extension: ${String(item)}. Use letters and numbers only`);
        if (entry.options && !entry.options.includes(extension)) fail(`may only list: ${entry.options.join(", ")}`);
        if (!extensions.includes(extension)) extensions.push(extension);
      }
      if (!extensions.length) fail("must list at least one extension");
      return extensions;
    }
    case "domains": {
      if (!Array.isArray(value)) fail("must be a list of domains");
      const domains: string[] = [];
      for (const item of value as unknown[]) {
        const domain = typeof item === "string" ? normalizeInstanceDomain(item) : null;
        if (!domain) fail(`contains an invalid domain: ${String(item)}`);
        if (!domains.includes(domain!)) domains.push(domain!);
      }
      return domains;
    }
  }
}
