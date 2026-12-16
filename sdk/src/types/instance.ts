import type { GifOrigins, GifProvider } from "../gifs.js";

export type IRegistrationPolicy = "open" | "invite-only" | "closed";
export type IInterstitialReason = "pending-email-verification" | "pending-approval";

export interface IAuthMethodInfo {
  name: string; // "google", "discord", "steam", "email"
  enabled: boolean;
  verificationRequired?: boolean; // only relevant for email auth
}

/** Soundboard rules advertised by the instance. */
export interface ISoundboardLimits {
  audioExtensions: string[];
  maxDurationMs: number;
  maxFileSizeBytes: number;
  maxSoundsPerServer: number;
}

/** Custom emoji upload and archive limits advertised by the instance. */
export interface IEmojiUploadLimits {
  maxArchiveBytes: number;
  maxImageBytes: number;
  maxFilesPerImport: number;
  maxArchiveEntries: number;
}

/** upload rules this instance enforces, so clients can validate before uploading */
export interface IUploadLimits {
  /** extensions accepted as message attachments, lowercase and without a leading dot */
  attachmentExtensions: string[];
  /** extensions accepted for image-only uploads (avatars, icons, banners) */
  imageExtensions: string[];
  /** maximum media items accepted on a single message */
  maxAttachmentsPerMessage: number;
  /** Maximum bytes per uploaded file; absent on older instances. */
  maxFileSizeBytes?: number;
  /** Absent on older instances. */
  emoji?: IEmojiUploadLimits;
  soundboard: ISoundboardLimits;
}

export interface IInstanceDetails {
  baseUrl: string; // e.g., "localhost"
  livekitServerUrl: string; // WebSocket URL

  registrationPolicy: IRegistrationPolicy;
  adminApprovalRequired: boolean;

  authMethods: IAuthMethodInfo[];

  usersCanCreateServers: boolean; // whether regular users can create servers

  // optional: older instances may not report their upload rules, in which case
  // clients fall back to DEFAULT_ATTACHMENT_EXTENSIONS and friends
  uploads?: IUploadLimits;

  // optional for the same reason; clients fall back to buzzing being available
  // at DEFAULT_BUZZ_COOLDOWN_SECONDS
  buzz?: IBuzzLimits;

  // optional for the same reason; absent means no GIF search, and the composer
  // hides its GIF button
  gifs?: IGifSettings;
  /** The instance runs in development (its NODE_ENV isn't production): the web app shows admins the audio test panel. */
  developerMode?: boolean;

  /** Whether the call activity API is available; absent on unsupported older instances. */
  activities?: boolean;

  /** Whether people here can reach people on other instances (user@instance). Absent: no. */
  federation?: boolean;

  // optional for the same reason; clients fall back to the DEFAULT_PROFILE_* limits
  profiles?: IProfileLimits;

  // optional for the same reason; clients fall back to the DEFAULT_*_MAX_KBPS ceilings
  streaming?: IStreamingLimits;

  /** Where this instance's server and web app source is offered (AGPL); absent: DEFAULT_SOURCE_CODE_URL. */
  sourceCodeUrl?: string;
}

/**
 * The most a call stream may use, in bits per second, published so clients
 * can keep their own quality choices under it. Each is a ceiling: a client
 * choosing less sends less.
 */
export interface IStreamingLimits {
  screenShareMaxBitrate: number;
  cameraMaxBitrate: number;
  /** microphones and shared screen audio */
  audioMaxBitrate: number;
}

/** Streaming ceilings as instance admins edit them, in kbps. */
export interface IInstanceStreamingSettings {
  screenShareMaxKbps: number;
  cameraMaxKbps: number;
  audioMaxKbps: number;
}

/**
 * What an instance lets people put on their profiles, published so the
 * profile editor can check a picture or stylesheet before uploading it.
 * Each picture limit is already capped by the general file limit.
 */
export interface IProfileLimits {
  avatarMaxBytes: number;
  bannerMaxBytes: number;
  backgroundMaxBytes: number;
  /** animated GIF and WebP pictures are accepted */
  animatedImages: boolean;
  /**
   * WebM video is accepted for profile pictures and banners: the instance
   * allows it and its server can process video. Absent on older instances.
   */
  videoImages?: boolean;
  customCss: {
    enabled: boolean;
    maxBytes: number;
  };
}

/** Profile settings as instance admins edit them. */
export interface IInstanceProfileSettings {
  avatarMaxKb: number;
  bannerMaxKb: number;
  backgroundMaxKb: number;
  animatedImages: boolean;
  /** WebM profile pictures and banners; they also need video processing on the server */
  videoImages: boolean;
  customCssEnabled: boolean;
  customCssMaxBytes: number;
}

export type GifContentFilter = "high" | "medium" | "low" | "off";

/** Requests allowed in one minute; zero disables that limit. */
export interface IInstanceRateLimitSettings {
  /** New messages, forwarded messages and new polls, per account. */
  messagesPerMinute: number;
  /** Other message-related requests, per account. */
  messageActionsPerMinute: number;
  /** Media views/downloads, per account for attachments or per IP for public media. */
  mediaRequestsPerMinute: number;
}

