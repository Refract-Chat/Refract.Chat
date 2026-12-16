import { createReadStream, createWriteStream, promises as fs } from "fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "path";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  hasChannelPermission,
  ICropRect,
  IMediaType,
  MEDIA_TYPES,
  MediaType,
  MAX_BADGE_ICON_BYTES,
  PROFILE_VIDEO_EXTENSIONS,
} from "@refract-chat/sdk";
import mime from "mime-types";
import { Op, Transaction } from "sequelize";

import ConfigLibrary from "../lib/config";
import { ATTACHMENT_PLAYBACK_EXTENSION, getMediaApiUrl, getMediaPublicUrl, hasVideoPoster } from "../lib/media";
import { generateGuid } from "../lib/utils";
import { looksLikeAudio } from "../lib/audioFormat";
import { ApplicationError } from "../lib/applicationError";

import database from "../../models";
import PermissionService from "./permission";
import { verifyMediaStoragePrivacy } from "./mediaPrivacy";
import InstanceSettingsService from "./instanceSettings";
import ProfileImageService from "./profileImage";
import ProfileVideoService, { PROFILE_VIDEO_POSTER_EXTENSION } from "./profileVideo";
import { fileUploadTooLarge } from "../lib/uploadLimits";
import ChannelMemberService from "./channelMember";
import { runTransaction } from "../lib/transaction";
import { PENDING_MEDIA_RETENTION_MINUTES, UNTRACKED_MEDIA_GRACE_MS } from "../lib/mediaRetention";
const { Media } = database;

export type MediaStatus = "pending" | "linked" | "removed";

const IMAGE_MEDIA_TYPES: IMediaType[] = [
  MediaType.SERVER_ICON,
  MediaType.SERVER_BANNER,
  MediaType.USER_ICON,
  MediaType.USER_BANNER,
  MediaType.USER_BACKGROUND,
  MediaType.BADGE_ICON,
];

type ResolvedS3Config = {
  bucketName: string;
  bucketPath: string;
  region: string;
  keyPrefix: string;
  publicBaseUrl: string;
  endpoint?: string;
  forcePathStyle: boolean;
};

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, "");
}

function joinPathSegments(...segments: Array<string | undefined>): string {
  return segments
    .map((segment) => (segment ? trimSlashes(segment) : ""))
    .filter((segment) => segment.length > 0)
    .join("/");
}

function joinUrlSegments(baseUrl: string, ...segments: Array<string | undefined>): string {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/g, "");
  const suffix = joinPathSegments(...segments);

  return suffix ? `${normalizedBaseUrl}/${suffix}` : normalizedBaseUrl;
}

