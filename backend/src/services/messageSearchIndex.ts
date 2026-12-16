import { randomUUID } from "crypto";
import { Op } from "sequelize";

import database from "../../models";
import searchService, { SEARCH_INDEX_VERSION, type MessageSearchDocument, type SearchEngine } from "../lib/search";
import { toMessageSearchDocument } from "../lib/search/document";
import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";

const { Message, MessageMedia, Channel } = database;

const BATCH_SIZE = 1000;
const PRUNE_RANGE = 10_000;
const LOCK_SECONDS = 5 * 60;
// a pass re-reads a little before its watermark, for writes whose transaction committed late
const WATERMARK_OVERLAP_MS = 5 * 60 * 1000;
const INDEX_NAME = `messages_v${SEARCH_INDEX_VERSION}`;
// after a failed search, how long before the index is checked again; sooner when the
// last check could not reach Meilisearch, so it recovers soon after coming back
const RECOVERY_INTERVAL_MS = 60 * 1000;
const RECOVERY_RETRY_MS = 5 * 1000;

/**
 * Says a full build finished, so an index that was wiped or only half built is
 * rebuilt. Kept in the index itself: if the index goes, so does the marker.
 * Channel 0 is never in a search's scope, so it is never a result.
 */
const BUILD_MARKER_ID = 0;

const MESSAGE_ATTRIBUTES = ["id", "channelId", "createdBy", "createdAt", "updatedAt", "content"];

/** documents for a page of message rows, with the server and attachment facts the rows lack */
async function toDocuments(rows: any[]): Promise<MessageSearchDocument[]> {
  if (rows.length === 0) return [];
  const messageIds = rows.map((row) => row.id);
  const channelIds = [...new Set(rows.map((row) => row.channelId))];

  const [channels, media] = await Promise.all([
    Channel.findAll({ where: { id: channelIds }, attributes: ["id", "serverId"] }),
    MessageMedia.findAll({ where: { messageId: messageIds }, attributes: ["messageId"] }),
  ]);
  const serverByChannel = new Map<number, number | null>(channels.map((channel) => [channel.id, channel.serverId]));
  const withMedia = new Set<number>(media.map((link) => link.messageId));

  return rows.map((row) =>
    toMessageSearchDocument({
      id: row.id,
      channelId: row.channelId,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      content: row.content,
      serverId: serverByChannel.get(row.channelId) ?? null,
      hasMedia: withMedia.has(row.id),
    }),
  );
}

/**
 * Keeps the message search index in step with the database.
 *
 * Writes go through as messages change, in the background. Anything those miss
 * (Meilisearch was down, a race with a rebuild) is caught by `reconcile`, run
 * from the cron worker: changed rows by `updatedAt`, and `prune` for rows that
 * are gone. The index can always be thrown away and rebuilt from here.
 */
export default class MessageSearchIndexService {
  /** index these messages as they now are */
  static indexMessages(messageIds: number[]): void {
    if (messageIds.length === 0) return;
    searchService.write("index messages", async (engine) => {
      const rows = await Message.findAll({ where: { id: messageIds }, attributes: MESSAGE_ATTRIBUTES, raw: true });
      await engine.upsert(await toDocuments(rows));
      // a message deleted before this ran should not come back
      const found = new Set(rows.map((row: any) => row.id));
      await engine.remove(messageIds.filter((id) => !found.has(id)));
    });
  }

  static removeMessages(messageIds: number[]): void {
    if (messageIds.length === 0) return;
    searchService.write("remove messages", (engine) => engine.remove(messageIds));
  }

  static removeChannel(channelId: number): void {
    searchService.write("remove channel", (engine) => engine.removeWhere({ channelId }));
  }

  static removeServer(serverId: number): void {
    searchService.write("remove server", (engine) => engine.removeWhere({ serverId }));
  }

  /**
   * Connect in the background and build the index if it was never finished.
   * For process startup: returns at once and never throws.
   */
  static start(): void {
    void searchService
      .connect()
      .then(() => this.ensureBuilt())
      .catch((error) => appLogger.error("[search] startup build failed", String(error)));
  }

  private static nextRecoveryAt = 0;

  /**
   * After a search failed: put the index's settings back and rebuild it if it
   * was lost. Meilisearch restarted without its data recreates the index on
   * the next write, without the settings filtering needs. At most once a minute.
   */
  static recover(): void {
    if (Date.now() < this.nextRecoveryAt) return;
    this.nextRecoveryAt = Date.now() + RECOVERY_RETRY_MS;
    searchService.write("recover index", async () => {
      await this.ensureBuilt();
      this.nextRecoveryAt = Date.now() + RECOVERY_INTERVAL_MS;
    });
  }

  private static async ensureBuilt(): Promise<void> {
    const engine = searchService.engine;
    await engine.ensureIndex();
    if (!(await this.isBuilt(engine))) await this.rebuild();
  }

  private static async isBuilt(engine: SearchEngine): Promise<boolean> {
    return (await engine.listIds(BUILD_MARKER_ID, BUILD_MARKER_ID + 1)).length > 0;
  }

