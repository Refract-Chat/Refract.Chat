import { IMessageReference } from "@refract-chat/sdk";
import { Op } from "sequelize";

import database from "../../models";
const { Message, User, Channel, MessageMedia } = database;

// a preview only has to hint at the message, and a long one would bloat every
// page of the channel it appears in
const PREVIEW_LENGTH = 180;

function truncate(content: string): string {
  const normalized = (content ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length <= PREVIEW_LENGTH) return normalized;
  return `${normalized.slice(0, PREVIEW_LENGTH - 1)}…`;
}

/** A reference to a message that no longer exists. */
function unavailableReference(channelId: number | null, channelName: string | null): IMessageReference {
  return {
    id: null,
    channelId,
    channelName,
    author: null,
    content: "",
    hasAttachments: false,
    unavailable: true,
  };
}

export default class MessageReferenceService {
  /**
   * Resolve the messages referenced by a page of messages, keyed by id.
   *
   * One query for every reply target and forward source on the page, rather
   * than one per message - a channel of replies would otherwise be N+1.
   */
  static async resolveMany(messageIds: number[]): Promise<Record<number, IMessageReference>> {
    const unique = Array.from(new Set(messageIds.filter((id) => Number.isInteger(id) && id > 0)));
    if (unique.length === 0) return {};

    const rows = await Message.findAll({
      where: { id: { [Op.in]: unique } },
      attributes: ["id", "channelId", "content", "createdBy"],
      include: [
        {
          model: User,
          as: "author",
          attributes: ["id", "guid", "username", "displayName", "isBot"],
          required: false,
        },
        {
          model: Channel,
          as: "channel",
          attributes: ["id", "name"],
          required: false,
        },
      ],
    });

    // which of them carry attachments, so a preview can say "sent an image"
    const withMedia = await MessageMedia.findAll({
      where: { messageId: { [Op.in]: unique } },
      attributes: ["messageId"],
      group: ["messageId"],
    });
    const attachmentIds = new Set<number>(withMedia.map((row: any) => Number(row.messageId)));

    const byId: Record<number, IMessageReference> = {};

    for (const row of rows) {
      const plain = typeof row.toJSON === "function" ? row.toJSON() : row;

      byId[plain.id] = {
        id: plain.id,
        channelId: plain.channelId,
        channelName: plain.channel?.name ?? null,
        author: plain.author
          ? {
              id: plain.author.id,
              guid: plain.author.guid,
              username: plain.author.username,
              displayName: plain.author.displayName,
              isBot: !!plain.author.isBot,
              icon: null,
              banner: null,
              createdAt: "",
              updatedAt: "",
            }
          : null,
        content: truncate(plain.content),
        hasAttachments: attachmentIds.has(plain.id),
        unavailable: false,
      };
    }

    return byId;
  }

  /**
   * Fold `replyTo` and `forwardedFrom` into a page of messages.
   *
   * A reference that no longer resolves becomes an `unavailable` placeholder
   * instead of disappearing, so a reply to a deleted message still reads as a
   * reply.
   */
  static async attachToMessages(
    messages: any[],
    // whoever reads them deleted this channel's history for themselves at clearedAt
    deleted?: { channelId: number; clearedAt: Date | null },
  ): Promise<any[]> {
    if (!Array.isArray(messages) || messages.length === 0) return messages;

    const referencedIds: number[] = [];
    messages.forEach((message) => {
      if (message.replyToMessageId) referencedIds.push(Number(message.replyToMessageId));
      if (message.forwardedFromMessageId) referencedIds.push(Number(message.forwardedFromMessageId));
    });

    if (referencedIds.length === 0) return messages;

    const resolved = await this.resolveMany(referencedIds);

    // a reply to something they deleted quotes nothing of it
    if (deleted?.clearedAt) {
      const gone = await Message.findAll({
        where: {
          id: { [Op.in]: Array.from(new Set(referencedIds)) },
          channelId: deleted.channelId,
          createdAt: { [Op.lte]: deleted.clearedAt },
        },
        attributes: ["id"],
      });
      gone.forEach((row: any) => delete resolved[Number(row.id)]);
    }

    return messages.map((message) => {
      const next = { ...message };

      if (message.replyToMessageId) {
        next.replyTo = resolved[Number(message.replyToMessageId)] ?? unavailableReference(null, null);
      }

      if (message.forwardedFromMessageId) {
        const source = resolved[Number(message.forwardedFromMessageId)];
        next.forwardedFrom = source
          ? {
              ...source,
              // The destination may be visible to people outside the source
              // channel. A forward shares a copy, never future private edits.
              content: truncate(message.content),
              hasAttachments: Array.isArray(message.media) && message.media.length > 0,
            }
          : unavailableReference(message.forwardedFromChannelId ?? null, null);
      }

      return next;
    });
  }

  /** Resolve a single reference, for the response to sending one message. */
  static async attachToMessage(message: any): Promise<any> {
    const [withReferences] = await this.attachToMessages([message]);
    return withReferences ?? message;
  }
}
