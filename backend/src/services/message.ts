import database from "../../models";
import { USER_AUTHOR_FEDERATED_ATTRIBUTES } from "../lib/userAttributes";
import { applyFederationFields } from "../lib/federationFields";
const { Message, MessageMedia, User, Media, Channel, ChannelPin, sequelize } = database;

import { transformMediaObject } from "../lib/media";
import { generateGuid, toEpochMs } from "../lib/utils";
import ChannelMemberService from "./channelMember";
import MediaService from "./media";
import MentionService from "./mention";
import MessageCleanupService from "./messageCleanup";
import PollService from "./poll";
import { Op, type Transaction } from "sequelize";
import MessageSearchIndexService from "./messageSearchIndex";
import { ChannelType, MESSAGE_PAGE_SIZE, type IPollInput } from "@refract-chat/sdk";
import { runTransaction } from "../lib/transaction";

type CreateMessageInput = {
  /** named by the writer's own instance, for a message from elsewhere; otherwise minted here */
  guid?: string;
  channelId: number;
  createdBy: number;
  content: string;
  mediaIds?: number[];
  replyToMessageId?: number | null;
  forwardedFromMessageId?: number | null;
  forwardedFromChannelId?: number | null;
  isUrgent?: boolean;
  // a server invite the message carries
  inviteServerId?: number | null;
  inviteStatus?: string | null;
  inviteData?: string | null;
  // a poll the message carries; `content` is then its fallback text
  poll?: IPollInput;
};

// normalize message timestamps to milliseconds for consistency with pagination
function normalizeMessageTimestamps(message: any) {
  return {
    ...message,
    createdAt: toEpochMs(message.createdAt),
    updatedAt: toEpochMs(message.updatedAt),
  };
}

function applyAuthorIconMedia(author: any): void {
  if (!author) return;
  applyFederationFields(author);
  author.icon = author.iconMedia ? transformMediaObject(author.iconMedia) : null;
  delete author.iconMedia;
}

export default class MessageService {
  static async getById(messageId: number) {
    return Message.findByPk(messageId);
  }

