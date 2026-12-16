import { UniqueConstraintError, Op } from "sequelize";

import { IFederatedMediaRef, IMediaType, MediaType, guidInstance } from "@refract-chat/sdk";

import database from "../../models";
const { Media, MessageMedia, Message, Channel } = database;

import ConfigLibrary from "../lib/config";
import { matchesExtension } from "../lib/mediaSniff";
import { appLogger } from "../middleware/logging";
import { withLock } from "../redis/locks";
import redisStorage from "../redis/redis";
import InstanceSettingsService from "../services/instanceSettings";
import MediaService from "../services/media";
import ProfileVideoService, { PROFILE_VIDEO_POSTER_EXTENSION } from "../services/profileVideo";
import FederationAudience from "./audience";
import FederationClient from "./client";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";

const FETCH_TIMEOUT_MS = 30_000;
/** After a fetch fails, no new try for this long: a page full of one missing picture asks once. */
const MISS_SECONDS = 60;
/** At most this many fetches from one instance at once, from this process. */
const FETCHES_PER_INSTANCE = 4;
/** Opening a copy is recorded at most this often, for pruning the least used. */
const ACCESS_RECORD_MS = 60 * 60 * 1000;
/** Once over the size limit, copies are dropped until this share of it is left. */
const PRUNE_TO_SHARE = 0.9;
const PRUNE_BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A copy's bytes couldn't be fetched from the instance that holds them. */
export class RemoteMediaUnavailable extends Error {}

const fetching = new Map<string, number>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pictures and files across instances.
 *
 * Every media object has a GUID naming the instance that holds its bytes.
 * Other instances refer to it by that GUID, keep a Media row for it here
 * (`instanceId` set), and fetch the bytes from the holder, by a signed
 * request, the first time someone here opens it. Clients only ever fetch from
 * their own instance. Cached bytes are dropped by `pruneCache` and fetched
 * again when needed; the row stays as long as something refers to it.
 */
export default class FederationMedia {
  static toRef(media: any): IFederatedMediaRef {
    return {
      guid: media.guid,
      mediaType: media.mediaType,
      extension: media.extension,
      fileName: media.fileName ?? null,
      size: media.mediaSize ?? 0,
    };
  }

  /** The files on each of these messages, as other instances should get them. */
  static async attachmentsOf(messageIds: number[]): Promise<Map<number, IFederatedMediaRef[]>> {
    const byMessage = new Map<number, IFederatedMediaRef[]>();
    if (!messageIds.length) return byMessage;
    const links = await MessageMedia.findAll({
      where: { messageId: messageIds },
      include: [{ model: Media, as: "media", required: true }],
      order: [["id", "ASC"]],
    });
    for (const link of links) {
      const refs = byMessage.get(link.messageId) ?? [];
      refs.push(this.toRef(link.media));
      byMessage.set(link.messageId, refs);
    }
    return byMessage;
  }

  /**
   * The row here for media another instance named: our own, if the GUID names
   * us and it still exists, or a copy, made now if it is new. The reference
   * has passed its schema, so its type and extension go together.
   */
  static async upsertRef(ref: IFederatedMediaRef): Promise<any | null> {
    const domain = guidInstance(ref.guid)!;
    if (FederationPolicy.isLocal(domain)) {
      const own = await Media.findOne({ where: { guid: ref.guid, instanceId: null } });
      return own && own.status !== "removed" && own.mediaType === ref.mediaType ? own : null;
    }
    const existing = await Media.findOne({ where: { guid: ref.guid } });
    if (existing) return existing.instanceId && existing.mediaType === ref.mediaType ? existing : null;
    const instance = await InstanceRegistry.ensure(domain);
    try {
      return await Media.create({
        guid: ref.guid,
        storageKey: ref.guid,
        instanceId: instance.id,
        // what refers to it links it as it is stored
        status: "linked",
        mediaType: ref.mediaType,
        extension: ref.extension,
        fileName: ref.fileName,
        mediaSize: ref.size,
      });
    } catch (error) {
      if (!(error instanceof UniqueConstraintError)) throw error;
      return Media.findOne({ where: { guid: ref.guid, instanceId: { [Op.ne]: null } } });
    }
  }

