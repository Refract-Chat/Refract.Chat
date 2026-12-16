import { Op } from "sequelize";

import { ChannelType, SocketEventType } from "@refract-chat/sdk";

import database from "../../models";
const { Instance, User, Server, Channel, ChannelMember, Message, Media, ServerInvite, Friendship } = database;

import { appLogger } from "../middleware/logging";
import { runTransaction } from "../lib/transaction";
import redisStorage from "../redis/redis";
import ChannelService from "../services/channel";
import MediaService from "../services/media";
import MessageService from "../services/message";
import ServerDeletionService from "../services/serverDeletion";
import SocketService from "../services/socket";
import UserService from "../services/user";
import FederationEvents from "./events";
import Inbox from "./inbox";
import Outbox from "./outbox";
import FederationOutgoing from "./outgoing";
import InstanceRegistry from "./registry";

export interface IWipeResult {
  servers: number;
  conversations: number;
  users: number;
  messages: number;
  media: number;
}

/**
 * Forget an instance entirely: copies of its servers, conversations and
 * people, what its people did here, and the key it signs with. It can then
 * federate again from scratch, as when it was first in touch; for one that was
 * recreated, or that should not have been trusted.
 *
 * Nothing is sent to it. Each step looks its rows up again, so running it a
 * second time after a failure finishes the job.
 */
export default class FederationWipe {
  static async wipe(domain: string): Promise<IWipeResult> {
    const instance = await Instance.findOne({ where: { baseUrl: domain } });
    const result: IWipeResult = { servers: 0, conversations: 0, users: 0, messages: 0, media: 0 };
    if (!instance) return result;
    const instanceId: number = instance.id;

    // refused while this runs: nothing more is taken from it, and nothing queued for it goes out
    await instance.update({ trust: "rejected", pendingWellKnown: null, pendingKeySeenAt: null });

    // its servers and conversations; the copies tell no one elsewhere they are gone
    for (const server of await Server.findAll({ where: { instanceId }, attributes: ["id"] })) {
      const deleted = await ServerDeletionService.deleteServer(server.id);
      if (!deleted) continue;
      await ServerDeletionService.announce(deleted, null);
      result.servers++;
    }
    const conversations = await Channel.findAll({
      where: { instanceId, serverId: null, type: ChannelType.PRIVATE },
      attributes: ["id"],
    });
    for (const channel of conversations) {
      const members = await ChannelMember.findAll({ where: { channelId: channel.id }, attributes: ["userId"] });
      if (!(await ChannelService.delete(channel.id))) continue;
      for (const { userId } of members) {
        await SocketService.emitToUser(userId, SocketEventType.CHANNEL_MEMBER_LEFT, { channelId: channel.id, userId });
      }
      result.conversations++;
    }

    const userIds: number[] = (await User.findAll({ where: { instanceId }, attributes: ["id"] })).map(
      (user: any) => user.id,
    );
    // read before their accounts go, which leaves their messages and files with no author
    const messages = userIds.length
      ? await Message.findAll({ where: { createdBy: userIds }, attributes: ["id", "channelId", "guid"] })
      : [];
    const mediaIds = new Set<number>(
      (
        await Media.findAll({
          where: { [Op.or]: [{ instanceId }, ...(userIds.length ? [{ createdBy: userIds }] : [])] },
          attributes: ["id"],
        })
      ).map((media: any) => media.id),
    );
    const friendships = userIds.length
      ? await Friendship.findAll({
          where: { [Op.or]: [{ initiatorId: userIds }, { recipientId: userIds }] },
          attributes: ["id", "initiatorId", "recipientId"],
        })
      : [];

    // Their memberships go with their accounts, and the members left are told
    // once each commits. With the account gone, no one tells their instance.
    for (const userId of userIds) {
      await runTransaction(async (transaction) => {
        const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!user) return;
        await UserService.deleteUserAccountInTransaction(userId, transaction);
        result.users++;
      });
      await redisStorage.federation.setRemoteMasks(userId, new Map());
    }
    const gone = new Set(userIds);
    for (const friendship of friendships) {
      for (const userId of [friendship.initiatorId, friendship.recipientId]) {
        if (!gone.has(userId))
          await SocketService.emitToUser(userId, SocketEventType.FRIEND_REMOVE, { friendshipId: friendship.id });
      }
    }

    // What they wrote in our channels, and in copies of others'. Their instance
    // is no longer among anyone's audience, so only the rest are told.
    for (const message of messages) {
      if (!(await MessageService.delete(message.id))) continue;
      await SocketService.emitToChannel(message.channelId, SocketEventType.CHANNEL_MESSAGE_DELETED, {
        messageId: message.id,
        channelId: message.channelId,
      });
      await FederationEvents.messageDeleted(message.channelId, message.guid);
      result.messages++;
    }

    await ServerInvite.destroy({ where: { instanceId } });
    if (mediaIds.size) {
      await MediaService.markMedia([...mediaIds], "removed");
      result.media = await MediaService.purgeRemoved([...mediaIds]);
    }

    await Inbox.releaseHeld(domain, "discard");
    await Outbox.discardParked(domain);
    await redisStorage.federation.dropIssues(domain);
    await FederationOutgoing.dropFor(domain);
    await redisStorage.federation.clearProbe(domain);
    for (const key of [`discover:${domain}`, `wellknown:${domain}`, `gif-origin:${domain}`])
      await redisStorage.federation.releaseThrottle(key);
    await Instance.destroy({ where: { id: instanceId } });
    await InstanceRegistry.refreshLivekitUrls();

    appLogger.info("[federation] instance wiped", { domain, ...result });
    return result;
  }
}