function resolveS3Config(): ResolvedS3Config {
  const mediaConfig = ConfigLibrary.getMediaConfig();
  if (mediaConfig.storage !== "s3") {
    throw new Error("S3 media storage is not configured");
  }

  const bucketValue = mediaConfig.s3.bucket.trim().replace(/^s3:\/\//, "");
  const bucketParts = bucketValue.split("/").filter((part) => part.length > 0);
  const [bucketName, ...bucketPathParts] = bucketParts;

  if (!bucketName) {
    throw new Error("config.media.s3.bucket must include a bucket name");
  }

  return {
    bucketName,
    bucketPath: bucketPathParts.join("/"),
    region: mediaConfig.s3.region,
    keyPrefix: mediaConfig.s3.keyPrefix,
    publicBaseUrl: mediaConfig.s3.publicBaseUrl,
    endpoint: mediaConfig.s3.endpoint,
    forcePathStyle: mediaConfig.s3.forcePathStyle === true,
  };
}

export class LocalStore {
  static getDataDir(): string {
    const mediaConfig = ConfigLibrary.getMediaConfig();
    if (mediaConfig.storage !== "local") {
      throw new Error("Local media storage is not configured");
    }

    return mediaConfig.local.dataDir;
  }

  static async getUploadsDir(): Promise<string> {
    const uploadsDir = join(LocalStore.getDataDir(), "uploads");
    await fs.mkdir(uploadsDir, { recursive: true });

    return uploadsDir;
  }

  /**
   * Stored file name for a media row's storage key.
   *
   * Keys look like `media:<instance>:<uuid>`. On NTFS a colon names an
   * alternate data stream, so `media:<uuid>.png` silently became a hidden
   * stream on one file called `media`, invisible to directory listings and
   * cleanup. Stored names therefore keep only filename-safe characters.
   */
  static getFileName(storageKey: string, extension: string): string {
    return `${storageKey.replace(/[^A-Za-z0-9_-]/g, "_")}.${extension}`;
  }

  /** Name used before getFileName; still read and deleted so older uploads keep working. */
  static getLegacyFileName(storageKey: string, extension: string): string {
    return `${storageKey}.${extension}`;
  }

  static async getLocalFilePath(mediaType: string, storageKey: string, extension: string): Promise<string> {
    const localStorePath = await LocalStore.getUploadsDir();
    const filePath = join(localStorePath, mediaType, LocalStore.getFileName(storageKey, extension));

    try {
      await fs.stat(filePath);
      return filePath;
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }

    const legacyPath = join(localStorePath, mediaType, LocalStore.getLegacyFileName(storageKey, extension));
    await fs.stat(legacyPath);

    return legacyPath;
  }

  static getPublicUrl(mediaType: string, mediaGuid: string): string {
    return `/api/v1/media/${mediaType}/${mediaGuid}`;
  }

  static async save(mediaType: string, storageKey: string, extension: string, fileBuffer: Buffer): Promise<boolean> {
    const localStorePath = await LocalStore.getUploadsDir();

    try {
      const filePath = join(localStorePath, mediaType, LocalStore.getFileName(storageKey, extension));
      await fs.mkdir(dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, fileBuffer);

      return true;
    } catch (error) {
      return false;
    }
  }

  /** True once no copy remains, including when the file was already gone. */
  static async delete(mediaType: string, storageKey: string, extension: string): Promise<boolean> {
    const localStorePath = await LocalStore.getUploadsDir();
    const names = [LocalStore.getFileName(storageKey, extension), LocalStore.getLegacyFileName(storageKey, extension)];

    let removed = true;
    for (const name of new Set(names)) {
      try {
        await fs.unlink(join(localStorePath, mediaType, name));
      } catch (error: any) {
        if (error?.code !== "ENOENT") removed = false;
      }
    }

    return removed;
  }
}

export class S3Store {
  /** Cache lookup only; reading bytes still requires the usual bucket/object privacy checks. */
  static async hasObject(mediaType: string, storageKey: string, extension: string): Promise<boolean> {
    const config = resolveS3Config();
    try {
      await S3Store.getClient().send(
        new HeadObjectCommand({
          Bucket: config.bucketName,
          Key: S3Store.getObjectKey(mediaType, storageKey, extension),
        }),
      );
      return true;
    } catch (error: any) {
      if (["NotFound", "NoSuchKey"].includes(error?.name) || error?.$metadata?.httpStatusCode === 404) return false;
      throw error;
    }
  }

  static async assertPrivateStorage(scanExisting = false, objectKey?: string): Promise<void> {
    const config = resolveS3Config();
    await verifyMediaStoragePrivacy(S3Store.getClient(), config.bucketName, !!config.endpoint, {
      scanExisting,
      objectKey,
    });
  }

  static async read(media: { mediaType: string; storageKey: string; extension: string }) {
    const config = resolveS3Config();
    const key = S3Store.getObjectKey(media.mediaType, media.storageKey, media.extension);
    await S3Store.assertPrivateStorage(false, key);
    return S3Store.getClient().send(new GetObjectCommand({ Bucket: config.bucketName, Key: key }));
  }

  static getObjectKey(mediaType: string, storageKey: string, extension: string): string {
    const config = resolveS3Config();
    return joinPathSegments(config.bucketPath, config.keyPrefix, mediaType, `${storageKey}.${extension}`);
  }

  static getPublicUrl(mediaType: string, mediaGuid: string, extension: string): string {
    const config = resolveS3Config();
    return joinUrlSegments(
      config.publicBaseUrl,
      config.bucketPath,
      config.keyPrefix,
      mediaType,
      `${mediaGuid}.${extension}`,
    );
  }

  static getClient(): S3Client {
    const config = resolveS3Config();
    return new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
    });
  }

  static async save(
    mediaType: string,
    storageKey: string,
    extension: string,
    fileBuffer: Buffer,
    fileName: string,
  ): Promise<boolean> {
    try {
      const config = resolveS3Config();
      const key = S3Store.getObjectKey(mediaType, storageKey, extension);
      await S3Store.assertPrivateStorage();
      const contentType = mime.lookup(fileName) || mime.lookup(extension) || "application/octet-stream";

      await S3Store.getClient().send(
        new PutObjectCommand({
          Bucket: config.bucketName,
          Key: key,
          Body: fileBuffer,
          ContentType: contentType,
          CacheControl: "private, no-store",
        }),
      );

      return true;
    } catch (error) {
      return false;
    }
  }

  /** Upload a completed conversion without allocating the whole video in the API process. */
  static async saveFile(
    mediaType: string,
    storageKey: string,
    extension: string,
    filePath: string,
    fileName: string,
  ): Promise<boolean> {
    let stream: ReturnType<typeof createReadStream> | undefined;
    try {
      const config = resolveS3Config();
      await S3Store.assertPrivateStorage();
      const size = (await fs.stat(filePath)).size;
      stream = createReadStream(filePath);
      await S3Store.getClient().send(
        new PutObjectCommand({
          Bucket: config.bucketName,
          Key: S3Store.getObjectKey(mediaType, storageKey, extension),
          Body: stream,
          ContentLength: size,
          ContentType: mime.lookup(fileName) || mime.lookup(extension) || "application/octet-stream",
          CacheControl: "private, no-store",
        }),
      );
      return true;
    } catch {
      return false;
    } finally {
      stream?.destroy();
    }
  }

  static async delete(mediaType: string, storageKey: string, extension: string): Promise<boolean> {
    try {
      const config = resolveS3Config();
      const key = S3Store.getObjectKey(mediaType, storageKey, extension);

      await S3Store.getClient().send(
        new DeleteObjectCommand({
          Bucket: config.bucketName,
          Key: key,
        }),
      );

      return true;
    } catch (error) {
      return false;
    }
  }
}

