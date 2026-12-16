import { Op, literal } from "sequelize";
import { SocketEventType } from "@refract-chat/sdk";

import database from "../../models";
import storage from "../redis/redis";
import LivekitRoomService from "./livekitRoom";
import MediaService from "./media";
import ServerInviteService, { type ResolvedInvite } from "./serverInvite";
import SocketService from "./socket";
import MessageCleanupService from "./messageCleanup";
import InviteLinkService from "./inviteLink";
import AuditLogService from "./auditLog";
import BadgeService from "./badge";
import SoundboardService from "./soundboard";
import PollService from "./poll";
import CalendarService from "./calendar";
import TokenService from "./token";
import MessageSearchIndexService from "./messageSearchIndex";
import { appLogger } from "../middleware/logging";

const {
  Server,
  ServerRole,
  ServerMember,
  ServerMemberRole,
  ServerBan,
  ServerBot,
  User,
  CustomEmoji,
  EmojiPack,
  ModerationNotice,
  Channel,
  ChannelCategory,
  ChannelMember,
  ChannelPin,
  ChannelRead,
  ChannelServerRole,
  CategoryServerRole,
  Message,
  MessageMedia,
  MessageReaction,
  UserNotificationSetting,
  UserToken,
  sequelize,
} = database;

export interface IDeletedServer {
  serverId: number;
  serverName: string;
  // everyone who was in it, to be told it is gone
  memberIds: number[];
  // invite cards in direct messages that now read as cancelled
  inviteCards: ResolvedInvite[];
}

/**
 * Deleting a server, and everything that belongs to it.
 *
 * Kept apart from ServerService because it reaches into nearly every other
 * part of the service layer. Nothing relies on foreign key cascades: the test
 * schema and the migrations do not agree on them, so each dependent table is
 * cleared explicitly, children before parents, in one transaction.
 */
