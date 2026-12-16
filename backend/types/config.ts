import { IEmojiUploadLimits, IRegistrationPolicy } from "@refract-chat/sdk";

export type EmailAuthConfig = {
  enabled: boolean;
  methodKey: "email"; // fixed value to identify this provider type

  verificationRequired: boolean; // whether email verification is required before login
};

export type OAuthProviderConfig = {
  enabled: boolean;
  methodKey: string; // key we store in `method` field in DB
  type: "oidc" | "oauth2";
  position?: number;

  // OAuth/OIDC configuration
  oauth: {
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    userInfoUrl: string;
    idField: string; // field name in user profile that uniquely identifies the user (e.g., "sub" for OIDC, "id" for OAuth2)
    scope: string;
  };
};

export type AuthProvider = EmailAuthConfig | OAuthProviderConfig;

export type AuthConfig = {
  registrationPolicy: IRegistrationPolicy;
  adminApprovalRequired: boolean;

  authMethods: AuthProvider[];
};

export type ServerConfig = {
  joinDefaultServer: boolean; // automatically add users to default server on signup
  defaultServerId?: number; // server id to add users to (required if joinDefaultServer is true)
  usersCanCreateServers: boolean; // whether regular users can create servers (MOD/ADMIN always can)
  buzz: BuzzConfig; // `/buzz` nudges
  sourceCodeUrl?: string; // where this instance's source is offered; absent: DEFAULT_SOURCE_CODE_URL
};

/**
 * Instance-wide limits on `/buzz`.
 *
 * Set by whoever runs the instance, because the right number depends on the
 * community: a small friendly server may want a nudge every few seconds, a
 * large one may want buzzing off entirely.
 */
export type BuzzConfig = {
  enabled: boolean;
  /** minimum seconds between one person's buzzes in the same channel */
  cooldownSeconds: number;
};

/** Per-server creation quotas; disabled and suspended bots still occupy a slot. */
export type BotsConfig = {
  maxPerServer: number;
  maxPerCreator: number;
};

/** How strictly KLIPY filters what search returns, strictest first. gifgooder has no such setting. */
export const GIF_CONTENT_FILTERS = ["high", "medium", "low", "off"] as const;
export type GifContentFilter = (typeof GIF_CONTENT_FILTERS)[number];

/**
 * GIF search.
 *
 * Search is proxied rather than done from the browser so the api key never
 * reaches a client, and so the operator decides what content is acceptable for
 * their community instead of each member.
 */
export type GifConfig = {
  /** true only when turned on and at least one provider has a key */
  enabled: boolean;
  /** KLIPY's key; without it KLIPY is not offered */
  apiKey: string | null;
  /**
   * gifgooder's origin and bearer token (gifs.gifgooderUrl and gifs.gifgooderToken);
   * it is offered only when it has both. The origin is also what clients load an
   * existing message's GIF from, so it is kept without the token.
   */
  gifgooderOrigin: string | null;
  gifgooderToken: string | null;
  contentFilter: GifContentFilter;
};

export type MediaStorageMethod = "local" | "s3";

export type LocalMediaConfig = {
  dataDir: string;
};

export type S3MediaConfig = {
  bucket: string;
  region: string;
  keyPrefix: string;
  publicBaseUrl: string;
  endpoint?: string;
  forcePathStyle?: boolean;
};

export type MediaUploadConfig = {
  attachmentExtensions: string[];
  imageExtensions: string[];
  maxAttachmentsPerMessage: number;
  /** the instance's file limit (uploads.maxFileSizeMb) */
  maxFileSizeMb: number;
  defaultMaxFileSizeMb: number;
  minFileSizeMb: number;
  /** the operator's ceiling (MEDIA_MAX_FILE_SIZE_MB) */
  maxAllowedFileSizeMb: number;
  jsonBodyLimitBytes: number;
  emoji: IEmojiUploadLimits;
};

export type MediaConfig = { uploads: MediaUploadConfig } & (
  | {
      storage: "local";
      local: LocalMediaConfig;
    }
  | {
      storage: "s3";
      s3: S3MediaConfig;
    }
);

/**
 * Talking to other Refract instances: whether at all, and how, from the environment; with whom, from the instance's settings.
 * Domains are normalised (lowercase host, optional port).
 */
export type FederationConfig = {
  enabled: boolean;
  /** PEM file holding this instance's Ed25519 signing key; created when missing */
  privateKeyPath: string;
  /** when non-empty, only these instances may federate with this one */
  allowedInstances: string[];
  /** never federate with these, whatever the allow list says */
  blockedInstances: string[];
  /** a development instance (NODE_ENV): other instances may be reached over plain http and on private addresses */
  development: boolean;
  /** each new instance waits for an admin to approve it, unless it is on the allow list */
  approvalRequired: boolean;
  /** an instance nothing has got through to for this long is marked unavailable */
  unavailableAfterMinutes: number;
  /** how often unavailable instances are checked */
  unavailableProbeMinutes: number;
  /** how long a message is held for a channel on an instance that can't be reached before it is given up on */
  holdHours: number;
  /**
   * where the inbox and outbox are processed: in the API server (`inline`), or
   * by `-w inbox` and `-w outbox` workers of their own (`separate`)
   */
  queueWorkers: "inline" | "separate";
  /**
   * When cached copies of other instances' media are dropped (to be fetched
   * again if someone opens them). 0 turns either limit off.
   */
  media: {
    prune: {
      /** dropped once nobody here has opened them in this many days */
      daysSinceLastAccess: number;
      /** the least recently opened are dropped while all of them together are over this size */
      maxOverallSizeGB: number;
    };
  };
};