  /**
   * Take a file another instance holds as an upload of our own, by `userId`:
   * what one of its users uploaded there for something we keep (a server's
   * picture, a sound). What we store and serve for a server of ours is always
   * our own file, so the bytes are fetched once, checked as any upload is,
   * and kept here; the other instance is free to drop its copy.
   */
  static async takeCopy(ref: IFederatedMediaRef, userId: number): Promise<any> {
    const domain = guidInstance(ref.guid)!;
    const bytes = await FederationClient.fetchBytes(domain, `/media/${encodeURIComponent(ref.guid)}`, {
      maxBytes: await this.sizeLimit(ref.mediaType),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    return MediaService.createPendingMedia(
      userId,
      ref.mediaType as IMediaType,
      bytes,
      ref.fileName || `file.${ref.extension}`,
    );
  }

  /**
   * Our own media, for another instance (`domain`) fetching it by GUID: only what
   * something refers to. A GUID is not taken as proof the instance may see it:
   * an attachment goes only to an instance with someone who can see a channel it
   * was posted in, as the message itself did. Everything else is public here by
   * its address, so it is served as it is.
   */
  static async ownForFetch(guid: string, domain: string, mediaType?: string) {
    const media = await Media.findOne({
      where: { guid, instanceId: null, status: "linked", ...(mediaType ? { mediaType } : {}) },
    });
    if (!media || media.mediaType !== MediaType.MESSAGE_ATTACHMENT) return media;
    return (await this.attachmentVisibleTo(media.id, domain)) ? media : null;
  }

  /** Whether an instance has someone who can see one of the channels this file was posted in (a forward reuses it). */
  private static async attachmentVisibleTo(mediaId: number, domain: string): Promise<boolean> {
    const links = await MessageMedia.findAll({ where: { mediaId }, attributes: ["messageId"] });
    if (!links.length) return false;
    const messages = await Message.findAll({
      where: { id: links.map((link: any) => link.messageId) },
      attributes: ["channelId"],
    });
    const channels = await Channel.findAll({
      where: { id: [...new Set(messages.map((message: any) => message.channelId))] },
      attributes: ["id", "serverId", "type", "isPrivate"],
    });
    for (const channel of channels) {
      if ((await FederationAudience.liveForChannelViewers(channel)).includes(domain)) return true;
    }
    return false;
  }

  /** The largest file of this type we take from anywhere. */
  private static async sizeLimit(mediaType: string): Promise<number> {
    return Math.min(
      await InstanceSettingsService.getMaxFileSizeBytes(),
      (await MediaService.getUploadCap(mediaType)) ?? Infinity,
    );
  }

  /**
   * Make sure a copy's bytes are here, fetching them from the instance that
   * holds them when they aren't. One process fetches each file at a time;
   * the rest wait for it. Throws RemoteMediaUnavailable when they can't be had.
   */
  static async ensureCached(media: any): Promise<void> {
    if (!media.instanceId || media.cachedAt) return;
    const domain = guidInstance(media.guid);
    if (!domain || !FederationPolicy.isAllowed(domain)) throw new RemoteMediaUnavailable("instance not allowed");
    if (await redisStorage.federation.isMissed(`media:${media.guid}`)) {
      throw new RemoteMediaUnavailable("fetched recently without success");
    }
    await withLock(
      `media:${media.guid}`,
      async () => {
        await media.reload();
        if (media.cachedAt) return;
        await this.oneOfFew(domain, () => this.fetchInto(media, domain));
      },
      { ttlMs: 60_000, waitMs: 2 * FETCH_TIMEOUT_MS },
    );
    void this.pruneSoon();
  }

  private static async fetchInto(media: any, domain: string): Promise<void> {
    const failed = async (reason: string) => {
      await redisStorage.federation.markMiss(`media:${media.guid}`, MISS_SECONDS);
      appLogger.warn("[federation] could not fetch media", { guid: media.guid, reason });
      return new RemoteMediaUnavailable(reason);
    };
    let bytes: Buffer;
    try {
      // A token is user-controlled: its source must confirm this is public
      // emoji media, never an attachment whose GUID happened to be known.
      const prefix = media.mediaType === "custom_emoji" ? "/media/custom_emoji/" : "/media/";
      bytes = await FederationClient.fetchBytes(domain, `${prefix}${encodeURIComponent(media.guid)}`, {
        maxBytes: await this.sizeLimit(media.mediaType),
        timeoutMs: FETCH_TIMEOUT_MS,
      });
    } catch (error: any) {
      throw await failed(error?.message ?? "fetch failed");
    }
    // a picture is only ever served as what its name says, and only if it is one
    if (!bytes.length || !matchesExtension(bytes, media.extension)) throw await failed("not what its name says");

    const store = MediaService.getStoreInstance();
    const name = media.fileName || `file.${media.extension}`;
    if (!(await store.save(media.mediaType, media.storageKey, media.extension, bytes, name))) {
      throw await failed("could not store it");
    }
    if (MediaService.hasPoster(media)) {
      // a video profile picture's still frame is made here, from the video itself
      try {
        const poster = await ProfileVideoService.extractPoster(bytes);
        await store.save(
          media.mediaType,
          media.storageKey,
          PROFILE_VIDEO_POSTER_EXTENSION,
          poster,
          PROFILE_VIDEO_POSTER_EXTENSION,
        );
      } catch (error: any) {
        appLogger.warn("[federation] no still frame for a video picture", { guid: media.guid, error: error?.message });
      }
    }
    const now = new Date();
    await media.update({ cachedAt: now, lastAccessedAt: now, mediaSize: bytes.length });
  }

  /** Run `work` once fewer than a handful of fetches from this instance are running here. */
  private static async oneOfFew<T>(domain: string, work: () => Promise<T>): Promise<T> {
    while ((fetching.get(domain) ?? 0) >= FETCHES_PER_INSTANCE) await sleep(25);
    fetching.set(domain, (fetching.get(domain) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = (fetching.get(domain) ?? 1) - 1;
      if (left > 0) fetching.set(domain, left);
      else fetching.delete(domain);
    }
  }

  /** Someone here opened a copy; recorded at most once an hour, for pruning the least used first. */
  static async opened(media: any): Promise<void> {
    if (!media.instanceId) return;
    const last = media.lastAccessedAt ? new Date(media.lastAccessedAt).getTime() : 0;
    if (Date.now() - last < ACCESS_RECORD_MS) return;
    await media.update({ lastAccessedAt: new Date() });
  }

  /**
   * Drop cached copies of other instances' media, per `federation.media.prune`:
   * those nobody opened in a while, then, least recently opened first, as many
   * as it takes to bring them under the size limit. Rows stay; the bytes are
   * fetched again if someone opens them.
   */
  static async pruneCache(now = Date.now()): Promise<{ unopened: number; oversize: number }> {
    const { daysSinceLastAccess, maxOverallSizeGB } = ConfigLibrary.getFederationConfig().media.prune;
    const cached = { instanceId: { [Op.ne]: null }, cachedAt: { [Op.ne]: null } };
    const result = { unopened: 0, oversize: 0 };

    if (daysSinceLastAccess > 0) {
      const cutoff = new Date(now - daysSinceLastAccess * DAY_MS);
      for (;;) {
        const rows = await Media.findAll({
          where: { ...cached, [Op.or]: [{ lastAccessedAt: null }, { lastAccessedAt: { [Op.lt]: cutoff } }] },
          limit: PRUNE_BATCH,
        });
        if (!rows.length) break;
        for (const row of rows) if (await this.evict(row)) result.unopened++;
        if (rows.length < PRUNE_BATCH) break;
      }
    }

    if (maxOverallSizeGB > 0) {
      const limit = maxOverallSizeGB * 1024 ** 3;
      let total = Number((await Media.sum("mediaSize", { where: cached })) ?? 0);
      if (total > limit) {
        const target = limit * PRUNE_TO_SHARE;
        while (total > target) {
          const rows = await Media.findAll({
            where: cached,
            order: [
              ["lastAccessedAt", "ASC"],
              ["id", "ASC"],
            ],
            limit: PRUNE_BATCH,
          });
          if (!rows.length) break;
          for (const row of rows) {
            if (total <= target) break;
            if (await this.evict(row)) {
              total -= row.mediaSize ?? 0;
              result.oversize++;
            }
          }
        }
      }
    }
    if (result.unopened || result.oversize) appLogger.info("[federation] pruned cached media", result);
    return result;
  }

  /** After a fetch: prune now if the cache may have grown past its limit, at most every few minutes. */
  private static async pruneSoon(): Promise<void> {
    try {
      if (!ConfigLibrary.getFederationConfig().media.prune.maxOverallSizeGB) return;
      if (!(await redisStorage.federation.throttle("media-prune", 300))) return;
      await this.pruneCache();
    } catch (error: any) {
      appLogger.warn("[federation] could not prune cached media", { error: error?.message });
    }
  }

  /** Drop a copy's cached bytes, keeping its row. False when the store wouldn't let go of them. */
  private static async evict(media: any): Promise<boolean> {
    return withLock(`media:${media.guid}`, async () => {
      await media.reload();
      if (!media.cachedAt) return false;
      if (!(await MediaService.deleteStorageObject(media))) return false;
      await media.update({ cachedAt: null });
      return true;
    });
  }
}