export default class MediaService {
  /** Use current membership/role rows, never a stale permission-cache grant. */
  static async canReadAttachment(mediaId: number, userId: number): Promise<boolean> {
    const messages = await database.Message.findAll({
      attributes: ["channelId", "createdAt"],
      include: [{ model: Media, as: "media", attributes: [], through: { attributes: [] }, where: { id: mediaId } }],
    });
    const accessByChannel = new Map<number, { visible: boolean; clearedAt: Date | null }>();
    for (const message of messages) {
      const channelId = message.channelId;
      let access = accessByChannel.get(channelId);
      if (!access) {
        const permissions = await PermissionService.getUserChannelPermissions(channelId, userId, true);
        access = {
          visible: hasChannelPermission(permissions, "view_channel"),
          clearedAt: await ChannelMemberService.getClearedAt(channelId, userId),
        };
        accessByChannel.set(channelId, access);
      }
      if (access.visible && !ChannelMemberService.isCleared(access.clearedAt, message.createdAt)) return true;
    }
    return false;
  }

  static isValidMediaType(mediaType: string): mediaType is IMediaType {
    return MEDIA_TYPES.includes(mediaType as IMediaType);
  }

  static isImageMediaType(mediaType: IMediaType): boolean {
    return IMAGE_MEDIA_TYPES.includes(mediaType);
  }

  static isLocalStorage(): boolean {
    return ConfigLibrary.getMediaConfig().storage === "local";
  }

