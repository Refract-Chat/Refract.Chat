import {
  IInstanceSettings,
  IInstanceProfileSettings,
  IProfileLimits,
  IInstanceStreamingSettings,
  IStreamingLimits,
  IInstanceRateLimitSettings,
} from "@refract-chat/sdk";
import { GifConfig } from "../../types/config";
import ConfigLibrary from "../lib/config";
import ConfigStore from "../lib/configStore";
import ProfileVideoService from "./profileVideo";

/** each settings field and the CONFIG_KEYS key it is stored under */
const PROFILE_KEYS = {
  avatarMaxKb: "profiles.avatarMaxKb",
  bannerMaxKb: "profiles.bannerMaxKb",
  backgroundMaxKb: "profiles.backgroundMaxKb",
  animatedImages: "profiles.animatedImages",
  videoImages: "profiles.videoImages",
  customCssEnabled: "profiles.customCssEnabled",
  customCssMaxBytes: "profiles.customCssMaxBytes",
} as const satisfies Record<keyof IInstanceProfileSettings, string>;

const STREAMING_KEYS = {
  screenShareMaxKbps: "streaming.screenShareMaxKbps",
  cameraMaxKbps: "streaming.cameraMaxKbps",
  audioMaxKbps: "streaming.audioMaxKbps",
} as const satisfies Record<keyof IInstanceStreamingSettings, string>;

const RATE_LIMIT_KEYS = {
  messagesPerMinute: "rateLimits.messagesPerMinute",
  messageActionsPerMinute: "rateLimits.messageActionsPerMinute",
  mediaRequestsPerMinute: "rateLimits.mediaRequestsPerMinute",
} as const satisfies Record<keyof IInstanceRateLimitSettings, string>;

const read = <T extends Record<string, string>>(keys: T) =>
  Object.fromEntries(Object.entries(keys).map(([field, key]) => [field, ConfigStore.get(key)])) as {
    [K in keyof T]: any;
  };

/**
 * The feature, upload, profile, streaming and request-limit settings, grouped as clients and the
 * request checks use them. They are instance config keys (CONFIG_KEYS).
 */
export default class InstanceSettingsService {
  static async getRateLimits(): Promise<IInstanceRateLimitSettings> {
    return read(RATE_LIMIT_KEYS);
  }

  static async getMaxFileSizeBytes(): Promise<number> {
    return ConfigLibrary.getUploadConfig().maxFileSizeMb * 1024 * 1024;
  }

  static async getProfileSettings(): Promise<IInstanceProfileSettings> {
    return read(PROFILE_KEYS);
  }

  /** The streaming ceilings in bits per second, as clients apply them. */
  static streamingLimitsFrom(settings: Pick<IInstanceSettings, "streaming">): IStreamingLimits {
    return {
      screenShareMaxBitrate: settings.streaming.screenShareMaxKbps * 1000,
      cameraMaxBitrate: settings.streaming.cameraMaxKbps * 1000,
      audioMaxBitrate: settings.streaming.audioMaxKbps * 1000,
    };
  }

  /** What profiles may hold, in bytes, as clients and the upload checks use it. */
  static profileLimitsFrom(
    settings: Pick<IInstanceSettings, "uploads" | "profiles" | "videoProcessing">,
  ): IProfileLimits {
    const fileLimit = settings.uploads.maxFileSizeMb * 1024 * 1024;
    const picture = (kb: number) => Math.min(kb * 1024, fileLimit);
    return {
      avatarMaxBytes: picture(settings.profiles.avatarMaxKb),
      bannerMaxBytes: picture(settings.profiles.bannerMaxKb),
      backgroundMaxBytes: picture(settings.profiles.backgroundMaxKb),
      animatedImages: settings.profiles.animatedImages,
      videoImages: this.videoImagesAllowed(settings),
      customCss: { enabled: settings.profiles.customCssEnabled, maxBytes: settings.profiles.customCssMaxBytes },
    };
  }

  /**
   * Whether a WebM profile picture or banner is accepted. A video moves, so
   * turning animated pictures off turns video off too, and it needs the
   * server to have ffmpeg.
   */
  static videoImagesAllowed(settings: Pick<IInstanceSettings, "profiles" | "videoProcessing">): boolean {
    return settings.profiles.videoImages && settings.profiles.animatedImages && settings.videoProcessing.available;
  }

  static async getProfileLimits(): Promise<IProfileLimits> {
    return this.profileLimitsFrom({
      uploads: this.uploadSettings(),
      profiles: await this.getProfileSettings(),
      videoProcessing: { available: await ProfileVideoService.isAvailable() },
    });
  }

  private static uploadSettings(): IInstanceSettings["uploads"] {
    const limits = ConfigLibrary.getUploadConfig();
    return {
      maxFileSizeMb: limits.maxFileSizeMb,
      jsonBodyLimitBytes: limits.jsonBodyLimitBytes,
      minFileSizeMb: limits.minFileSizeMb,
      maxAllowedFileSizeMb: limits.maxAllowedFileSizeMb,
      defaultMaxFileSizeMb: limits.defaultMaxFileSizeMb,
      managedByConfig: false,
    };
  }

  static async getEffective(): Promise<{ gifs: GifConfig; settings: IInstanceSettings }> {
    const gifs = ConfigLibrary.getGifConfig();
    return {
      gifs,
      settings: {
        uploads: this.uploadSettings(),
        profiles: await this.getProfileSettings(),
        streaming: read(STREAMING_KEYS),
        rateLimits: await this.getRateLimits(),
        videoProcessing: { available: await ProfileVideoService.isAvailable() },
        gifs: {
          enabled: ConfigStore.get<boolean>("gifs.enabled"),
          contentFilter: gifs.contentFilter,
          apiKeyConfigured: !!gifs.apiKey,
          apiKeyNeedsReplacement: ConfigStore.isUnreadable("gifs.klipyApiKey"),
          apiKeySource: ConfigStore.isSet("gifs.klipyApiKey") ? "instance" : null,
          gifgooderConfigured: !!(gifs.gifgooderOrigin && gifs.gifgooderToken),
        },
      },
    };
  }
}
