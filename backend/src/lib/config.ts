import {
  AUTH_PROVIDER_PREFIX,
  CONFIG_KEYS,
  ConfigValueError,
  DEFAULT_MAX_FILE_SIZE_MB,
  DEFAULT_SOURCE_CODE_URL,
  IRegistrationPolicy,
  ISoundboardLimits,
  IUserInstanceRole,
  JSON_PAYLOAD_LIMIT_BYTES,
  MIN_FILE_SIZE_MB,
  configProviderId,
  findConfigKey,
  normalizeConfigValue,
} from "@refract-chat/sdk";

import {
  AuthConfig,
  AuthProvider,
  BotsConfig,
  BuzzConfig,
  EmailAuthConfig,
  FederationConfig,
  GifConfig,
  GifContentFilter,
  LocalMediaConfig,
  MediaConfig,
  MediaUploadConfig,
  OAuthProviderConfig,
  S3MediaConfig,
  ServerConfig,
} from "../../types/config";
import { appLogger } from "../middleware/logging";
import { dataPath, isDevelopment } from "./const";
import ConfigStore from "./configStore";

/** What the operator sets in the environment: read once at startup, as changing any of it needs a restart. */
type EnvironmentConfig = {
  media: { storage: "local"; local: LocalMediaConfig } | { storage: "s3"; s3: S3MediaConfig };
  uploadCeilingMb: number;
  jsonBodyLimitBytes: number;
  federation: Pick<FederationConfig, "privateKeyPath" | "queueWorkers" | "development">;
  sourceCodeUrl: string;
};

let environment: EnvironmentConfig | null = null;
// tests switch federation on, or change its lists, without saving anything
let federationOverride: Partial<FederationConfig> = {};