  /** A stored file's bytes as a stream, from whichever storage is configured, with their size when known. */
  static async openStream(
    media: { mediaType: string; storageKey: string; extension: string },
    extension = media.extension,
  ): Promise<{ stream: Readable; size?: number }> {
    if (MediaService.isLocalStorage()) {
      const path = await LocalStore.getLocalFilePath(media.mediaType, media.storageKey, extension);
      return { stream: createReadStream(path), size: (await fs.stat(path)).size };
    }
    const stored = await S3Store.read({ mediaType: media.mediaType, storageKey: media.storageKey, extension });
    if (!(stored.Body instanceof Readable)) throw new Error("Media storage returned an unreadable object");
    return { stream: stored.Body, size: stored.ContentLength };
  }

  /** A stored file's whole contents, from whichever storage is configured. For small files only. */
  static async readBuffer(media: { mediaType: string; storageKey: string; extension: string }): Promise<Buffer> {
    if (MediaService.isLocalStorage()) {
      return fs.readFile(await LocalStore.getLocalFilePath(media.mediaType, media.storageKey, media.extension));
    }

    const stored = await S3Store.read(media);
    if (!stored.Body) throw new Error("Media storage returned an empty object");
    return Buffer.from(await stored.Body.transformToByteArray());
  }

  static getAllowedExtensions(mediaType: IMediaType): string[] {
    if (mediaType === MediaType.SOUNDBOARD_SOUND) return ConfigLibrary.getSoundboardConfig().audioExtensions;
    const uploads = ConfigLibrary.getUploadConfig();
    if (mediaType === MediaType.MESSAGE_ATTACHMENT) return uploads.attachmentExtensions;
    // whether video is on is checked against the file itself, once it is known to be one
    if (ProfileVideoService.isVideoProfileType(mediaType))
      return [...uploads.imageExtensions, ...PROFILE_VIDEO_EXTENSIONS];
    return uploads.imageExtensions;
  }

  /** a stored video profile picture or banner, which keeps a poster frame beside it */
  static hasPoster(media: { mediaType?: string | null; extension?: string | null }): boolean {
    return hasVideoPoster(media);
  }

  static getFileExtension(fileName: string): string | null {
    const lastDotIndex = fileName.lastIndexOf(".");
    if (lastDotIndex === -1 || lastDotIndex === fileName.length - 1) {
      return null;
    }

    return fileName.slice(lastDotIndex + 1).toLowerCase();
  }

  static getApiUrl(media: any): string {
    return getMediaApiUrl(media);
  }

  static getPublicUrl(media: any): string {
    return getMediaPublicUrl(media);
  }

  static async getById(mediaId: number) {
    return Media.findByPk(mediaId);
  }

  static async getByIds(mediaIds: number[]) {
    if (mediaIds.length === 0) {
      return [];
    }

    return Media.findAll({
      where: {
        id: {
          [Op.in]: mediaIds,
        },
      },
    });
  }

  static async getByGuid(mediaGuid: string) {
    return Media.findOne({ where: { guid: mediaGuid } });
  }

  static async getOwnedMediaById(
    mediaId: number,
    createdBy: number,
    mediaType?: IMediaType,
    status?: MediaStatus | MediaStatus[],
  ) {
    const where: Record<string, any> = {
      id: mediaId,
      createdBy,
    };

    if (mediaType) {
      where.mediaType = mediaType;
    }

    if (status) {
      where.status = Array.isArray(status) ? { [Op.in]: status } : status;
    }

    return Media.findOne({ where });
  }

  static async getOwnedMediaByIds(
    mediaIds: number[],
    createdBy: number,
    mediaType?: IMediaType,
    status?: MediaStatus | MediaStatus[],
  ) {
    if (mediaIds.length === 0) {
      return [];
    }

    const where: Record<string, any> = {
      id: {
        [Op.in]: mediaIds,
      },
      createdBy,
    };

    if (mediaType) {
      where.mediaType = mediaType;
    }

    if (status) {
      where.status = Array.isArray(status) ? { [Op.in]: status } : status;
    }

    return Media.findAll({ where });
  }

  static getStoreInstance() {
    return MediaService.isLocalStorage() ? LocalStore : S3Store;
  }

