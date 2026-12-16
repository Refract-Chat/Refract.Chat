import { ChannelType, SocketEventType, hasChannelPermission, type IErrorCode } from "@refract-chat/sdk";
import ChannelService from "./channel";
import ServerMemberService from "./serverMember";
import PermissionService from "./permission";
import SocketService from "./socket";
import storage from "../redis/redis";

export class VoiceMoveError extends Error {
  constructor(
    public code: IErrorCode,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export default class VoiceMoveService {
  static async request(actorId: number, sourceChannelId: number, channelId: number, userId: number) {
    if (
      ![sourceChannelId, channelId, userId].every((id) => Number.isSafeInteger(id) && id > 0) ||
      sourceChannelId === channelId
    ) {
      throw new VoiceMoveError("invalid_parameters", "Choose a different voice channel in the same server.");
    }
    const [source, target] = await Promise.all([
      ChannelService.getById(sourceChannelId),
      ChannelService.getById(channelId),
    ]);
    if (!source || !target) throw new VoiceMoveError("channel_not_found", "Voice channel not found.", 404);
    if (
      source.type !== ChannelType.SERVER_VOICE ||
      target.type !== ChannelType.SERVER_VOICE ||
      !source.serverId ||
      source.serverId !== target.serverId
    ) {
      throw new VoiceMoveError(
        "invalid_parameters",
        "Members can only move between voice channels in the same server.",
      );
    }
    const admin = await PermissionService.checkUserHasServerPermission(source.serverId, actorId, "server_admin");
    const allowed = await Promise.all([
      ServerMemberService.checkMembership(source.serverId, actorId),
      ServerMemberService.checkMembership(source.serverId, userId),
      admin ||
        PermissionService.checkUserHasAllChannelPermissions(sourceChannelId, actorId, "view_channel", "move_members"),
      admin ||
        PermissionService.checkUserHasAllChannelPermissions(
          channelId,
          actorId,
          "view_channel",
          "connect",
          "move_members",
        ),
    ]);
    if (allowed.some((value) => !value))
      throw new VoiceMoveError("insufficient_permissions", "You cannot move this member to that channel.", 403);
    const live = await storage.channelLive.getChannelLive(sourceChannelId);
    if (!live?.users.some((user) => user.id === userId)) {
      throw new VoiceMoveError("member_not_found", "This member is no longer in the source voice channel.", 409);
    }
    const originalPermissions = await PermissionService.getUserChannelPermissions(channelId, userId);
    const hidden = !hasChannelPermission(originalPermissions, "view_channel");
    const temporary = hidden || !hasChannelPermission(originalPermissions, "connect");
    if (temporary) await storage.channelLive.grantTemporaryVoiceAccess(channelId, target.guid, target.serverId, userId);
    try {
      await SocketService.emitToUser(userId, SocketEventType.VOICE_MOVE_REQUESTED, {
        sourceChannelId,
        channelId,
        serverId: source.serverId,
        channel: target,
        temporary,
        hidden,
      });
    } catch (error) {
      if (temporary) await storage.channelLive.revokeTemporaryVoiceAccess(channelId, userId);
      throw error;
    }
  }
}