export default class ServerDeletionService {
  /**
   * Delete a server outright. Returns null when there is no such server.
   *
   * Voice access is revoked with the deletion; calls and files are cleaned up
   * after commit, with durable retries if either service is unavailable.
   * Attachments a forwarded copy elsewhere still shows are preserved. Messages
   * elsewhere that forwarded or replied to one of these keep their own copy
   * and show the original as unavailable, as they do when one message is
   * deleted.
   */
  static async deleteServer(serverId: number): Promise<IDeletedServer | null> {
    const server = await Server.findByPk(serverId, { attributes: ["id"] });
    if (!server) return null;
    // instances with members in it are told once it is gone; who they are must be read first
    const FederationEvents = require("../federation/events").default as typeof import("../federation/events").default;
    const tellOtherInstances = await FederationEvents.serverDeleting(serverId);

    const deletion = await sequelize.transaction(async (transaction: any) => {
      // Server media and bot writes take this lock too, so none can finish
      // linking a new file or credential after its owner has been deleted.
      const currentServer = await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!currentServer) return null;
      const [channels, members] = await Promise.all([
        Channel.findAll({ where: { serverId }, attributes: ["id", "guid"], transaction }),
        ServerMember.findAll({ where: { serverId }, attributes: ["userId"], transaction }),
      ]);
      const channelIds: number[] = channels.map((channel) => channel.id);
      const memberIds: number[] = members.map((member) => member.userId);
      const mediaIds: number[] = [];
      const endCalls: Array<() => Promise<void>> = [];
      for (const channel of channels)
        endCalls.push(await LivekitRoomService.prepareChannelDeletion(channel.id, channel.guid, transaction));

      // Every message in the server, as a subquery rather than a large IN list.
      const doomedMessages = channelIds.length
        ? literal(`(SELECT \`id\` FROM \`Messages\` WHERE \`channelId\` IN (${channelIds.map(Number).join(",")}))`)
        : null;

      // Credentials are removed in the same commit as the server. Keep disabled
      // identity tombstones so a deleted bot can never become a human account.
      const bots = await ServerBot.findAll({ where: { serverId }, attributes: ["userId"], transaction });
      const botUserIds: number[] = bots.map((bot) => bot.userId);
      if (botUserIds.length) {
        await ServerBot.update({ enabled: false, deletedAt: new Date() }, { where: { serverId }, transaction });
        for (const userId of botUserIds) await TokenService.revokeSessionsForUser(userId, transaction);
        await UserToken.destroy({ where: { userId: botUserIds }, transaction });
        const botProfiles = await User.findAll({
          where: { id: botUserIds },
          attributes: ["icon", "banner", "background"],
          transaction,
        });
        for (const profile of botProfiles) mediaIds.push(profile.icon, profile.banner, profile.background);
        await User.update({ icon: null, banner: null, background: null }, { where: { id: botUserIds }, transaction });
      }
      const cancelled = await ServerInviteService.cancelForServer(serverId, transaction);

      if (doomedMessages) {
        // a forward outside the server still showing an attachment keeps it alive
        const orphanedMediaIds = await MessageCleanupService.orphanedAttachmentIds(doomedMessages, transaction);

        await MessageReaction.destroy({ where: { channelId: channelIds }, transaction });
        await PollService.deleteForChannels(channelIds, transaction);
        await MessageMedia.destroy({ where: { messageId: { [Op.in]: doomedMessages } }, transaction });
        await ChannelPin.destroy({ where: { channelId: channelIds }, transaction });
        await ChannelRead.destroy({ where: { channelId: channelIds }, transaction });
        await ChannelMember.destroy({ where: { channelId: channelIds }, transaction });
        await Message.destroy({ where: { channelId: channelIds }, transaction });
        mediaIds.push(...orphanedMediaIds);
      }

      // Scope 0 belongs to the instance. Only this server's emoji and packs go.
      const emojis = await CustomEmoji.findAll({ where: { serverId }, attributes: ["id", "mediaId"], transaction });
      if (emojis.length) {
        await MessageReaction.destroy({ where: { customEmojiId: emojis.map((emoji) => emoji.id) }, transaction });
        await CustomEmoji.destroy({ where: { serverId }, transaction });
        mediaIds.push(...emojis.map((emoji) => emoji.mediaId));
      }
      await EmojiPack.destroy({ where: { serverId }, transaction });
      await ChannelServerRole.destroy({ where: { serverId }, transaction });
      await CategoryServerRole.destroy({ where: { serverId }, transaction });
      await UserNotificationSetting.destroy({ where: { serverId }, transaction });
      await InviteLinkService.deleteForServer(serverId, transaction);
      await AuditLogService.deleteForServer(serverId, transaction);
      mediaIds.push(...(await BadgeService.deleteForServer(serverId, transaction)));
      mediaIds.push(...(await SoundboardService.deleteForServer(serverId, transaction)));
      mediaIds.push(...(await CalendarService.deleteForServer(serverId, transaction)));
      await Channel.destroy({ where: { serverId }, transaction });
      await ChannelCategory.destroy({ where: { serverId }, transaction });

      await ServerMemberRole.destroy({ where: { serverId }, transaction });
      await ServerMember.destroy({ where: { serverId }, transaction });
      await Server.update({ defaultRoleId: null }, { where: { id: serverId }, transaction });
      await ServerRole.destroy({ where: { serverId }, transaction });
      await ServerBan.destroy({ where: { serverId }, transaction });
      // notices name the server themselves, but they are its moderators'
      // messages, and the migrations cascade them away with it anyway
      await ModerationNotice.destroy({ where: { serverId }, transaction });

      mediaIds.push(currentServer.icon, currentServer.banner);
      await Server.destroy({ where: { id: serverId }, transaction });
      const media = [...new Set(mediaIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
      await MediaService.markMedia(media, "removed", transaction);
      return {
        channelIds,
        memberIds,
        botUserIds,
        media,
        endCalls,
        inviteMessageIds: cancelled,
        name: currentServer.name,
      };
    });
    if (!deletion) return null;

    for (const endCall of deletion.endCalls) await endCall();
    try {
      await MediaService.purgeRemoved(deletion.media);
    } catch {
      appLogger.warn("[server] deleted media awaits cleanup", { serverId, count: deletion.media.length });
    }
    for (const userId of deletion.botUserIds) SocketService.disconnectUser(userId);
    SocketService.closeServerRoom(serverId);
    await storage.permissionCache.invalidateServer(serverId);
    await storage.channelLive.forgetServer(serverId, deletion.channelIds);
    MessageSearchIndexService.removeServer(serverId);
    await Promise.all(
      deletion.memberIds.flatMap((userId) =>
        deletion.channelIds.map((channelId) => storage.channelRead.removeChannelRead(userId, channelId)),
      ),
    );

    await tellOtherInstances();

    return {
      serverId,
      serverName: deletion.name,
      memberIds: deletion.memberIds,
      inviteCards: await ServerInviteService.cardsFor(deletion.inviteMessageIds),
    };
  }

  /** tell everyone who was in it, and redraw the invite cards that pointed at it */
  static async announce(deleted: IDeletedServer, deletedBy: { id: number; username: string } | null) {
    for (const userId of deleted.memberIds) {
      await SocketService.emitToUser(userId, SocketEventType.SERVER_DELETED, {
        serverId: deleted.serverId,
        serverName: deleted.serverName,
        deletedBy,
      });
    }
    for (const { channelId, messageId, invite } of deleted.inviteCards) {
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, {
        channelId,
        messageId,
        invite,
      });
    }
  }
}
