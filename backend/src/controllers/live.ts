import storage from "../redis/redis";
import ChannelService from "../services/channel";
import ServerMemberService from "../services/serverMember";
import ChannelMemberService from "../services/channelMember";
import PermissionService from "../services/permission";
import FederationVoice from "../federation/voice";

import { sendSuccess, sendError } from "../lib/responseHelper";
import {
  IChannelLiveResponse,
  IServerChannelsLiveResponse,
  hasChannelPermission,
  IChannelLive,
} from "@refract-chat/sdk";

export default class LiveController {
  /**
   * get live data for a specific channel
   * useful for channel members who may not be friends
   */
  static getChannelLive = async (request, response, next) => {
    try {
      const userId = request.user.id;
      const channelId = parseInt(request.params.channelId);

      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      // verify access based on channel type
      let hasAccess = false;

      if (channel.serverId) {
        // server channel - check server membership
        const membership = await ServerMemberService.checkMembership(channel.serverId, userId);
        hasAccess = !!membership;
      } else {
        // private channel - check channel membership
        const membership = await ChannelMemberService.checkMembership(channelId, userId);
        hasAccess = !!membership;
      }

      if (!hasAccess) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      if (channel.serverId) {
        const permissions = await PermissionService.getUserChannelPermissions(channel.id, userId);
        if (
          !hasChannelPermission(permissions, "view_channel") ||
          (request.user.isBot && !hasChannelPermission(permissions, "connect"))
        )
          return sendError(response, "insufficient_permissions", undefined, 403);
        void FederationVoice.refreshServerLive(channel.serverId, userId);
      }

      const live = await storage.channelLive.getChannelLive(channel.id);

      return sendSuccess<IChannelLiveResponse>(response, { channels: live ? [live] : [] });
    } catch (error) {
      next(error);
    }
  };

  /**
   * get live data for every private channel the user is in, so calls already
   * running when the client loads show without opening each conversation
   */
  static getPrivateChannelsLive = async (request, response, next) => {
    try {
      const channelIds = await ChannelService.listPrivateChannelIdsForUser(request.user.id);
      const live = await Promise.all(channelIds.map((id) => storage.channelLive.getChannelLive(id)));

      return sendSuccess<IChannelLiveResponse>(response, {
        channels: live.filter((channel): channel is IChannelLive => channel !== null),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * get live data for all channels in a server
   * user must be a member of the server
   * only return channels the user has permission to view
   */
  static getServerChannelsLive = async (request, response, next) => {
    try {
      const userId = request.user.id;
      const serverId = parseInt(request.params.serverId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      // verify user is a member of this server
      const membership = await ServerMemberService.checkMembership(serverId, userId);
      if (!membership) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      return sendSuccess<IServerChannelsLiveResponse>(response, {
        channels: await LiveController.visibleServerChannelsLive(serverId, userId, !!request.user.isBot),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * get live data for every server the user is in, so the server list can
   * show who is talking where without opening each server
   */
  static getServersLive = async (request, response, next) => {
    try {
      const userId = request.user.id;
      const serverIds = await ServerMemberService.listServerIdsForUser(userId);
      const channels = (
        await Promise.all(
          serverIds.map((serverId) => LiveController.visibleServerChannelsLive(serverId, userId, !!request.user.isBot)),
        )
      ).flat();

      return sendSuccess<IChannelLiveResponse>(response, { channels });
    } catch (error) {
      next(error);
    }
  };

  /** a server's live channels that this user may see, each marked with the server */
  private static async visibleServerChannelsLive(
    serverId: number,
    userId: number,
    isBot = false,
  ): Promise<IChannelLive[]> {
    // What is held here answers at once, even with the owner offline. A refresh
    // announces its changes through the normal channel socket events.
    void FederationVoice.refreshServerLive(serverId, userId);
    const accessibleChannels: IChannelLive[] = [];
    for (const channel of await storage.channelLive.getServerChannelsLive(serverId)) {
      const userPermissions = await PermissionService.getUserChannelPermissions(channel.channelId, userId);
      if (
        hasChannelPermission(userPermissions, "view_channel") &&
        (!isBot || hasChannelPermission(userPermissions, "connect"))
      )
        accessibleChannels.push({ ...channel, serverId });
    }
    return accessibleChannels;
  }
}
