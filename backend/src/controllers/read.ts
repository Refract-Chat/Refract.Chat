import ChannelReadService from "../services/channelRead";
import { sendSuccess, sendError } from "../lib/responseHelper";
import SocketService from "../services/socket";

import {
  IChannelReadStateResponse,
  IChannelUnreadCountsResponse,
  IMarkServerReadResponse,
  SocketEventType,
} from "@refract-chat/sdk";

export default class ReadController {
  /** mark every channel of a server the caller can see as read */
  static markServerAllAsRead = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");

      const marked = await ChannelReadService.markServerAllAsRead(userId, serverId);

      // the user's other devices clear their badges too
      for (const { channelId, lastReadAt } of marked) {
        await SocketService.emitToUser(userId, SocketEventType.CHANNEL_READ_STATE_UPDATED, {
          channelId,
          userId,
          unreadCount: 0,
          mentionCount: 0,
          lastReadAt,
        });
      }

      return sendSuccess<IMarkServerReadResponse>(response, { channelIds: marked.map((entry) => entry.channelId) });
    } catch (error) {
      next(error);
    }
  };

  /**
   * update read position for a channel
   * receives lastReadMessageId and updates lastReadAt based on message timestamp
   */
  static updateReadPosition = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const { lastReadMessageId } = request.body;

      if (!lastReadMessageId) {
        return sendError(response, "invalid_parameters", "lastReadMessageId is required", 400);
      }

      const channelRead = await ChannelReadService.updateReadPosition(userId, channelId, lastReadMessageId);

      const { unreadCount, mentionCount } = await ChannelReadService.getBadgeCounts(userId, channelId);

      // emit socket event to all user's devices
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_READ_STATE_UPDATED, {
        channelId,
        userId,
        unreadCount,
        mentionCount,
        lastReadAt: channelRead.lastReadAt,
      });

      return sendSuccess<IChannelReadStateResponse>(response, {
        channelRead: {
          userId: channelRead.userId,
          channelId: channelRead.channelId,
          lastReadAt: channelRead.lastReadAt,
          unreadCount,
          mentionCount,
        },
      });
    } catch (error: any) {
      if (error?.message === "Message not found") {
        return sendError(response, "message_not_found", undefined, 404);
      }
      next(error);
    }
  };

  /**
   * get read state for a channel (includes unread count)
   */
  static getReadState = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);

      const readState = await ChannelReadService.getReadState(userId, channelId);

      if (!readState) {
        return sendSuccess<IChannelReadStateResponse>(response, {
          channelRead: null,
        });
      }

      return sendSuccess<IChannelReadStateResponse>(response, {
        channelRead: {
          userId: readState.userId,
          channelId: readState.channelId,
          lastReadAt: readState.lastReadAt,
          unreadCount: readState.unreadCount,
          mentionCount: readState.mentionCount,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * mark all messages in a channel as read
   */
  static markAllAsRead = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);

      const channelRead = await ChannelReadService.markChannelAllAsRead(userId, channelId);

      // both should be 0 after marking all as read
      const { unreadCount, mentionCount } = await ChannelReadService.getBadgeCounts(userId, channelId);

      // emit socket event to all user's devices
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_READ_STATE_UPDATED, {
        channelId,
        userId,
        unreadCount,
        mentionCount,
        lastReadAt: channelRead.lastReadAt,
      });

      return sendSuccess<IChannelReadStateResponse>(response, {
        channelRead: {
          userId: channelRead.userId,
          channelId: channelRead.channelId,
          lastReadAt: channelRead.lastReadAt,
          unreadCount,
          mentionCount,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * get unread counts for all channels in a server (or all channels)
   */
  static getChannelUnreadCounts = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = request.query.serverId ? parseInt(request.query.serverId as string) : undefined;

      const summary = await ChannelReadService.getUnreadSummary(userId, serverId);

      return sendSuccess<IChannelUnreadCountsResponse>(response, {
        unreadCounts: summary.channels,
        serverUnreadCounts: summary.servers,
        privateUnreadCount: summary.privateTotal,
        mentionCounts: summary.mentions.channels,
        serverMentionCounts: summary.mentions.servers,
        privateMentionCount: summary.mentions.privateTotal,
        unreadServerSources: summary.unreadServerSources,
      });
    } catch (error) {
      next(error);
    }
  };
}
