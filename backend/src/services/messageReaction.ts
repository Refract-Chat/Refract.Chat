import { IMessageReaction, buildCustomEmojiKey } from "@refract-chat/sdk";
export { buildCustomEmojiKey, parseCustomEmojiKey } from "@refract-chat/sdk";
import { Op } from "sequelize";

import { transformCustomEmoji } from "../lib/customEmoji";

import database from "../../models";
const { MessageReaction, CustomEmoji, Media, User } = database;

export { isPlausibleUnicodeEmoji } from "../lib/reactionEmoji";

const CUSTOM_EMOJI_INCLUDE = {
  model: CustomEmoji,
  as: "customEmoji",
  required: false,
  include: [
    {
      model: Media,
      as: "mediaObject",
      attributes: ["id", "guid", "mediaType", "mediaSize", "storageUrl", "fileName", "extension", "createdAt"],
    },
  ],
};

export default class MessageReactionService {
  /**
   * Aggregate reactions for a set of messages into the per-message bar clients
   * render, keyed by message id.
   *
   * Done in one query for the whole page rather than per message, because the
   * message list loads 50 at a time.
   */
  static async listForMessages(messageIds: number[], viewerId: number): Promise<Record<number, IMessageReaction[]>> {
    if (messageIds.length === 0) return {};

    const rows = await MessageReaction.findAll({
      where: { messageId: { [Op.in]: messageIds } },
      include: [CUSTOM_EMOJI_INCLUDE, { model: User, as: "author", attributes: ["id", "username"] }],
      order: [
        ["messageId", "ASC"],
        ["createdAt", "ASC"],
      ],
    });

    const byMessage: Record<number, IMessageReaction[]> = {};
    // first-seen order per message is insertion order, so the bar stays stable
    const indexByKey = new Map<string, IMessageReaction>();

    for (const row of rows) {
      const plain = typeof row.toJSON === "function" ? row.toJSON() : row;
      const bucketKey = `${plain.messageId}:${plain.emojiKey}`;

      let entry = indexByKey.get(bucketKey);
      if (!entry) {
        entry = {
          emojiKey: plain.emojiKey,
          emoji: plain.emoji ?? null,
          customEmoji: plain.customEmoji ? transformCustomEmoji(plain.customEmoji) : null,
          count: 0,
          me: false,
          users: [],
        };
        indexByKey.set(bucketKey, entry);

        if (!byMessage[plain.messageId]) byMessage[plain.messageId] = [];
        byMessage[plain.messageId].push(entry);
      }

      entry.count += 1;
      if (plain.author) {
        entry.users.push({ id: Number(plain.author.id), username: plain.author.username });
      }
      if (Number(plain.createdBy) === Number(viewerId)) {
        entry.me = true;
      }
    }

    return byMessage;
  }

  static async listForMessage(messageId: number, viewerId: number): Promise<IMessageReaction[]> {
    const byMessage = await this.listForMessages([messageId], viewerId);
    return byMessage[messageId] ?? [];
  }

  /**
   * Add a reaction. Idempotent: reacting twice with the same emoji is a no-op
   * rather than an error, which matches what a double click should do.
   */
  static async add(payload: {
    messageId: number;
    channelId: number;
    userId: number;
    emoji?: string | null;
    customEmojiId?: number | null;
  }): Promise<{ created: boolean; emojiKey: string }> {
    const emojiKey = payload.customEmojiId ? buildCustomEmojiKey(payload.customEmojiId) : (payload.emoji as string);

    const [, created] = await MessageReaction.findOrCreate({
      where: {
        messageId: payload.messageId,
        createdBy: payload.userId,
        emojiKey,
      },
      defaults: {
        messageId: payload.messageId,
        channelId: payload.channelId,
        createdBy: payload.userId,
        emojiKey,
        emoji: payload.customEmojiId ? null : (payload.emoji ?? null),
        customEmojiId: payload.customEmojiId ?? null,
      },
    });

    return { created, emojiKey };
  }

  /** Remove the requesting user's own reaction. Returns false if it was not there. */
  static async remove(payload: { messageId: number; userId: number; emojiKey: string }): Promise<boolean> {
    const removed = await MessageReaction.destroy({
      where: {
        messageId: payload.messageId,
        createdBy: payload.userId,
        emojiKey: payload.emojiKey,
      },
    });

    return removed > 0;
  }
}
