import { IMessageReactionsResponse } from "@refract-chat/sdk";

import CustomEmojiService from "../services/customEmoji";
import ChannelService from "../services/channel";
import MessageReactionService, {
  buildCustomEmojiKey,
  isPlausibleUnicodeEmoji,
  parseCustomEmojiKey,
} from "../services/messageReaction";
import MessageService from "../services/message";
import FederationReactions from "../federation/reactions";

import { sendError, sendSuccess } from "../lib/responseHelper";
import AutoBadgeService from "../services/autoBadge";

export default class MessageReactionController {
  /**
   * Resolve the request body into either a unicode grapheme or a custom emoji
   * id, rejecting anything that is neither.
   */
  private static async resolveEmoji(
    body: any,
  ): Promise<
    | { ok: true; emoji: string | null; customEmojiId: number | null; emojiKey: string }
    | { ok: false; code: string; message?: string }
  > {
    const { emoji, customEmojiId } = body ?? {};

    if (emoji !== undefined && customEmojiId !== undefined) {
      return { ok: false, code: "invalid_parameters", message: "provide either emoji or customEmojiId, not both" };
    }

    if (customEmojiId !== undefined) {
      const parsedId = Number.parseInt(String(customEmojiId), 10);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        return { ok: false, code: "invalid_parameters", message: "invalid customEmojiId" };
      }

      const customEmoji = await CustomEmojiService.getById(parsedId);
      if (!customEmoji) {
        return { ok: false, code: "not_found", message: "custom emoji not found" };
      }

      return { ok: true, emoji: null, customEmojiId: parsedId, emojiKey: buildCustomEmojiKey(parsedId) };
    }

    if (!isPlausibleUnicodeEmoji(emoji)) {
      return { ok: false, code: "invalid_parameters", message: "emoji must be a single unicode emoji" };
    }

    const trimmed = (emoji as string).trim();
    return { ok: true, emoji: trimmed, customEmojiId: null, emojiKey: trimmed };
  }

  // add a reaction to a message
  static addReaction = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);

      if (Number.isNaN(channelId)) return sendError(response, "invalid_channel_id");
      if (Number.isNaN(messageId)) return sendError(response, "invalid_parameters", "invalid message id");

      // a reaction notifies the other person, so it is contact like a message is
      const refusal = await ChannelService.messagingRefusal(channelId, userId);
      if (refusal) return sendError(response, refusal, undefined, 403);

      const message = await MessageService.getVisibleInChannel(messageId, channelId, userId);
      if (!message) {
        return sendError(response, "message_not_found", undefined, 404);
      }

      const resolved = await MessageReactionController.resolveEmoji(request.body);
      if (!resolved.ok) {
        return sendError(response, resolved.code as any, resolved.message, resolved.code === "not_found" ? 404 : 400);
      }

      const custom = resolved.customEmojiId ? await CustomEmojiService.getById(resolved.customEmojiId) : null;
      const created = await FederationReactions.change(message, request.user!, {
        emoji: resolved.emoji,
        customEmojiGuid: custom?.guid ?? null,
        remove: false,
      });
      const reactions = await MessageReactionService.listForMessage(messageId, userId);
      if (created) AutoBadgeService.recordAction(userId, "reaction");

      return sendSuccess<IMessageReactionsResponse>(response, { reactions });
    } catch (error) {
      next(error);
    }
  };

  // remove the requesting user's own reaction from a message
  static removeReaction = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);

      if (Number.isNaN(channelId)) return sendError(response, "invalid_channel_id");
      if (Number.isNaN(messageId)) return sendError(response, "invalid_parameters", "invalid message id");

      // the key arrives url-encoded because it may be a unicode grapheme
      const emojiKey = decodeURIComponent(String(request.params.emojiKey ?? ""));
      if (!emojiKey) {
        return sendError(response, "invalid_parameters", "missing emoji key");
      }

      // reject keys that are neither a custom reference nor a plausible emoji,
      // so a malformed key cannot be used to probe the table
      if (parseCustomEmojiKey(emojiKey) === null && !isPlausibleUnicodeEmoji(emojiKey)) {
        return sendError(response, "invalid_parameters", "invalid emoji key");
      }

      const message = await MessageService.getVisibleInChannel(messageId, channelId, userId);
      if (!message) {
        return sendError(response, "message_not_found", undefined, 404);
      }

      const customId = parseCustomEmojiKey(emojiKey);
      const custom = customId ? await CustomEmojiService.getById(customId) : null;
      if (customId && !custom) return sendError(response, "not_found", "custom emoji not found", 404);
      await FederationReactions.change(message, request.user!, {
        emoji: custom ? null : emojiKey,
        customEmojiGuid: custom?.guid ?? null,
        remove: true,
      });
      const reactions = await MessageReactionService.listForMessage(messageId, userId);

      return sendSuccess<IMessageReactionsResponse>(response, { reactions });
    } catch (error) {
      next(error);
    }
  };

  // list reactions on a single message
  static listReactions = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const messageId = parseInt(request.params.messageId);

      if (Number.isNaN(channelId)) return sendError(response, "invalid_channel_id");
      if (Number.isNaN(messageId)) return sendError(response, "invalid_parameters", "invalid message id");

      const message = await MessageService.getVisibleInChannel(messageId, channelId, userId);
      if (!message) {
        return sendError(response, "message_not_found", undefined, 404);
      }

      const reactions = await MessageReactionService.listForMessage(messageId, userId);
      return sendSuccess<IMessageReactionsResponse>(response, { reactions });
    } catch (error) {
      next(error);
    }
  };
}
