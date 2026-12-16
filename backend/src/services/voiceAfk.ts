import { getServerAfkTimeout, SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import storage from "../redis/redis";
import ChannelMemberService from "./channelMember";
import ServerMemberService from "./serverMember";
import PermissionService from "./permission";
import LivekitRoomService, { liveUserFromParticipant } from "./livekitRoom";
import SocketService from "./socket";
import BotAccessService from "./botAccess";

/** AFK is app activity state; LiveKit confirms the identity is actually in the call. */
export default class VoiceAfkService {
  static async assertAccess(channel: any, userId: number) {
    const member = channel.serverId
      ? await ServerMemberService.checkMembership(channel.serverId, userId)
      : await ChannelMemberService.checkMembership(channel.id, userId);
    const allowed =
      member &&
      ((await PermissionService.checkUserHasAllChannelPermissions(channel.id, userId, "view_channel", "connect")) ||
        (!(await BotAccessService.policy(userId)).isBot &&
          (await storage.channelLive.hasTemporaryVoiceAccess(channel.id, userId))));
    if (!allowed) {
      throw new ApplicationError("insufficient_permissions", "You cannot access this call.", 403);
    }
  }

  static async set(channel: any, user: { id: number; guid: string; username: string }, requested: unknown) {
    if (typeof requested !== "boolean") {
      throw new ApplicationError("invalid_parameters", "isAfk must be a boolean.", 400);
    }
    await this.assertAccess(channel, user.id);
    let participant;
    try {
      participant = await LivekitRoomService.getClient().getParticipant(channel.guid, user.guid);
    } catch (error) {
      if ((error as any)?.code === "not_found") {
        throw new ApplicationError("insufficient_permissions", "You must be in this call to change AFK status.", 403);
      }
      throw error;
    }
    const server = channel.serverId
      ? await database.Server.findByPk(channel.serverId, { attributes: ["config"] })
      : null;
    const isAfk = getServerAfkTimeout(server?.config) > 0 && requested;
    const current = await storage.channelLive.getChannelLive(channel.id);
    const existing = current?.users.find((member) => member.id === user.id);
    if (existing && !!existing.isAfk === isAfk) return { isAfk };
    const live = existing
      ? await storage.channelLive.updateUserState(channel.id, user.id, { isAfk })
      : await storage.channelLive.addUserToChannel(
          channel.id,
          channel.guid,
          { ...liveUserFromParticipant(user, participant), isAfk },
          channel.serverId ?? undefined,
        );
    if (live) {
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_LIVE_UPDATED, {
        channelId: channel.id,
        channelGuid: channel.guid,
        channelLive: live,
      });
    }
    return { isAfk };
  }

  /** Disabling the indicator clears existing state for everyone already in a call. */
  static async clearServer(serverId: number) {
    for (const channel of await storage.channelLive.getServerChannelsLive(serverId)) {
      let live = channel;
      let changed = false;
      for (const user of channel.users) {
        if (!user.isAfk) continue;
        live = (await storage.channelLive.updateUserState(channel.channelId, user.id, { isAfk: false })) ?? live;
        changed = true;
      }
      if (changed) {
        await SocketService.emitToChannel(channel.channelId, SocketEventType.CHANNEL_LIVE_UPDATED, {
          channelId: channel.channelId,
          channelGuid: channel.channelGuid,
          channelLive: live,
        });
      }
    }
  }
}
