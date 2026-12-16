import {
  CUSTOM_EMOJI_NAME_PATTERN,
  ICustomEmoji,
  INSTANCE_WIDE_EMOJI_SCOPE,
  MediaType,
  SocketEventType,
} from "@refract-chat/sdk";
import { Op, Transaction } from "sequelize";

import { transformCustomEmoji } from "../lib/customEmoji";
import { generateGuid } from "../lib/utils";
import { runTransaction } from "../lib/transaction";
import MediaService from "./media";
import { ApplicationError } from "../lib/applicationError";
import SocketService from "./socket";

import database from "../../models";
const { CustomEmoji, Media, MessageReaction, Server } = database;

const MEDIA_INCLUDE = {
  model: Media,
  as: "mediaObject",
  attributes: ["id", "guid", "mediaType", "mediaSize", "storageUrl", "fileName", "extension", "createdAt"],
};

export default class CustomEmojiService {
  static isValidName(name: unknown): name is string {
    return typeof name === "string" && CUSTOM_EMOJI_NAME_PATTERN.test(name);
  }

  /**
   * Emoji visible to a member of `serverId`.
   *
   * Today every emoji is instance-wide (serverId 0). Once per-server packs are
   * enabled this widens to "instance-wide plus this server's own", which is why
   * callers pass a scope even while only one exists.
   */
  static async listVisible(serverId: number = INSTANCE_WIDE_EMOJI_SCOPE): Promise<ICustomEmoji[]> {
    const scopes =
      serverId === INSTANCE_WIDE_EMOJI_SCOPE ? [INSTANCE_WIDE_EMOJI_SCOPE] : [INSTANCE_WIDE_EMOJI_SCOPE, serverId];

    const rows = await CustomEmoji.findAll({
      where: { serverId: { [Op.in]: scopes } },
      include: [MEDIA_INCLUDE],
      order: [["name", "ASC"]],
    });

    return rows.map(transformCustomEmoji);
  }

  static async getById(emojiId: number): Promise<ICustomEmoji | null> {
    const row = await CustomEmoji.findByPk(emojiId, { include: [MEDIA_INCLUDE] });
    return row ? transformCustomEmoji(row) : null;
  }

  static async getByName(name: string, serverId: number = INSTANCE_WIDE_EMOJI_SCOPE): Promise<ICustomEmoji | null> {
    const row = await CustomEmoji.findOne({ where: { name, serverId }, include: [MEDIA_INCLUDE] });
    return row ? transformCustomEmoji(row) : null;
  }