export const DEFAULT_INSTANCE_RATE_LIMITS: Readonly<IInstanceRateLimitSettings> = {
  messagesPerMinute: 30,
  messageActionsPerMinute: 120,
  mediaRequestsPerMinute: 0,
};

export const MAX_INSTANCE_RATE_LIMIT_PER_MINUTE = 100_000;

export interface IInstanceSettings {
  rateLimits: IInstanceRateLimitSettings;
  uploads: {
    maxFileSizeMb: number;
    /** Configured by the operator; not an editable setting. */
    jsonBodyLimitBytes: number;
    minFileSizeMb?: number;
    maxAllowedFileSizeMb?: number;
    defaultMaxFileSizeMb?: number;
    /** The operator supplied maxFileSizeMb in configuration or the environment. */
    managedByConfig?: boolean;
  };
  gifs: {
    /** the switch for GIF search as a whole; each provider also needs its own key */
    enabled: boolean;
    /** KLIPY only; gifgooder's library is curated and has no filter */
    contentFilter: GifContentFilter;
    /** the `apiKey*` fields are KLIPY's key, which an admin can save here */
    apiKeyConfigured: boolean;
    apiKeyNeedsReplacement?: boolean;
    apiKeySource: "instance" | "config" | null;
    /** gifgooder's host and token come from the server's environment, never from here */
    gifgooderConfigured: boolean;
  };
  profiles: IInstanceProfileSettings;
  streaming: IInstanceStreamingSettings;
  /** Fixed by the server: whether it found ffmpeg, which video profile pictures need. */
  videoProcessing: {
    available: boolean;
  };
}

/** One configuration value as an admin sees it. Secrets carry no `value`, only whether they are set. */
export interface IConfigValueState {
  value?: unknown;
  /** stored on the instance, rather than the catalogue default */
  isSet: boolean;
  /** a saved secret this instance's key can't open, so it has to be entered again */
  unreadable?: boolean;
  updatedAt: string | null;
  updatedBy: number | null;
}

export interface IInstanceConfigResponse {
  success: boolean;
  /** every catalogue key, and each provider's keys under its own name; see CONFIG_KEYS */
  values: Record<string, IConfigValueState>;
  /** the operator's upload ceiling (MEDIA_MAX_FILE_SIZE_MB), which size settings may not exceed */
  uploadCeilingMb: number;
  /** where the server keeps what it can't lose, as the process that answered sees it */
  storage: IInstanceStorageStatus;
}

/**
 * The files an instance can't lose, and where the server process actually reads them: a secret setting that
 * can't be decrypted means the instance key here isn't the one it was saved with.
 */
export interface IInstanceStorageStatus {
  /** DATA_DIR, resolved: uploads (when stored locally) and both keys live under it */
  dataDir: string;
  mediaStorage: "local" | "s3";
  instanceKey: {
    path: string;
    /** the key's public half (SPKI, base64), to compare with the key file kept in backups */
    publicKey: string;
  };
  federationKeyPath: string;
}

/**
 * Changes to the instance's configuration, applied together. A null value goes back to the default;
 * a secret sent as "" is left as it is. `removeProviders` deletes those OAuth providers' keys.
 */
export interface IUpdateInstanceConfig {
  values?: Record<string, unknown>;
  removeProviders?: string[];
}

/**
 * Whether members can search for GIFs.
 *
 * Search goes through the instance so the provider's api key stays on the
 * server, which is why an instance with no key reports this as disabled.
 */
export interface IGifSettings {
  enabled: boolean;
  /** the provider searched when none is asked for: the first of `providers` */
  provider: GifProvider | null;
  /** every provider with a key, in the order a picker offers them. Absent on older instances. */
  providers?: GifProvider[];
  /** the media hosts GIFs are loaded from that the instance chose; see `gifMediaUrl` */
  origins?: GifOrigins;
}

/** The instance's `/buzz` rules, set by whoever runs it. */
export interface IBuzzLimits {
  enabled: boolean;
  /** minimum seconds between one person's buzzes in the same channel */
  cooldownSeconds: number;
}

export interface IInstanceDetailsResponse {
  success: boolean;
  instanceDetails: IInstanceDetails;
}

/** One of the instance's server processes, as pm2 runs it in the container image. */
export interface IInstanceProcess {
  /** web, cron, inbox, outbox, status */
  name: string;
  pmId: number;
  /** pm2's status: online, launching, stopping, stopped, errored */
  status: string;
  restarts: number;
  /** since it last started; null while it isn't running */
  uptimeMs: number | null;
  memoryBytes: number | null;
  cpuPercent: number | null;
}

/**
 * The instance's own status, from its `status` process on loopback inside the container (`STATUS_PORT`),
 * for whatever hosts it. It answers while the web server is down or hung, and without the database or Redis.
 */
export interface IInstanceStatus {
  at: string;
  /** null when pm2 couldn't be read (not run by pm2), with why in processesError */
  processes: IInstanceProcess[] | null;
  processesError: string | null;
  /** the web server's /health/ready */
  ready: { ok: boolean; error: string | null };
}