  /** run `pass` holding the index lock; skipped, returning false, when another process holds it */
  private static async withLock(pass: (keepAlive: () => Promise<void>) => Promise<void>): Promise<boolean> {
    const token = randomUUID();
    if (!(await redisStorage.searchIndex.claimLock(INDEX_NAME, token, LOCK_SECONDS))) {
      appLogger.info("[search] another process is updating the index, skipping");
      return false;
    }
    try {
      await pass(async () => {
        if (!(await redisStorage.searchIndex.extendLock(INDEX_NAME, token, LOCK_SECONDS))) {
          throw new Error("search index lock lost");
        }
      });
      return true;
    } finally {
      await redisStorage.searchIndex.releaseLock(INDEX_NAME, token);
    }
  }

  /** index every message, then drop what no longer exists */
  static async rebuild(): Promise<boolean> {
    const engine = searchService.engine;
    return this.withLock(async (keepAlive) => {
      const startedAt = Date.now();
      appLogger.info("[search] building the message index");

      let indexed = 0;
      for (let lastId = 0; ;) {
        const rows = await Message.findAll({
          where: { id: { [Op.gt]: lastId } },
          attributes: MESSAGE_ATTRIBUTES,
          order: [["id", "ASC"]],
          limit: BATCH_SIZE,
          raw: true,
        });
        if (rows.length === 0) break;
        await engine.upsert(await toDocuments(rows));
        indexed += rows.length;
        lastId = rows[rows.length - 1].id;
        await keepAlive();
      }

      await this.pruneUnlocked(engine, keepAlive);
      await engine.upsert([
        {
          id: BUILD_MARKER_ID,
          channelId: 0,
          serverId: 0,
          authorId: 0,
          createdAt: startedAt,
          content: "",
          hasMedia: false,
        },
      ]);
      await engine.idle();
      // edits made while this ran may have been overwritten by an older read; the next pass re-reads them
      await redisStorage.searchIndex.setWatermark(INDEX_NAME, startedAt);
      // the count the index reports, not what was sent: a rejected write would otherwise go unnoticed
      appLogger.info(`[search] message index built: ${indexed} messages, ${(await engine.count()) - 1} indexed`);
    });
  }

  /**
   * Index what changed since the last pass, and with `prune`, drop what was
   * deleted. Builds from scratch when the index was never finished or the
   * watermark is gone.
   */
  static async reconcile({ prune = false }: { prune?: boolean } = {}): Promise<void> {
    const engine = searchService.engine;
    // settings may be gone if Meilisearch lost its data while this process ran
    await engine.ensureIndex();
    const watermark = await redisStorage.searchIndex.getWatermark(INDEX_NAME);
    if (watermark === null || !(await this.isBuilt(engine))) {
      await this.rebuild();
      return;
    }

    await this.withLock(async (keepAlive) => {
      const startedAt = Date.now();
      let lastAt = new Date(watermark - WATERMARK_OVERLAP_MS);
      let lastId = 0;
      let indexed = 0;

      for (;;) {
        const rows = await Message.findAll({
          where: {
            [Op.or]: [{ updatedAt: { [Op.gt]: lastAt } }, { updatedAt: lastAt, id: { [Op.gt]: lastId } }],
          },
          attributes: MESSAGE_ATTRIBUTES,
          order: [
            ["updatedAt", "ASC"],
            ["id", "ASC"],
          ],
          limit: BATCH_SIZE,
          raw: true,
        });
        if (rows.length === 0) break;
        await engine.upsert(await toDocuments(rows));
        indexed += rows.length;
        const last = rows[rows.length - 1];
        lastAt = new Date(last.updatedAt);
        lastId = last.id;
        await keepAlive();
      }

      if (prune) await this.pruneUnlocked(engine, keepAlive);
      await engine.idle();
      await redisStorage.searchIndex.setWatermark(INDEX_NAME, startedAt);
      if (indexed > 0) appLogger.info(`[search] reconciled ${indexed} changed messages`);
    });
  }

  /** remove indexed messages that no longer exist, a range of ids at a time */
  private static async pruneUnlocked(engine: SearchEngine, keepAlive: () => Promise<void>): Promise<void> {
    const highest = Math.max((await Message.max("id")) ?? 0, await engine.maxId());
    let removed = 0;

    // from 1: the build marker is not a message
    for (let from = BUILD_MARKER_ID + 1; from <= highest; from += PRUNE_RANGE) {
      const to = from + PRUNE_RANGE;
      const indexed = await engine.listIds(from, to);
      if (indexed.length === 0) continue;

      const rows = await Message.findAll({
        where: { id: { [Op.gte]: from, [Op.lt]: to } },
        attributes: ["id"],
        raw: true,
      });
      const existing = new Set(rows.map((row: any) => row.id));
      const orphans = indexed.filter((id) => !existing.has(id));
      await engine.remove(orphans);
      removed += orphans.length;
      await keepAlive();
    }

    if (removed > 0) appLogger.info(`[search] pruned ${removed} deleted messages from the index`);
  }
}