  /**
   * Register an already-uploaded media item as a custom emoji.
   *
   * The media is linked here so the usual pending-media sweep cannot reclaim an
   * image an emoji depends on.
   */
  static async create(payload: {
    name: string;
    mediaId: number;
    createdBy: number;
    serverId?: number;
    packId?: number | null;
  }): Promise<ICustomEmoji> {
    if (!this.isValidName(payload.name)) {
      throw new Error("Invalid emoji name");
    }

    // Also validate uploads created before the current cap was introduced.
    const media = await Media.findOne({
      where: {
        id: payload.mediaId,
        createdBy: payload.createdBy,
        mediaType: MediaType.CUSTOM_EMOJI,
        status: "pending",
      },
    });
    if (!media) throw new ApplicationError("invalid_parameters", "Choose an unclaimed emoji upload that you own.");
    await MediaService.validateFileSize(MediaType.CUSTOM_EMOJI, media.mediaSize);

    const serverId = payload.serverId ?? INSTANCE_WIDE_EMOJI_SCOPE;

    const existing = await CustomEmoji.findOne({ where: { name: payload.name, serverId } });
    if (existing) {
      throw new Error("Emoji name already in use");
    }

    const created = await runTransaction(async (transaction) => {
      if (
        serverId !== INSTANCE_WIDE_EMOJI_SCOPE &&
        !(await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE }))
      )
        throw new ApplicationError("server_not_found", "That server no longer exists.", 404);
      // Claim the upload atomically so concurrent requests cannot give two
      // emoji the same file, which deleting either one would then remove.
      const [claimed] = await Media.update(
        { status: "linked" },
        { where: { id: media.id, status: "pending" }, transaction },
      );
      if (!claimed) throw new ApplicationError("invalid_parameters", "Choose an unclaimed emoji upload that you own.");
      return CustomEmoji.create(
        {
          guid: generateGuid("emoji"),
          name: payload.name,
          serverId,
          packId: payload.packId ?? null,
          mediaId: payload.mediaId,
          createdBy: payload.createdBy,
        },
        { transaction },
      );
    });

    const withMedia = await CustomEmoji.findByPk(created.id, { include: [MEDIA_INCLUDE] });
    return transformCustomEmoji(withMedia);
  }

  static async rename(emojiId: number, name: string): Promise<ICustomEmoji | null> {
    if (!this.isValidName(name)) {
      throw new Error("Invalid emoji name");
    }

    const row = await CustomEmoji.findByPk(emojiId);
    if (!row) return null;

    const updated = await runTransaction(async (transaction) => {
      if (
        row.serverId !== INSTANCE_WIDE_EMOJI_SCOPE &&
        !(await Server.findByPk(row.serverId, { transaction, lock: transaction.LOCK.UPDATE }))
      )
        throw new ApplicationError("server_not_found", "That server no longer exists.", 404);
      const current = await CustomEmoji.findByPk(emojiId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current) return false;
      const clash = await CustomEmoji.findOne({
        where: { name, serverId: current.serverId, id: { [Op.ne]: emojiId } },
        transaction,
      });
      if (clash) throw new Error("Emoji name already in use");
      await current.update({ name }, { transaction });
      return true;
    });
    if (!updated) return null;

    const withMedia = await CustomEmoji.findByPk(emojiId, { include: [MEDIA_INCLUDE] });
    return transformCustomEmoji(withMedia);
  }

  static async remove(emojiId: number): Promise<boolean> {
    const removed = await this.removeWhere({ id: emojiId });
    return removed > 0;
  }

  /**
   * Delete emoji along with their reactions and image files.
   *
   * The migrated schema has no foreign keys here, so nothing cascades: rows
   * left behind kept their names taken (a re-import skipped them as "already
   * present") and their images stayed in storage. `alsoInTransaction` lets a
   * caller such as pack deletion commit its own row in the same transaction.
   */
  static async removeWhere(
    where: Record<string, unknown>,
    alsoInTransaction?: (transaction: Transaction) => Promise<unknown>,
  ): Promise<number> {
    const { removed, mediaIds, removedReactions } = await runTransaction(async (transaction) => {
      const rows = await CustomEmoji.findAll({
        where,
        attributes: ["id", "mediaId"],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const emojiIds = rows.map((row: any) => row.id);
      let mediaIds = rows.map((row: any) => row.mediaId);
      const removedReactions = emojiIds.length
        ? await MessageReaction.findAll({
            where: { customEmojiId: { [Op.in]: emojiIds } },
            transaction,
          })
        : [];

      if (emojiIds.length > 0) {
        await MessageReaction.destroy({ where: { customEmojiId: { [Op.in]: emojiIds } }, transaction });
        await CustomEmoji.destroy({ where: { id: { [Op.in]: emojiIds } }, transaction });
        // Older concurrent uploads may already share a file. Keep it until
        // the last emoji referencing it has been removed.
        const remaining = await CustomEmoji.findAll({
          where: { mediaId: mediaIds },
          attributes: ["mediaId"],
          transaction,
        });
        const shared = new Set(remaining.map((row: any) => row.mediaId));
        mediaIds = mediaIds.filter((id: number) => !shared.has(id));
        await MediaService.markMedia(mediaIds, "removed", transaction);
      }
      await alsoInTransaction?.(transaction);

      return { removed: emojiIds.length, mediaIds, removedReactions };
    });

    await MediaService.purgeRemoved(mediaIds);
    for (const row of removedReactions)
      await SocketService.emitToChannel(row.channelId, SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED, {
        channelId: row.channelId,
        messageId: row.messageId,
        userId: row.createdBy,
        emojiKey: row.emojiKey,
      });
    return removed;
  }
}
