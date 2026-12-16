import MessageService from "../services/message";
import ChannelService from "../services/channel";
import ChannelPinService from "../services/channelPin";
import MediaService from "../services/media";

import SocketService from "../services/socket";
import PushService from "../services/push";
import ChannelReadService from "../services/channelRead";
import UserService from "../services/user";
import storage from "../redis/redis";
import { ChannelType, MediaType, SocketEventType, MESSAGE_PAGE_SIZE } from "@refract-chat/sdk";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { toEpochMs } from "../lib/utils";
import ConfigLibrary from "../lib/config";
import MessageReactionService from "../services/messageReaction";
import MessageReferenceService from "../services/messageReference";
import ServerInviteService from "../services/serverInvite";
import PermissionService from "../services/permission";
import PollService from "../services/poll";
import ChannelMemberService from "../services/channelMember";

import { hasChannelPermission, isGuidOfType, parseGifs, type IErrorCode } from "@refract-chat/sdk";

import {
  ISendMessageResponse,
  ISendOrQueueMessageResponse,
  IDiscardQueuedMessageResponse,
  IMessageLocationResponse,
  IEditMessageResponse,
  IDeleteMessageResponse,
  IChannelMessagesResponse,
  ICreatePinResponse,
  IDeletePinResponse,
  IGetChannelPinsResponse,
  IBuzzResponse,
  IPendingUrgentResponse,
} from "@refract-chat/sdk";
import AutoBadgeService from "../services/autoBadge";
import FederationMessages from "../federation/messages";
import FederationEvents from "../federation/events";
import FederationDelivery from "../federation/delivery";
import FederationOutgoing from "../federation/outgoing";
import { appLogger } from "../middleware/logging";
import database from "../../models";

/**
 * Fold the aggregated reaction bar, any replied-to or forwarded-from
 * references, and any server invite or poll a message carries, into a page of
 * messages.
 *
 * One query for the whole page rather than per message - the list loads 50 at
 * a time, and reactions are wanted on every one of them.
 */
async function attachReactions(
  messages: any[],
  viewerId: number,
  deleted?: { channelId: number; clearedAt: Date | null },
): Promise<any[]> {
  if (!Array.isArray(messages) || messages.length === 0) return messages;

  const reactionsByMessage = await MessageReactionService.listForMessages(
    messages.map((message) => message.id),
    viewerId,
  );

  const withReactions = messages.map((message) => ({
    ...message,
    reactions: reactionsByMessage[message.id] ?? [],
  }));

  const withInvites = await ServerInviteService.attachToMessages(
    await MessageReferenceService.attachToMessages(withReactions, deleted),
  );
  return PollService.attachToMessages(withInvites, viewerId);
}

/** Where a message's delivery to other instances stands is for whoever sent it, and instance admins. */
const deliveryShownTo =
  (viewer: { id: number; instanceRole?: string } | undefined) =>
  (message: { createdBy?: number | null }): boolean =>
    viewer?.instanceRole === "ADMIN" || (!!viewer && message.createdBy === viewer.id);

/** What an action shared by the HTTP route and other instances' requests came to. */
export type ActionResult<T> =
  { ok: true; value: T } | { ok: false; code: IErrorCode; message?: string; status?: number };

const refuse = (
  code: IErrorCode,
  message?: string,
  status?: number,
): { ok: false; code: IErrorCode; message?: string; status?: number } => ({
  ok: false,
  code,
  message,
  status,
});