  /** Format-specific caps apply equally to direct uploads and pack imports. */
  static getFileSizeCap(mediaType: unknown): number | undefined {
    if (mediaType === MediaType.CUSTOM_EMOJI) return ConfigLibrary.getUploadConfig().emoji.maxImageBytes;
    if (mediaType === MediaType.BADGE_ICON) return MAX_BADGE_ICON_BYTES;
    if (mediaType === MediaType.SOUNDBOARD_SOUND) return ConfigLibrary.getSoundboardConfig().maxFileSizeBytes;
    return undefined;
  }

  /**
   * The most one upload of this type may be, below the instance file limit:
   * the fixed format caps, and the profile picture limits instance admins set.
   */
  static async getUploadCap(mediaType: unknown): Promise<number | undefined> {
    const fixed = this.getFileSizeCap(mediaType);
    if (fixed !== undefined) return fixed;
    if (
      mediaType !== MediaType.USER_ICON &&
      mediaType !== MediaType.USER_BANNER &&
      mediaType !== MediaType.USER_BACKGROUND
    )
      return undefined;
    const limits = await InstanceSettingsService.getProfileLimits();
    if (mediaType === MediaType.USER_ICON) return limits.avatarMaxBytes;
    if (mediaType === MediaType.USER_BANNER) return limits.bannerMaxBytes;
    return limits.backgroundMaxBytes;
  }

  static async validateFileSize(mediaType: IMediaType, size: number): Promise<void> {
    const limit = Math.min(
      await InstanceSettingsService.getMaxFileSizeBytes(),
      (await this.getUploadCap(mediaType)) ?? Infinity,
    );
    if (size > limit) throw fileUploadTooLarge(limit);
  }

  /**
   * Store an upload as pending media until something links it.
   * `crop` applies to profile pictures only; callers check that first.
   */
  static async createPendingMedia(
    createdBy: number,
    mediaType: IMediaType,
    fileBuffer: Buffer,
    fileName: string,
    options: { crop?: ICropRect | null; botChannelId?: number } = {},
  ) {
    await MediaService.validateFileSize(mediaType, fileBuffer.length);
    if (!MediaService.isValidMediaType(mediaType)) {
      throw new Error("Invalid media type");
    }

    const normalizedFileName = fileName.trim();
    const extension = MediaService.getFileExtension(normalizedFileName);

    if (!extension) {
      throw new Error("Invalid file name, no extension found");
    }

    if (!MediaService.getAllowedExtensions(mediaType).includes(extension)) {
      throw new Error("Invalid file extension");
    }

    if (!fileBuffer.length) {
      throw new Error("Invalid file contents");
    }

    if (mediaType === MediaType.SOUNDBOARD_SOUND && !looksLikeAudio(fileBuffer, extension)) {
      throw new ApplicationError("invalid_parameters", `That file isn't a ${extension} sound.`);
    }

    // profile pictures are checked by their content and stripped of metadata;
    // the stored extension follows what the file really is
    let storedBuffer = fileBuffer;
    let storedExtension = extension;
    let poster: Buffer | null = null;
    if (ProfileVideoService.isVideoProfileType(mediaType) && ProfileVideoService.looksLikeWebm(fileBuffer)) {
      const settings = await InstanceSettingsService.getProfileSettings();
      if (!settings.videoImages || !settings.animatedImages) {
        throw new ApplicationError(
          "invalid_parameters",
          "Video profile pictures are turned off on this instance. Choose an image.",
        );
      }
      if (!(await ProfileVideoService.isAvailable())) {
        throw new ApplicationError(
          "invalid_parameters",
          "This server can't process video profile pictures. Choose an image.",
        );
      }
      const prepared = await ProfileVideoService.prepare(fileBuffer, mediaType, { crop: options.crop });
      storedBuffer = prepared.buffer;
      storedExtension = prepared.extension;
      poster = prepared.poster;
    } else if (ProfileVideoService.isVideoProfileType(mediaType) && extension === "webm") {
      // named as a video but is not one; say so rather than calling it a bad picture
      throw new ApplicationError("invalid_parameters", "That file isn't a WebM video we can use.");
    } else if (ProfileImageService.isProfileImageType(mediaType)) {
      const profiles = await InstanceSettingsService.getProfileSettings();
      const prepared = await ProfileImageService.prepare(fileBuffer, mediaType, {
        // badges are made by admins, and a small animated badge is the point of some
        animatedAllowed: mediaType === MediaType.BADGE_ICON || profiles.animatedImages,
        allowedExtensions: MediaService.getAllowedExtensions(mediaType),
        crop: options.crop,
      });
      storedBuffer = prepared.buffer;
      storedExtension = prepared.extension;
    }

    const mediaGuid = generateGuid("media");
    const mediaSize = storedBuffer.length;

    const MediaStore = MediaService.getStoreInstance();
    const saved = await MediaStore.save(mediaType, mediaGuid, storedExtension, storedBuffer, normalizedFileName);
    if (!saved) {
      throw new Error("Failed to save media");
    }
    if (poster) {
      const posterSaved = await MediaStore.save(
        mediaType,
        mediaGuid,
        PROFILE_VIDEO_POSTER_EXTENSION,
        poster,
        PROFILE_VIDEO_POSTER_EXTENSION,
      );
      if (!posterSaved) {
        await MediaStore.delete(mediaType, mediaGuid, storedExtension);
        throw new Error("Failed to save media");
      }
    }

    try {
      const storageUrl = MediaStore.getPublicUrl(mediaType, mediaGuid, storedExtension);
      return await MediaService._create({
        guid: mediaGuid,
        createdBy,
        botChannelId: options.botChannelId,
        mediaType,
        mediaSize,
        fileName: normalizedFileName,
        storageUrl,
        extension: storedExtension,
      });
    } catch (error) {
      // No row exists for the periodic sweep to discover if registration fails.
      const extensions = poster ? [storedExtension, PROFILE_VIDEO_POSTER_EXTENSION] : [storedExtension];
      for (const extension of extensions) {
        try {
          if (!(await MediaStore.delete(mediaType, mediaGuid, extension))) {
            console.error("failed to remove unregistered upload", { mediaType, mediaGuid, extension });
          }
        } catch {
          console.error("failed to remove unregistered upload", { mediaType, mediaGuid, extension });
        }
      }
      throw error;
    }
  }