const PROVIDER_FIELDS = CONFIG_KEYS.filter((entry) => entry.key.startsWith(`${AUTH_PROVIDER_PREFIX}*.`)).map((entry) =>
  entry.key.slice(`${AUTH_PROVIDER_PREFIX}*.`.length),
);

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive whole number`);
  return value;
}

function httpUrl(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:"))
    throw new Error(`${name} must be an http(s) URL`);
  return raw.replace(/\/+$/g, "");
}

function readEnvironment(): EnvironmentConfig {
  const storage = process.env.MEDIA_STORAGE?.trim() || "local";
  let media: EnvironmentConfig["media"];
  if (storage === "local") {
    media = { storage: "local", local: { dataDir: dataPath() } };
  } else if (storage === "s3") {
    const required = (name: string) => {
      const value = process.env[name]?.trim();
      if (!value) throw new Error(`${name} must be set when MEDIA_STORAGE is s3`);
      return value;
    };
    required("S3_PUBLIC_BASE_URL");
    const keyPrefix = (process.env.S3_KEY_PREFIX ?? "").trim().replace(/^\/+|\/+$/g, "");
    media = {
      storage: "s3",
      s3: {
        bucket: required("S3_BUCKET"),
        region: required("S3_REGION"),
        publicBaseUrl: httpUrl("S3_PUBLIC_BASE_URL")!,
        keyPrefix: keyPrefix || "uploads",
        endpoint: httpUrl("S3_ENDPOINT"),
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      },
    };
  } else {
    throw new Error("MEDIA_STORAGE must be local or s3");
  }

  const queueWorkers = process.env.FEDERATION_QUEUE_WORKERS?.trim() || "inline";
  if (queueWorkers !== "inline" && queueWorkers !== "separate")
    throw new Error("FEDERATION_QUEUE_WORKERS must be inline or separate");

  return {
    media,
    // the operator's ceiling on every upload size an admin can choose
    uploadCeilingMb: positiveInteger("MEDIA_MAX_FILE_SIZE_MB", 600),
    // fixed when the HTTP and socket servers are built
    jsonBodyLimitBytes: positiveInteger("JSON_BODY_LIMIT_BYTES", JSON_PAYLOAD_LIMIT_BYTES),
    federation: {
      privateKeyPath: dataPath("federation", "instance-ed25519.pem"),
      queueWorkers,
      development: isDevelopment(),
    },
    // the AGPL asks whoever runs a modified version to offer its source; this says where
    sourceCodeUrl: httpUrl("SOURCE_CODE_URL") ?? DEFAULT_SOURCE_CODE_URL,
  };
}

const get = <T>(key: string): T => ConfigStore.get<T>(key);

/**
 * The instance's configuration: the environment's (read once at startup) and the instance's own
 * settings (CONFIG_KEYS in the SDK, saved in the database and applied as soon as they are saved).
 */
export default class ConfigLibrary {
  /** Read and check the environment. Throws, and so stops startup, on a bad value. */
  static initialize() {
    if (environment) return;
    environment = readEnvironment();
    appLogger.info(`  - Media storage: ${environment.media.storage}`);
    appLogger.info(`  - Upload ceiling: ${environment.uploadCeilingMb} MB`);
  }

  /** Load the saved settings. Needs the database, so it follows initialize(). */
  static async load(): Promise<void> {
    await ConfigStore.load();
  }

  private static env(): EnvironmentConfig {
    if (!environment) throw new Error("ConfigService not initialized. Call ConfigService.initialize() first.");
    return environment;
  }

  /**
   * Check changes against CONFIG_KEYS and the upload ceiling, and save them together. A null value goes
   * back to the default, and an empty secret is left as it is. Throws ConfigValueError for the request.
   */
  static async update(
    values: Record<string, unknown>,
    removeProviders: string[],
    by: { userId: number | null; role: IUserInstanceRole },
  ): Promise<void> {
    const changes = new Map<string, unknown | null>();
    const ceilingMb = this.env().uploadCeilingMb;
    for (const [key, value] of Object.entries(values)) {
      const entry = findConfigKey(key);
      if (!entry) throw new ConfigValueError(`${key} is not a setting`);
      if (entry.editRole === "ADMIN" && by.role !== "ADMIN")
        throw new ConfigValueError(`${key} can only be changed by an admin`);
      if (value === null) {
        changes.set(key, null);
        continue;
      }
      if (entry.secret && value === "") continue;
      const normalized = normalizeConfigValue(entry, key, value);
      const ceiling = entry.uploadCeiling === "bytes" ? ceilingMb * 1024 * 1024 : ceilingMb;
      if (entry.uploadCeiling && (normalized as number) > ceiling)
        throw new ConfigValueError(`${key} can't be above the server's upload limit of ${ceilingMb} MB`);
      changes.set(key, normalized);
    }
    for (const id of removeProviders) {
      if (configProviderId(`${AUTH_PROVIDER_PREFIX}${id}.clientId`) !== id)
        throw new ConfigValueError(`${id} is not a provider name`);
      if (by.role !== "ADMIN") throw new ConfigValueError("Only an admin can remove a sign-in provider");
    }

    // the value each key will have once saved; a stored value was checked when saved, so a stored secret
    // only needs to exist and is not opened here
    const after = (key: string): unknown => {
      if (changes.has(key)) return changes.get(key) ?? findConfigKey(key)?.default;
      if (!ConfigStore.isSet(key)) return findConfigKey(key)?.default;
      return findConfigKey(key)?.secret ? true : ConfigStore.get(key);
    };
    // a provider is saved whole: every required field, or nothing
    const touched = new Set([...changes.keys()].map(configProviderId).filter((id): id is string => !!id));
    for (const id of touched) {
      if (removeProviders.includes(id)) continue;
      const missing = PROVIDER_FIELDS.filter((field) => {
        const key = `${AUTH_PROVIDER_PREFIX}${id}.${field}`;
        return findConfigKey(key)!.required && !after(key);
      });
      if (missing.length) throw new ConfigValueError(`The ${id} provider also needs: ${missing.join(", ")}`);
    }
    if (after("servers.joinDefault") === true && !after("servers.defaultServerId"))
      throw new ConfigValueError("servers.defaultServerId must be set when new accounts join the default server");
    // with every sign-in method off nobody can sign in, admins included, so nobody could turn one back on here;
    // an instance already in that state accepts only the change that ends it
    const providerOn = [...new Set([...ConfigStore.providerIds(), ...touched])].some(
      (id) => !removeProviders.includes(id) && after(`${AUTH_PROVIDER_PREFIX}${id}.enabled`) === true,
    );
    if (after("auth.email.enabled") !== true && !providerOn)
      throw new ConfigValueError(
        "Keep a sign-in method on: email sign-in or a sign-in provider. With none, nobody could sign in, admins included",
      );

    await ConfigStore.write(changes, removeProviders, by.userId);
  }

  static getUploadCeilingMb(): number {
    return this.env().uploadCeilingMb;
  }

  static getAuthConfig(): AuthConfig {
    return {
      registrationPolicy: get<IRegistrationPolicy>("auth.registrationPolicy"),
      adminApprovalRequired: get<boolean>("auth.adminApprovalRequired"),
      authMethods: this.getAuthMethods(),
    };
  }

  /** Email sign-in, then each enabled provider, in their order. */
  static getAuthMethods(): AuthProvider[] {
    const email: EmailAuthConfig = {
      methodKey: "email",
      enabled: get<boolean>("auth.email.enabled"),
      verificationRequired: get<boolean>("auth.email.verificationRequired"),
    };
    const providers: OAuthProviderConfig[] = [];
    for (const id of ConfigStore.providerIds()) {
      const field = <T>(name: string) => get<T>(`${AUTH_PROVIDER_PREFIX}${id}.${name}`);
      if (!field<boolean>("enabled")) continue;
      const secretKey = `${AUTH_PROVIDER_PREFIX}${id}.clientSecret`;
      providers.push({
        methodKey: id,
        enabled: true,
        type: field<"oidc" | "oauth2">("type"),
        position: field<number>("position"),
        oauth: {
          clientId: field<string>("clientId"),
          // opened only when a sign-in actually needs it
          get clientSecret() {
            return get<string>(secretKey);
          },
          authUrl: field<string>("authUrl"),
          tokenUrl: field<string>("tokenUrl"),
          userInfoUrl: field<string>("userInfoUrl"),
          idField: field<string>("idField"),
          scope: field<string>("scope"),
        },
      });
    }
    providers.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.methodKey.localeCompare(b.methodKey));
    return [email, ...providers];
  }

  static getAuthMethod(methodKey: string): AuthProvider | undefined {
    return this.getAuthMethods().find((method) => method.methodKey === methodKey);
  }

  /** The sign-in methods clients may offer, without anything secret. */
  static getEnabledAuthMethods(): Array<{ name: string; enabled: boolean; verificationRequired?: boolean }> {
    return this.getAuthMethods().map((method) => ({
      name: method.methodKey,
      enabled: method.enabled,
      verificationRequired: "verificationRequired" in method ? method.verificationRequired : undefined,
    }));
  }

  static getServerConfig(): ServerConfig {
    const defaultServerId = get<number>("servers.defaultServerId");
    return {
      joinDefaultServer: get<boolean>("servers.joinDefault") && defaultServerId > 0,
      defaultServerId: defaultServerId > 0 ? defaultServerId : undefined,
      usersCanCreateServers: get<boolean>("servers.usersCanCreate"),
      buzz: this.getBuzzConfig(),
      sourceCodeUrl: this.env().sourceCodeUrl,
    };
  }

  static getBuzzConfig(): BuzzConfig {
    return {
      enabled: get<boolean>("servers.buzzEnabled"),
      cooldownSeconds: get<number>("servers.buzzCooldownSeconds"),
    };
  }

  /** Where this instance's source is offered, falling back to the upstream repository. */
  static getSourceCodeUrl(): string {
    return this.env().sourceCodeUrl;
  }

  static getMaxDistinctReactions(): number {
    return get<number>("servers.maxDistinctReactions");
  }

  /** A request allowance by its key. */
  static getRequestLimit(key: string): number {
    return get<number>(key);
  }

  static getSessionIdleMs(): number {
    return get<number>("auth.sessionIdleDays") * 24 * 60 * 60 * 1000;
  }

  static getBotTokenSeconds(): number {
    return get<number>("servers.botTokenDays") * 24 * 60 * 60;
  }

  static getEmailResendCooldownSeconds(): number {
    return get<number>("auth.email.resendCooldownSeconds");
  }

  static getProfileVideoMaxSeconds(): number {
    return get<number>("profiles.videoMaxSeconds");
  }

  /** GIF search is on when switched on and at least one provider is set up. */
  static getGifConfig(): GifConfig {
    const apiKey = get<string>("gifs.klipyApiKey") || null;
    const gifgooderOrigin = get<string>("gifs.gifgooderUrl") || null;
    const gifgooderToken = get<string>("gifs.gifgooderToken") || null;
    return {
      enabled: get<boolean>("gifs.enabled") && (!!apiKey || (!!gifgooderOrigin && !!gifgooderToken)),
      apiKey,
      gifgooderOrigin,
      gifgooderToken,
      contentFilter: get<GifContentFilter>("gifs.contentFilter"),
    };
  }

  static getSoundboardConfig(): ISoundboardLimits {
    return {
      audioExtensions: get<string[]>("soundboard.audioExtensions"),
      maxDurationMs: get<number>("soundboard.maxDurationSeconds") * 1000,
      maxFileSizeBytes: Math.min(get<number>("soundboard.maxFileSizeMb"), this.env().uploadCeilingMb) * 1024 * 1024,
      maxSoundsPerServer: get<number>("soundboard.maxSoundsPerServer"),
    };
  }

  static getBotsConfig(): BotsConfig {
    return {
      maxPerServer: get<number>("servers.botsPerServer"),
      maxPerCreator: get<number>("servers.botsPerCreator"),
    };
  }

  static getFederationConfig(): FederationConfig {
    return {
      ...this.env().federation,
      enabled: get<boolean>("federation.enabled"),
      allowedInstances: get<string[]>("federation.allowedInstances"),
      blockedInstances: get<string[]>("federation.blockedInstances"),
      approvalRequired: get<boolean>("federation.approvalRequired"),
      unavailableAfterMinutes: get<number>("federation.unavailableAfterMinutes"),
      unavailableProbeMinutes: get<number>("federation.unavailableProbeMinutes"),
      holdHours: get<number>("federation.holdHours"),
      media: {
        prune: {
          daysSinceLastAccess: get<number>("federation.mediaPruneDays"),
          maxOverallSizeGB: get<number>("federation.mediaPruneMaxGb"),
        },
      },
      ...federationOverride,
    };
  }

  /** Tests switch federation on, or change its lists, without saving anything. */
  static setFederationConfigForTests(changes: Partial<FederationConfig>) {
    federationOverride = { ...federationOverride, ...changes };
  }

  /** Upload rules. Every size stays under the operator's ceiling, even one saved before it was lowered. */
  static getUploadConfig(): MediaUploadConfig {
    const ceilingMb = this.env().uploadCeilingMb;
    const ceilingBytes = ceilingMb * 1024 * 1024;
    return {
      attachmentExtensions: get<string[]>("uploads.attachmentExtensions"),
      imageExtensions: get<string[]>("uploads.imageExtensions"),
      maxAttachmentsPerMessage: get<number>("uploads.maxAttachmentsPerMessage"),
      maxFileSizeMb: Math.min(get<number>("uploads.maxFileSizeMb"), ceilingMb),
      defaultMaxFileSizeMb: Math.min(DEFAULT_MAX_FILE_SIZE_MB, ceilingMb),
      minFileSizeMb: MIN_FILE_SIZE_MB,
      maxAllowedFileSizeMb: ceilingMb,
      jsonBodyLimitBytes: this.env().jsonBodyLimitBytes,
      emoji: {
        maxArchiveBytes: Math.min(get<number>("uploads.emojiMaxArchiveBytes"), ceilingBytes),
        maxImageBytes: Math.min(get<number>("uploads.emojiMaxImageBytes"), ceilingBytes),
        maxFilesPerImport: get<number>("uploads.emojiMaxFilesPerImport"),
        maxArchiveEntries: get<number>("uploads.emojiMaxArchiveEntries"),
      },
    };
  }

  static getMediaConfig(): MediaConfig {
    return { ...this.env().media, uploads: this.getUploadConfig() };
  }

  /** Read the environment again, keeping the saved settings; tests switch media storage this way. */
  static reloadEnvironmentForTests() {
    environment = null;
    this.initialize();
  }

  static resetForTests() {
    environment = null;
    federationOverride = {};
    ConfigStore.resetForTests();
  }
}
