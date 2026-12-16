import { ChannelType, SocketEventType, getServerWelcomeChannelId } from "@refract-chat/sdk";
import database from "../../models";
import { appLogger } from "../middleware/logging";
import MessageService from "./message";
import PushService from "./push";
import SocketService from "./socket";

const { Server, Channel } = database;

/** Membership is authoritative; a failed greeting must never undo a valid join. */
export default class ServerWelcomeService {
  static async memberJoined(serverId: number, userId: number): Promise<void> {
    try {
      const server = await Server.findByPk(serverId, { attributes: ["id", "config", "instanceId"] });
      if (!server || server.instanceId) return;
      const channelId = getServerWelcomeChannelId(server.config);
      if (channelId === null) return;
      // Recheck here: channels can be deleted or moved after the setting was saved.
      const channel = await Channel.findOne({
        where: { id: channelId, serverId, type: ChannelType.SERVER_TEXT, instanceId: null },
        attributes: ["id"],
      });
      if (!channel) return;

      const created = await MessageService.createServerEvent({
        channelId,
        systemType: "member_joined",
        content: `Welcome <@user:${userId}> to the server!`,
      });
      const message = await MessageService.getByIdWithAuthor(created.id);
      // The normal channel pipeline filters private channels and federates only from the owner.
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_ADDED, { message });
      PushService.queueMessage(created.id);
    } catch (error) {
      appLogger.warn("[server welcome] could not announce new member", {
        serverId,
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