export default class MessageController {
  /**
   * Send a message as `userId`, once the route has checked they can view the
   * channel and send in it. Someone on another instance sending to a channel
   * here comes through this too, so both are held to the same rules.
   */
  /**
   * Send a message. The options are for one written elsewhere, and are never
   * read from a request body: `guid` is the name the writer's instance gave
   * it, and `remoteMediaIds` its files, which that instance holds.
   */
  static async send(
    userId: number,
    userPerms: bigint,
    channelId: number,
    body: any,
    options: {
      guid?: string;
      remoteMediaIds?: number[];
      invitation?: {
        invite: any;
        wire: import("@refract-chat/sdk").IFederatedServerInvite;
        columns: {
          inviteServerId: number;
          inviteStatus: import("@refract-chat/sdk").ServerInviteStatus;
          inviteData: string;
        };
      };
    } = {},
  ): Promise<ActionResult<any>> {
    const { content, mediaIds: mediaIdParams, replyToMessageId: replyToParam, urgent } = body ?? {};

    if (Number.isNaN(channelId)) {
      return refuse("invalid_channel_id");
    }

    // a block between the two people in a direct message closes it both ways, and so
    // does the other person's "Who can message me"
    const refusal = await ChannelService.messagingRefusal(channelId, userId);
    if (refusal) return refuse(refusal, undefined, 403);

    // checked before anything is uploaded or stored, so a refused message costs nothing
    const channel = await ChannelService.getById(channelId);
    const wait = channel ? await ChannelService.slowModeWait(channel, userId, userPerms) : 0;
    if (wait > 0) {
      return refuse("slow_mode", `slow mode is on: wait ${wait}s before sending again`, 429);
    }

    if (body?.medias !== undefined) {
      return refuse("invalid_parameters", "use mediaIds");
    }

    if (content !== undefined && typeof content !== "string") {
      return refuse("invalid_parameters", "content must be a string");
    }

    if (urgent !== undefined && typeof urgent !== "boolean") {
      return refuse("invalid_parameters", "urgent must be a boolean");
    }

    // `/!` is a slash command, so it needs the permission to use them
    if (urgent === true && !hasChannelPermission(userPerms, "use_slash_commands")) {
      return refuse("insufficient_permissions", "you cannot use slash commands here", 403);
    }

    const normalizedContent = typeof content === "string" ? content.trim() : "";
    let mediaIds: number[] = [];

    if (mediaIdParams !== undefined) {
      if (!Array.isArray(mediaIdParams)) {
        return refuse("invalid_parameters", "mediaIds must be an array");
      }

      const maxAttachments = ConfigLibrary.getUploadConfig().maxAttachmentsPerMessage;
      if (mediaIdParams.length > maxAttachments) {
        return refuse("invalid_parameters", `maximum ${maxAttachments} media items allowed`);
      }

      mediaIds = [...new Set(mediaIdParams.map((mediaId) => Number.parseInt(String(mediaId), 10)))];

      if (mediaIds.length > 0 && !hasChannelPermission(userPerms, "upload_files")) {
        return refuse("insufficient_permissions", undefined, 403);
      }

      if (mediaIds.some((mediaId) => Number.isNaN(mediaId) || mediaId <= 0)) {
        return refuse("invalid_parameters", "invalid media ids");
      }

      const ownedMedia = await MediaService.getOwnedMediaByIds(
        mediaIds,
        userId,
        MediaType.MESSAGE_ATTACHMENT,
        "pending",
      );
      if (ownedMedia.length !== mediaIds.length) {
        return refuse("invalid_parameters", "invalid media ids");
      }
      if (ownedMedia.some((media) => media.botChannelId != null && media.botChannelId !== channelId)) {
        return refuse("insufficient_permissions", "Bot uploads belong to the channel they were uploaded for.", 403);
      }
    }

    if (options.remoteMediaIds?.length) {
      const maxAttachments = ConfigLibrary.getUploadConfig().maxAttachmentsPerMessage;
      if (options.remoteMediaIds.length > maxAttachments) {
        return refuse("invalid_parameters", `maximum ${maxAttachments} media items allowed`);
      }
      if (!hasChannelPermission(userPerms, "upload_files")) return refuse("insufficient_permissions", undefined, 403);
      mediaIds = options.remoteMediaIds;
    }

    if (!normalizedContent && mediaIds.length === 0) {
      return refuse("content_required");
    }

    // a reply may only point at a message in the same channel, otherwise it
    // would leak the existence of messages the sender cannot see
    let replyToMessageId: number | null = null;
    if (replyToParam !== undefined && replyToParam !== null) {
      const parsedReplyTo = Number.parseInt(String(replyToParam), 10);
      if (!Number.isInteger(parsedReplyTo) || parsedReplyTo <= 0) {
        return refuse("invalid_parameters", "invalid replyToMessageId");
      }

      const target = await MessageService.getVisibleInChannel(parsedReplyTo, channelId, userId);
      if (!target) {
        return refuse("message_not_found", "cannot reply to that message", 404);
      }

      replyToMessageId = parsedReplyTo;
    }

    const message = await MessageService.create({
      guid: options.guid,
      channelId,
      createdBy: userId,
      content: normalizedContent,
      mediaIds,
      replyToMessageId,
      isUrgent: urgent === true,
      ...(options.invitation?.columns ?? {}),
    });

    // get message with author details and media for socket emit
    if (options.invitation) await ServerInviteService.bindMessage(options.invitation.invite, message.id);
    const [messageWithAuthor] = await ServerInviteService.attachToMessages([
      await MessageReferenceService.attachToMessage(await MessageService.getByIdWithAuthor(message.id)),
    ]);

    // emit new message to all users who have access to this channel
    await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_ADDED, {
      message: messageWithAuthor,
    });
    // and to the phones of whoever should hear of it but is away
    PushService.queueMessage(message.id);