  private static async _create(payload: {
    guid: string;
    createdBy: number;
    botChannelId?: number;
    mediaType: IMediaType;
    mediaSize: number;
    fileName: string;
    storageUrl: string;
    extension: string;
  }) {
    const media = await Media.create({
      guid: payload.guid,
      createdBy: payload.createdBy,
      botChannelId: payload.botChannelId,
      mediaType: payload.mediaType,
      mediaSize: payload.mediaSize,
      fileName: payload.fileName,
      storageUrl: payload.storageUrl,
      extension: payload.extension,
    });

    return media;
  }

  static async markMedia(mediaIds: number[], status: MediaStatus, transaction?: Transaction): Promise<any[]> {
    if (mediaIds.length === 0) return [];
    if (!transaction) return runTransaction((active) => this.markMedia(mediaIds, status, active));

    if (status === "linked") {
      // Writers may have read an upload just before the cleanup worker claimed
      // it. Validate under the same row lock as cleanup; a missing file must
      // roll back the transaction that was about to reference it.
      const media = await Media.findAll({
        where: { id: { [Op.in]: mediaIds } },
        attributes: ["id", "status"],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (
        media.length !== new Set(mediaIds).size ||
        media.some((row) => row.status !== "pending" && row.status !== "linked")
      ) {
        throw new ApplicationError("invalid_parameters", "That upload is no longer available. Please upload it again.");
      }
    }

    if (status === "removed") {
      const unused: number[] = [];
      for (const mediaId of new Set(mediaIds)) {
        const media = await Media.findByPk(mediaId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!media) continue;
        if (await this.hasLiveReferences(mediaId, transaction)) {
          // A shared profile picture or attachment stays available to its
          // surviving owner, even if an earlier operation queued its removal.
          if (media.status !== "linked") await media.update({ status: "linked" }, { transaction });
        } else {
          unused.push(mediaId);
        }
      }
      mediaIds = unused;
      if (mediaIds.length === 0) return [];
    }

    await Media.update(
      { status },
      {
        where: {
          id: {
            [Op.in]: mediaIds,
          },
        },
        transaction,
      },
    );
    return Media.findAll({ where: { id: { [Op.in]: mediaIds } }, transaction });
  }

  static async deleteStorageObject(media: any): Promise<boolean> {
    if (!media) return false;

    const mediaObj = media.toJSON ? media.toJSON() : media;
    if (!mediaObj.mediaType || !mediaObj.storageKey || !mediaObj.extension) {
      return false;
    }

    const MediaStore = MediaService.getStoreInstance();
    if (
      mediaObj.mediaType === MediaType.MESSAGE_ATTACHMENT &&
      mediaObj.extension === "webm" &&
      !(await MediaStore.delete(mediaObj.mediaType, mediaObj.storageKey, ATTACHMENT_PLAYBACK_EXTENSION))
    )
      return false;
    if (
      MediaService.hasPoster(mediaObj) &&
      !(await MediaStore.delete(mediaObj.mediaType, mediaObj.storageKey, PROFILE_VIDEO_POSTER_EXTENSION))
    )
      return false;
    return MediaStore.delete(mediaObj.mediaType, mediaObj.storageKey, mediaObj.extension);
  }

  static async cleanupUnlinkedMedia(ageMinutes = PENDING_MEDIA_RETENTION_MINUTES) {
    const cutoffTime = new Date(Date.now() - ageMinutes * 60 * 1000);
    const mediaToDelete = await Media.findAll({
      where: {
        [Op.or]: [
          {
            status: "pending",
            createdAt: {
              [Op.lt]: cutoffTime,
            },
          },
          {
            status: "removed",
          },
        ],
      },
    });

    return MediaService.destroyWithStorage(mediaToDelete);
  }

  /**
   * Delete the files of media already marked "removed", then their rows.
   *
   * Callers mark media removed inside their transaction and purge after it
   * commits. A file storage refuses to delete keeps its row, so the cron sweep
   * retries it instead of leaving an untracked file behind.
   */
  static async purgeRemoved(mediaIds: number[]): Promise<number> {
    if (mediaIds.length === 0) return 0;

    const removed = await Media.findAll({ where: { id: { [Op.in]: mediaIds }, status: "removed" } });
    return MediaService.destroyWithStorage(removed);
  }

  private static async destroyWithStorage(mediaRows: any[]): Promise<number> {
    let deleted = 0;
    for (const media of mediaRows) {
      deleted += await runTransaction(async (transaction) => {
        // Recheck after taking the row lock: it may have been linked since the
        // sweep selected it, or a second worker may already have removed it.
        const current = await Media.findByPk(media.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!current || current.status !== media.status || current.status === "linked") return 0;
        if (await this.hasLiveReferences(current.id, transaction)) {
          await current.update({ status: "linked" }, { transaction });
          return 0;
        }
        if (!(await MediaService.deleteStorageObject(current))) {
          console.error(`failed to delete file for media ${current.id}`);
          return 0;
        }
        return Media.destroy({ where: { id: current.id }, transaction });
      });
    }
    return deleted;
  }

  /** Status alone never authorizes deleting a file another record still uses. */
  private static async hasLiveReferences(mediaId: number, transaction: Transaction): Promise<boolean> {
    const { MessageMedia, Message, User, Server, Badge, CustomEmoji, ServerSound, CalendarEvent } = database;
    const references = await Promise.all([
      MessageMedia.findOne({
        where: { mediaId },
        attributes: ["id"],
        include: [{ model: Message, as: "message", attributes: [], required: true }],
        transaction,
      }),
      User.findOne({
        where: { [Op.or]: [{ icon: mediaId }, { banner: mediaId }, { background: mediaId }] },
        attributes: ["id"],
        transaction,
      }),
      Server.findOne({ where: { [Op.or]: [{ icon: mediaId }, { banner: mediaId }] }, attributes: ["id"], transaction }),
      Badge.findOne({ where: { icon: mediaId }, attributes: ["id"], transaction }),
      CustomEmoji.findOne({ where: { mediaId }, attributes: ["id"], transaction }),
      ServerSound.findOne({ where: { mediaId }, attributes: ["id"], transaction }),
      CalendarEvent.findOne({ where: { banner: mediaId }, attributes: ["id"], transaction }),
    ]);
    return references.some(Boolean);
  }

  /**
   * Reconcile local uploads with the Media table.
   *
   * Moves files still stored under their legacy colon name (on Windows, hidden
   * streams of a file called `media`) to their current name, then deletes any
   * file no Media row refers to. Files changed in the last hour are left alone
   * so an upload in flight is never mistaken for an orphan. Reports without
   * changing anything unless `apply` is set.
   */
  static async pruneLocalStorage(apply: boolean): Promise<{ moved: string[]; orphaned: string[]; failed: string[] }> {
    const report = { moved: [] as string[], orphaned: [] as string[], failed: [] as string[] };
    if (!MediaService.isLocalStorage()) throw new Error("Pruning only applies to local media storage.");

    const uploadsDir = await LocalStore.getUploadsDir();
    const recentCutoff = Date.now() - UNTRACKED_MEDIA_GRACE_MS;

    for (const mediaType of MEDIA_TYPES) {
      const typeDir = join(uploadsDir, mediaType);
      let entries: string[];
      try {
        entries = await fs.readdir(typeDir);
      } catch (error: any) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }

      const rows = await Media.findAll({ where: { mediaType }, attributes: ["storageKey", "extension"] });
      const expected = new Set<string>();
      let moveFailed = false;

      for (const row of rows) {
        const currentName = LocalStore.getFileName(row.storageKey, row.extension);
        const legacyName = LocalStore.getLegacyFileName(row.storageKey, row.extension);
        expected.add(currentName);
        if (mediaType === MediaType.MESSAGE_ATTACHMENT && row.extension === "webm")
          expected.add(LocalStore.getFileName(row.storageKey, ATTACHMENT_PLAYBACK_EXTENSION));
        // posters were only ever written under the current naming
        if (MediaService.hasPoster({ mediaType, extension: row.extension }))
          expected.add(LocalStore.getFileName(row.storageKey, PROFILE_VIDEO_POSTER_EXTENSION));
        if (legacyName === currentName) continue;

        const currentPath = join(typeDir, currentName);
        const legacyPath = join(typeDir, legacyName);
        try {
          const exists = async (path: string) => {
            try {
              await fs.stat(path);
              return true;
            } catch (error: any) {
              if (error?.code === "ENOENT") return false;
              throw error;
            }
          };
          if ((await exists(currentPath)) || !(await exists(legacyPath))) continue;
          if (!apply) {
            report.moved.push(`${mediaType}/${legacyName}`);
            expected.add(legacyName);
            continue;
          }
          // NTFS streams cannot be renamed or copied with copyFile. Publish
          // only a complete copy, so a failed copy cannot replace the source.
          const temporaryPath = `${currentPath}.${randomUUID()}.tmp`;
          try {
            await pipeline(createReadStream(legacyPath), createWriteStream(temporaryPath, { flags: "wx" }));
            await fs.rename(temporaryPath, currentPath);
          } catch (error) {
            await fs.unlink(temporaryPath).catch(() => undefined);
            throw error;
          }
          await fs.unlink(legacyPath);
          report.moved.push(`${mediaType}/${legacyName}`);
        } catch {
          moveFailed = true;
          expected.add(legacyName);
          report.failed.push(`${mediaType}/${legacyName}`);
        }
      }

      for (const entry of entries) {
        if (expected.has(entry)) continue;
        const entryPath = join(typeDir, entry);
        const stats = await fs.stat(entryPath).catch(() => null);
        if (!stats?.isFile() || stats.mtimeMs > recentCutoff) continue;

        // a failed move may still live inside a Windows `media` stream host
        if (moveFailed) continue;
        if (!apply) {
          report.orphaned.push(`${mediaType}/${entry}`);
          continue;
        }
        try {
          await fs.unlink(entryPath);
          report.orphaned.push(`${mediaType}/${entry}`);
        } catch {
          report.failed.push(`${mediaType}/${entry}`);
        }
      }
    }

    return report;
  }
}