  /**
   * A message as someone reading `channelId` may have it: null when it is in
   * another channel, or was said before they deleted the conversation for
   * themselves. Requests about a single message go through here, so a deleted
   * history cannot be reached by its message IDs.
   */
  static async getVisibleInChannel(messageId: number, channelId: number, viewerId: number) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return null;
    const message = await MessageService.getById(messageId);
    if (!message || message.channelId !== channelId) return null;
    const clearedAt = await ChannelMemberService.getClearedAt(channelId, viewerId);
    return ChannelMemberService.isCleared(clearedAt, message.createdAt) ? null : message;
  }

  static async getByIdWithAuthor(messageId: number) {
    const message = await Message.findByPk(messageId, {
      include: [
        {
          model: User,
          as: "author",
          attributes: USER_AUTHOR_FEDERATED_ATTRIBUTES,
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
        {
          model: Media,
          as: "media",
          attributes: [
            "id",
            "guid",
            "mediaType",
            "mediaSize",
            "fileName",
            "extension",
            "storageUrl",
            "createdAt",
            "updatedAt",
          ],
        },
      ],
    });

    if (!message) return null;

    const messageObj = message.toJSON();

    applyAuthorIconMedia(messageObj.author);

    // transform message media
    if (messageObj.media && Array.isArray(messageObj.media)) {
      messageObj.media = messageObj.media.map(transformMediaObject);
    }

    // this is what goes out live, and a client holds only the open server's
    // channels: it needs telling which server's notification settings apply
    const channel = await Channel.findByPk(messageObj.channelId, { attributes: ["serverId"] });
    messageObj.serverId = channel?.serverId ?? null;

    return normalizeMessageTimestamps(messageObj);
  }

  /**
   * Hydrate a set of message ids with their authors, newest first.
   *
   * The order the ids arrive in is not preserved - callers that care sort the
   * result, and every caller so far wants them newest first anyway.
   */
  static async listByIdsWithAuthor(messageIds: number[]) {
    if (messageIds.length === 0) return [];

    const messages = await Message.findAll({
      where: { id: { [Op.in]: messageIds } },
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
      include: [
        {
          model: User,
          as: "author",
          attributes: USER_AUTHOR_FEDERATED_ATTRIBUTES,
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    return messages.map((message) => {
      const messageObj = message.toJSON();
      applyAuthorIconMedia(messageObj.author);
      return normalizeMessageTimestamps(messageObj);
    });
  }

  static async listAll() {
    return Message.findAll();
  }

  static async listByChannel(
    channelId: number,
    limit = MESSAGE_PAGE_SIZE,
    beforeTimestamp?: number,
    afterTimestamp?: number,
    sortOrder: "ASC" | "DESC" = "DESC",
    // the reader deleted the conversation for themselves then: nothing up to it is theirs
    clearedAt?: Date | null,
    // the id of the message each timestamp is from, so the page continues past it in
    // (createdAt, id) order: messages sharing its millisecond are neither skipped nor repeated
    cursorIds: { beforeId?: number; afterId?: number } = {},
  ) {
    // enforce max page size
    const validatedLimit = Math.min(limit, MESSAGE_PAGE_SIZE);
    let { beforeId, afterId } = cursorIds;

    if (clearedAt && (!afterTimestamp || new Date(clearedAt).getTime() >= afterTimestamp)) {
      afterTimestamp = new Date(clearedAt).getTime();
      // the bound is now the clearing, not a message
      afterId = undefined;
    }

    const bounds: any[] = [];
    if (beforeTimestamp) {
      const at = new Date(beforeTimestamp);
      bounds.push(
        beforeId
          ? { [Op.or]: [{ createdAt: { [Op.lt]: at } }, { createdAt: at, id: { [Op.lt]: beforeId } }] }
          : { createdAt: { [Op.lt]: at } },
      );
    }
    if (afterTimestamp) {
      const at = new Date(afterTimestamp);
      bounds.push(
        afterId
          ? { [Op.or]: [{ createdAt: { [Op.gt]: at } }, { createdAt: at, id: { [Op.gt]: afterId } }] }
          : { createdAt: { [Op.gt]: at } },
      );
    }
    const where: any = bounds.length > 0 ? { channelId, [Op.and]: bounds } : { channelId };

    const queryOptions: any = {
      where,
      order: [
        ["createdAt", sortOrder],
        ["id", sortOrder],
      ],
      limit: validatedLimit,
      include: [
        {
          model: User,
          as: "author",
          attributes: USER_AUTHOR_FEDERATED_ATTRIBUTES,
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
        {
          model: Media,
          as: "media",
          attributes: [
            "id",
            "guid",
            "mediaType",
            "mediaSize",
            "fileName",
            "extension",
            "storageUrl",
            "createdAt",
            "updatedAt",
          ],
        },
      ],
    };

    const messages = await Message.findAll(queryOptions);

    const items = messages.map((message) => {
      const messageObj = message.toJSON();

      applyAuthorIconMedia(messageObj.author);

      // transform message media
      if (messageObj.media && Array.isArray(messageObj.media)) {
        messageObj.media = messageObj.media.map(transformMediaObject);
      }

      return normalizeMessageTimestamps(messageObj);
    });

    // calculate timestamp boundaries
    const timestamps = items.map((m) => m.createdAt).filter((ts): ts is number => typeof ts === "number");
    const newestTimestamp = timestamps.length > 0 ? Math.max(...timestamps) : 0;
    const oldestTimestamp = timestamps.length > 0 ? Math.min(...timestamps) : 0;

    return {
      items,
      newestTimestamp,
      oldestTimestamp,
    };
  }

  static async create(payload: CreateMessageInput) {
    if (!Number.isSafeInteger(payload.createdBy) || payload.createdBy <= 0) {
      throw new Error("new messages require a user author");
    }
    return this.persistMessage({ ...payload, systemType: undefined });
  }

  /** Server events share history and unread handling, but cannot be posted in private conversations. */
  static async createServerEvent(
    payload: { channelId: number; systemType: "member_joined" | "calendar_event_reminder"; content: string },
    transaction?: Transaction,
  ) {
    if (payload.systemType !== "member_joined" && payload.systemType !== "calendar_event_reminder")
      throw new Error("unsupported server event");
    const channel = await Channel.findOne({
      where: {
        id: payload.channelId,
        serverId: { [Op.ne]: null },
        type: ChannelType.SERVER_TEXT,
        instanceId: null,
      },
      attributes: ["id"],
      transaction,
    });
    if (!channel) {
      throw new Error("server events require a local server text channel");
    }
    return this.persistMessage(
      {
        channelId: channel.id,
        createdBy: null,
        systemType: payload.systemType,
        content: payload.content,
      },
      transaction,
    );
  }

  private static async persistMessage(
    payload: Omit<CreateMessageInput, "createdBy"> & {
      createdBy: number | null;
      systemType?: "member_joined" | "calendar_event_reminder";
    },
    transaction?: Transaction,
  ) {
    const mentions = MentionService.toColumns(
      // Calendar entries keep readable mention tokens, but the private reminder
      // owns every alert, mention badges included.
      payload.systemType === "calendar_event_reminder"
        ? { userIds: [], directUserIds: [], roleUserIds: [], everyone: false }
        : await MentionService.resolveAudience(payload.channelId, payload.content, payload.createdBy ?? undefined),
    );
    const persist = async (transaction: Transaction) => {
      const createdMessage = await Message.create(
        {
          guid: payload.guid ?? generateGuid("message"),
          channelId: payload.channelId,
          createdBy: payload.createdBy,
          systemType: payload.systemType ?? null,
          content: payload.content,
          ...mentions,
          isEdited: false,
          isUrgent: payload.isUrgent ?? false,
          replyToMessageId: payload.replyToMessageId ?? null,
          forwardedFromMessageId: payload.forwardedFromMessageId ?? null,
          forwardedFromChannelId: payload.forwardedFromChannelId ?? null,
          inviteServerId: payload.inviteServerId ?? null,
          inviteStatus: payload.inviteStatus ?? null,
          inviteData: payload.inviteData ?? null,
        },
        { transaction },
      );

      if (payload.mediaIds && payload.mediaIds.length > 0) {
        await MessageMedia.bulkCreate(
          payload.mediaIds.map((mediaId) => ({
            messageId: createdMessage.id,
            mediaId,
          })),
          { transaction },
        );
        // mark media as linked within the same transaction. a forward points at
        // media that is already linked, which this leaves untouched.
        await MediaService.markMedia(payload.mediaIds, "linked", transaction);
      }

      // a direct message someone hid comes back to their list with this message
      await ChannelMemberService.showToAll(payload.channelId, transaction);

      if (payload.poll) {
        await PollService.create(
          {
            messageId: createdMessage.id,
            channelId: payload.channelId,
            createdBy: payload.createdBy!,
            input: payload.poll,
          },
          transaction,
        );
      }

      return createdMessage;
    };

    const message = transaction ? await persist(transaction) : await sequelize.transaction(persist);
    // Calendar delivery and its durable deduplication marker commit together.
    if (transaction) transaction.afterCommit(() => MessageSearchIndexService.indexMessages([message.id]));
    else MessageSearchIndexService.indexMessages([message.id]);
    return message;
  }

  /** What CHANNEL_MESSAGE_UPDATED carries for an edited message. */
  static updatedEvent(updated: any) {
    return {
      messageId: updated.id,
      content: updated.content,
      mentionUserIds: updated.mentionUserIds,
      mentionDirectUserIds: updated.mentionDirectUserIds,
      mentionRoleUserIds: updated.mentionRoleUserIds,
      mentionEveryone: updated.mentionEveryone,
      isEdited: updated.isEdited,
      editedAt: typeof updated.updatedAt === "string" ? new Date(updated.updatedAt).getTime() : updated.updatedAt,
    };
  }

  static async update(messageId: number, changes: Partial<any>) {
    const message = await Message.findByPk(messageId);
    if (!message) return null;
    if (typeof changes.content === "string") {
      Object.assign(
        changes,
        MentionService.toColumns(
          await MentionService.resolveAudience(message.channelId, changes.content, message.createdBy),
        ),
      );
    }
    await message.update(changes);
    if (typeof changes.content === "string") MessageSearchIndexService.indexMessages([messageId]);
    return message;
  }

  static async delete(messageId: number) {
    const ServerInviteService = require("./serverInvite").default as typeof import("./serverInvite").default;
    await ServerInviteService.forgetMessage(messageId);
    const deleted = await runTransaction(async (transaction) => {
      const message = await Message.findByPk(messageId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!message) return false;

      // A forward can still use these files. Only queue unshared attachments,
      // and commit that queue together with the message's deletion.
      const orphaned = await MessageCleanupService.orphanedAttachmentIds([messageId], transaction);
      await PollService.deleteForMessage(messageId, transaction);
      // ChannelPins has no foreign key to cascade through, and a pin without
      // its message crashes every client that lists the channel's pins
      await ChannelPin.destroy({ where: { messageId }, transaction });
      await database.MessageReaction.destroy({ where: { messageId }, transaction });
      const deleted = await Message.destroy({ where: { id: messageId }, transaction });
      if (deleted) await MediaService.markMedia(orphaned, "removed", transaction);
      return deleted > 0;
    });
    // only once the deletion has committed, so a rollback doesn't leave it unsearchable
    if (deleted) MessageSearchIndexService.removeMessages([messageId]);
    return deleted;
  }
}