    AutoBadgeService.recordAction(userId, "message");
    if (mediaIds.length > 0) AutoBadgeService.recordAction(userId, "attachment");
    if (parseGifs(normalizedContent).length > 0) AutoBadgeService.recordAction(userId, "gif");
    if (urgent === true) AutoBadgeService.recordAction(userId, "urgent_message");

    return { ok: true, value: messageWithAuthor };
  }

  // create/send a new message
  static createMessage = async (request, response, next) => {
    try {
      const channelId = parseInt(request.params.channelId);
      // a channel another instance owns takes the message there, and we keep its copy
      if (request.channel?.instanceId) {
        // a client that shows held messages has one kept here while that instance can't be reached
        if (request.body?.queueIfUnreachable === true) {
          const sent = await FederationMessages.forwardOrHold(request.user!, request.channel, request.body);
          return sendSuccess<ISendOrQueueMessageResponse>(response, sent);
        }
        const message = await FederationMessages.forwardSend(request.user!, request.channel, request.body ?? {});
        return sendSuccess<ISendMessageResponse>(response, { message });
      }
      const result = await MessageController.send(
        request.user!.id,
        (request as any).userChannelPermissions as bigint,
        channelId,
        request.body,
      );
      if (!result.ok) return sendError(response, result.code, result.message, result.status);
      return sendSuccess<ISendMessageResponse>(response, { message: result.value });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Shake the screens of everyone else in a private channel - the MSN nudge.
   *
   * Private channels only: the same gesture aimed at a busy server channel is
   * not a greeting, it is a way to interrupt a room full of people at once.
   * The once-a-minute cooldown is enforced here rather than in the client, and
   * separately from the instance's shared message-action allowance.
   */
  static buzzChannel = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);

      if (Number.isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const buzzConfig = ConfigLibrary.getBuzzConfig();
      if (!buzzConfig.enabled) {
        return sendError(response, "buzz_not_allowed", "buzz is disabled on this instance", 400);
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      if (channel.type !== ChannelType.PRIVATE) {
        return sendError(response, "buzz_not_allowed", "buzz is only available in direct messages", 400);
      }

      if (!hasChannelPermission((request as any).userChannelPermissions as bigint, "use_slash_commands")) {
        return sendError(response, "insufficient_permissions", "you cannot use slash commands here", 403);
      }

      // a blocked conversation is closed to nudges for the same reason it is
      // closed to messages
      const refusal = await ChannelService.messagingRefusal(channelId, userId);
      if (refusal) return sendError(response, refusal, undefined, 403);

      const { allowed, retryAfterSeconds } = await storage.buzzCooldown.claim(
        userId,
        channelId,
        buzzConfig.cooldownSeconds,
      );
      if (!allowed) {
        return sendError(response, "buzz_cooldown", `wait ${retryAfterSeconds}s before buzzing again`, 429);
      }

      const sender = await UserService.getUserById(userId);

      await SocketService.emitToChannelExcept(channelId, userId, SocketEventType.CHANNEL_BUZZ, {
        channelId,
        channelGuid: channel.guid,
        sender: {
          id: userId,
          guid: sender?.guid ?? "",
          username: sender?.username ?? "",
        },
        sentAt: Date.now(),
      });
      // the others' instances shake theirs; ours were sockets above
      if (sender?.guid) await FederationEvents.buzzSent(sender.guid, channel);
      AutoBadgeService.recordAction(userId, "buzz");

      return sendSuccess<IBuzzResponse>(response, { retryAfterSeconds });
    } catch (error) {
      next(error);
    }
  };

  /**
   * The urgent messages this user still has not read.
   *
   * Read on startup so the reminder survives a reload; the socket keeps it
   * current from then on.
   */
  static listPendingUrgent = async (request, response, next) => {
    try {
      const messageIds = await ChannelReadService.listPendingUrgent(request.user!.id);
      const messages = await MessageService.listByIdsWithAuthor(messageIds);
      return sendSuccess<IPendingUrgentResponse>(response, { messages });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Forward a message into another channel.
   *
   * The content and attachments are copied rather than referenced, so the
   * forward still reads correctly if the original is later deleted. The
   * reference is kept alongside it purely for the "jump to original" link.
   */
  static forwardMessage = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const sourceChannelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);
      const { targetChannelId: targetParam } = request.body ?? {};

      if (Number.isNaN(sourceChannelId)) return sendError(response, "invalid_channel_id");
      if (Number.isNaN(messageId)) return sendError(response, "invalid_parameters", "invalid message id");

      const targetChannelId = Number.parseInt(String(targetParam), 10);
      if (!Number.isInteger(targetChannelId) || targetChannelId <= 0) {
        return sendError(response, "invalid_parameters", "invalid targetChannelId");
      }

      const source = (await MessageService.getVisibleInChannel(messageId, sourceChannelId, userId))
        ? await MessageService.getByIdWithAuthor(messageId)
        : null;
      if (!source) {
        return sendError(response, "message_not_found", undefined, 404);
      }

      // the sender must be able to post in the destination, which is checked
      // against the destination rather than the channel they are forwarding from
      const targetPerms = await PermissionService.getUserChannelPermissions(targetChannelId, userId);
      if (!hasChannelPermission(targetPerms, "view_channel") || !hasChannelPermission(targetPerms, "send_messages")) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      // forwarding is sending, so a blocked conversation refuses it the same way
      const refusal = await ChannelService.messagingRefusal(targetChannelId, userId);
      if (refusal) return sendError(response, refusal, undefined, 403);

      // and so does slow mode in the destination
      const targetChannel = await ChannelService.getById(targetChannelId);
      const wait = targetChannel ? await ChannelService.slowModeWait(targetChannel, userId, targetPerms) : 0;
      if (wait > 0) {
        return sendError(response, "slow_mode", `slow mode is on: wait ${wait}s before sending again`, 429);
      }

      // Public attachment objects expose URLs, not database ids.
      const sourceMediaIds = (
        await database.MessageMedia.findAll({
          where: { messageId },
          attributes: ["mediaId"],
        })
      ).map((attachment) => attachment.mediaId);

      if (sourceMediaIds.length > 0 && !hasChannelPermission(targetPerms, "upload_files")) {
        return sendError(response, "insufficient_permissions", "cannot forward attachments to that channel", 403);
      }

      const created = await MessageService.create({
        channelId: targetChannelId,
        createdBy: userId,
        content: source.content ?? "",
        mediaIds: sourceMediaIds,
        forwardedFromMessageId: messageId,
        forwardedFromChannelId: sourceChannelId,
      });

      const forwarded = await MessageReferenceService.attachToMessage(
        await MessageService.getByIdWithAuthor(created.id),
      );

      await SocketService.emitToChannel(targetChannelId, SocketEventType.CHANNEL_MESSAGE_ADDED, {
        message: forwarded,
      });
      PushService.queueMessage(created.id);

      return sendSuccess<ISendMessageResponse>(response, { message: forwarded });
    } catch (error) {
      next(error);
    }
  };

  /** Edit a message as `userId`; as with sending, other instances' members come through here too. */
  static async edit(
    userId: number,
    userPerms: bigint,
    channelId: number,
    messageId: number,
    content: unknown,
  ): Promise<ActionResult<any>> {
    // an edit puts new words in front of the other person, so a blocked
    // conversation refuses it just as it refuses a new message
    const refusal = Number.isNaN(channelId) ? null : await ChannelService.messagingRefusal(channelId, userId);
    if (refusal) return refuse(refusal, undefined, 403);

    const message = await MessageService.getVisibleInChannel(messageId, channelId, userId);
    if (!message) {
      return refuse("message_not_found", undefined, 404);
    }

    if (message.systemType) {
      return refuse("insufficient_permissions", "server events cannot be edited", 403);
    }

    // only message creator or user with manage_messages permission can edit
    const isOwner = userId === message.createdBy;

    console.log("check update message:", { messageId: message.id, userId, userPerms, isOwner });

    const hasManagePermission = hasChannelPermission(userPerms, "manage_messages");
    if (!isOwner && !hasManagePermission) {
      return refuse("insufficient_permissions", undefined, 403);
    }

    // an invite's text only stands in for its card
    if (message.inviteServerId) {
      return refuse("insufficient_permissions", "an invite cannot be edited", 403);
    }

    // nor can a poll's: people may already have voted on what it asks
    if (await PollService.getByMessageId(message.id)) {
      return refuse("insufficient_permissions", "a poll cannot be edited", 403);
    }

    if (typeof content !== "string" || content.trim().length === 0) {
      return refuse("content_required");
    }

    const updated = await MessageService.update(message.id, { content: content.trim(), isEdited: true });

    // emit message update to all users who have access to this channel
    if (updated) {
      await SocketService.emitToChannel(
        message.channelId,
        SocketEventType.CHANNEL_MESSAGE_UPDATED,
        MessageService.updatedEvent(updated),
      );
    }

    return { ok: true, value: updated };
  }

  // edit a message
  static updateMessage = async (request, response, next) => {
    try {
      const messageId = parseInt(request.params.messageId);
      if (request.channel?.instanceId) {
        const message = await FederationMessages.forwardEdit(
          request.user!,
          request.channel,
          messageId,
          request.body?.content,
        );
        return sendSuccess<IEditMessageResponse>(response, { message });
      }
      const result = await MessageController.edit(
        request.user!.id,
        (request as any).userChannelPermissions as bigint,
        parseInt(request.params.channelId),
        messageId,
        request.body?.content,
      );
      if (!result.ok) return sendError(response, result.code, result.message, result.status);
      return sendSuccess<IEditMessageResponse>(response, { message: result.value });
    } catch (error) {
      next(error);
    }
  };

  /** Delete a message as `userId`; as with sending, other instances' members come through here too. */
  static async remove(
    userId: number,
    userPerms: bigint,
    channelId: number,
    messageId: number,
  ): Promise<ActionResult<null>> {
    const message = await MessageService.getVisibleInChannel(messageId, channelId, userId);
    if (!message) {
      return refuse("message_not_found", undefined, 404);
    }

    // only message creator or user with manage_messages permission can delete
    const isOwner = userId === message.createdBy;
    const hasManagePermission = hasChannelPermission(userPerms, "manage_messages");
    if (!isOwner && !hasManagePermission) {
      return refuse("insufficient_permissions", undefined, 403);
    }

    const deleted = await MessageService.delete(message.id);
    if (!deleted) {
      return refuse("failed_to_delete_message", undefined, 500);
    }

    // emit message deletion to all users who have access to this channel
    await SocketService.emitToChannel(message.channelId, SocketEventType.CHANNEL_MESSAGE_DELETED, {
      messageId: message.id,
      channelId: message.channelId,
    });
    // other instances name it by GUID, which the row in hand still carries
    await FederationEvents.messageDeleted(message.channelId, message.guid);

    return { ok: true, value: null };
  }

  // delete a message
  static deleteMessage = async (request, response, next) => {
    try {
      const messageId = parseInt(request.params.messageId);
      if (request.channel?.instanceId) {
        await FederationMessages.forwardDelete(request.user!, request.channel, messageId);
        return sendSuccess<IDeleteMessageResponse>(response, {});
      }
      const result = await MessageController.remove(
        request.user!.id,
        (request as any).userChannelPermissions as bigint,
        parseInt(request.params.channelId),
        messageId,
      );
      if (!result.ok) return sendError(response, result.code, result.message, result.status);
      return sendSuccess<IDeleteMessageResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // get messages for a channel (paginated, newest first)
  static listMessages = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);

      const limit = request.query.limit === undefined ? MESSAGE_PAGE_SIZE : Number(request.query.limit);
      const beforeTimestamp = parseInt(request.query.beforeTimestamp as string) || undefined;
      const afterTimestamp = parseInt(request.query.afterTimestamp as string) || undefined;
      // the message each timestamp came from, which only means anything alongside it
      const cursorId = (value: unknown) => {
        const id = Number(value);
        return Number.isSafeInteger(id) && id > 0 ? id : undefined;
      };
      const beforeId = beforeTimestamp ? cursorId(request.query.beforeId) : undefined;
      const afterId = afterTimestamp ? cursorId(request.query.afterId) : undefined;

      // validate limit
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MESSAGE_PAGE_SIZE) {
        return sendError(response, "invalid_parameters", `Limit must be from 1 to ${MESSAGE_PAGE_SIZE}`, 400);
      }

      const clearedAt = await ChannelMemberService.getClearedAt(channelId, userId);
      const list = () =>
        MessageService.listByChannel(channelId, limit, beforeTimestamp, afterTimestamp, "DESC", clearedAt, {
          beforeId,
          afterId,
        });
      let result = await list();

      // Another instance's channel is kept current by its owner delivering to us, so
      // a full page held here is served as is. Only a short one - history from before
      // we subscribed, or a stretch we missed - is asked of the owner, then listed again
      if (request.channel?.instanceId && result.items.length < limit) {
        try {
          const before = beforeTimestamp ? new Date(beforeTimestamp) : null;
          const after = afterTimestamp ? new Date(afterTimestamp) : null;
          await FederationMessages.fetchPage(request.user!, request.channel, before, limit, after);
          result = await list();
        } catch (error: any) {
          // what we already hold is still worth showing
          appLogger.warn("[federation] could not fill in history", { channelId, error: error?.message });
        }
      }
      const items = await FederationDelivery.attach(
        "message",
        await attachReactions(result.items, userId, { channelId, clearedAt }),
        deliveryShownTo(request.user),
      );
      // with the latest page of another instance's channel: what the viewer wrote for it that is still held here
      const queued =
        request.channel?.instanceId && !beforeTimestamp && !afterTimestamp
          ? await FederationOutgoing.list(userId, channelId)
          : [];

      return sendSuccess<IChannelMessagesResponse>(response, {
        ...result,
        items,
        ...(queued.length ? { queued } : {}),
      });
    } catch (error) {
      next(error);
    }
  };

  /** Discard a message of the caller's that is held, or was given up on, for a channel another instance owns. */
  static discardQueued = async (request, response, next) => {
    try {
      const channelId = parseInt(request.params.channelId);
      const guid = String(request.params.guid ?? "");
      if (Number.isNaN(channelId) || !isGuidOfType(guid, "message")) {
        return sendError(response, "invalid_parameters");
      }
      // theirs to discard whether or not they can still see the channel: found only as their own
      if (!(await FederationOutgoing.discard(request.user!.id, channelId, guid))) {
        return sendError(response, "message_not_found", "That message is no longer waiting to be sent.", 404);
      }
      return sendSuccess<IDiscardQueuedMessageResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // pin a message in a channel
  static pinMessage = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);

      if (!(await MessageService.getVisibleInChannel(messageId, channelId, userId))) {
        return sendError(response, "message_not_found", undefined, 404);
      }
      const pin = await ChannelPinService.pinMessage(channelId, messageId, userId);

      // emit pin event to all users who have access to this channel
      const pinnedAtMs = toEpochMs(pin.createdAt);
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_PINNED, {
        messageId,
        channelId,
        pinnedBy: userId,
        pinnedAt: pinnedAtMs,
      });
      AutoBadgeService.recordAction(userId, "message_pin");

      return sendSuccess<ICreatePinResponse>(response, { pin });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === "Message not found in this channel" || error.message === "Message is already pinned")
      ) {
        return sendError(response, "already_pinned");
      }
      next(error);
    }
  };

  // unpin a message from a channel
  static unpinMessage = async (request, response, next) => {
    try {
      const channelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);

      await ChannelPinService.unpinMessage(channelId, messageId);

      // emit unpin event to all users who have access to this channel

      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_UNPINNED, {
        messageId,
        channelId,
      });

      return sendSuccess<IDeletePinResponse>(response, {});
    } catch (error) {
      if (error instanceof Error && error.message === "Pin not found") {
        return sendError(response, "pin_not_found", undefined, 404);
      }
      next(error);
    }
  };

  // get all pinned messages for a channel
  static listPinnedMessages = async (request, response, next) => {
    try {
      const channelId = parseInt(request.params.channelId);

      const clearedAt = await ChannelMemberService.getClearedAt(channelId, request.user!.id);
      const pins = (await ChannelPinService.listPinnedMessages(channelId)).filter(
        (pin: any) => !ChannelMemberService.isCleared(clearedAt, pin.message.createdAt),
      );
      return sendSuccess<IGetChannelPinsResponse>(response, { pins });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Where the message with a GUID is, for opening a link to it.
   *
   * Answered only for a message the caller can read now, by their own access:
   * channel permissions as any read checks them, with no instance-admin
   * bypass, and history they deleted for themselves stays deleted. Anything
   * else, an unknown GUID included, is the same not found, so a link says
   * nothing about a message its holder can't see. Only copies held here are
   * found: a GUID from elsewhere is never looked up on its instance.
   */
  static locateMessage = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const guid = request.params.guid;
      const notFound = () => sendError(response, "message_not_found", undefined, 404);
      if (!isGuidOfType(guid, "message")) return notFound();

      const message = await database.Message.findOne({ where: { guid }, attributes: ["id", "channelId"] });
      if (!message) return notFound();
      const permissions = await PermissionService.getUserChannelPermissions(message.channelId, userId);
      if (!hasChannelPermission(permissions, "view_channel")) return notFound();
      if (!(await MessageService.getVisibleInChannel(message.id, message.channelId, userId))) return notFound();

      const channel = await ChannelService.getById(message.channelId);
      if (!channel) return notFound();
      return sendSuccess<IMessageLocationResponse>(response, {
        messageId: message.id,
        channelId: channel.id,
        serverId: channel.serverId ?? null,
      });
    } catch (error) {
      next(error);
    }
  };

  // get messages around a specific message (context view)
  static getMessagesAround = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);
      // a page in all, split either side of the target
      const pageSize = MESSAGE_PAGE_SIZE / 2;

      // fetch the target message to get its timestamp
      const targetMessage = await MessageService.getVisibleInChannel(messageId, channelId, userId);
      if (!targetMessage) {
        return sendError(response, "message_not_found", undefined, 404);
      }

      // fetch nearest messages around the target
      const targetTime = new Date(targetMessage.createdAt).getTime();
      const clearedAt = await ChannelMemberService.getClearedAt(channelId, userId);

      // either side of the target itself, so messages sharing its millisecond are kept
      const beforeResult = await MessageService.listByChannel(
        channelId,
        pageSize,
        targetTime,
        undefined,
        "DESC",
        clearedAt,
        { beforeId: messageId },
      );
      const afterResult = await MessageService.listByChannel(
        channelId,
        pageSize,
        undefined,
        targetTime,
        "ASC",
        clearedAt,
        { afterId: messageId },
      );

      // normalize target message timestamps (listByChannel items are already normalized)
      const targetMessageNormalized = {
        ...(targetMessage.toJSON ? targetMessage.toJSON() : targetMessage),
        createdAt: toEpochMs(targetMessage.createdAt),
        updatedAt: toEpochMs(targetMessage.updatedAt),
      };

      // combine and sort by createdAt + id for stable ordering
      const allMessages = [...beforeResult.items, targetMessageNormalized, ...afterResult.items];
      allMessages.sort((a, b) => {
        if (a.createdAt !== b.createdAt) {
          return a.createdAt - b.createdAt;
        }
        return a.id - b.id;
      });

      // calculate timestamp boundaries
      const timestamps = allMessages.map((m) => m.createdAt).filter((ts) => typeof ts === "number");
      const newestTimestamp = timestamps.length > 0 ? Math.max(...timestamps) : 0;
      const oldestTimestamp = timestamps.length > 0 ? Math.min(...timestamps) : 0;

      return sendSuccess<IChannelMessagesResponse>(response, {
        items: await FederationDelivery.attach(
          "message",
          await attachReactions(allMessages, userId, { channelId, clearedAt }),
          deliveryShownTo(request.user),
        ),
        newestTimestamp,
        oldestTimestamp,
      });
    } catch (error) {
      next(error);
    }
  };
}
