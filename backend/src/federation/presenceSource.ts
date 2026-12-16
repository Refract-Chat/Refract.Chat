import { FriendshipStatus, IFederatedPresence, IUserStatus, guidInstance } from "@refract-chat/sdk";
import { Op } from "sequelize";
import database from "../../models";
import storage from "../redis/redis";
import SocketService from "../services/socket";
import UserPeerSettingService from "../services/userPeerSetting";
import { withCopyLock } from "./locks";

/** Events and requested snapshots use one source clock, including changes made in different workers. */
export async function describePresence(userId: number, domains: string[], checkConnected = false) {
  return withCopyLock(`presence-send:${userId}`, async () => {
    const user = await database.User.findOne({ where: { id: userId, instanceId: null } });
    if (!user) return null;
    const friendships = await database.Friendship.findAll({
      where: {
        status: FriendshipStatus.ACCEPTED,
        [Op.or]: [{ initiatorId: userId }, { recipientId: userId }],
      },
      attributes: ["initiatorId", "recipientId"],
    });
    const friendIds = friendships.map((row: any) => (row.initiatorId === userId ? row.recipientId : row.initiatorId));
    const friends = friendIds.length
      ? await database.User.findAll({
          where: { id: friendIds, instanceId: { [Op.ne]: null } },
          attributes: ["id", "guid"],
        })
      : [];
    const friendDomains = new Set(friends.map((friend: any) => guidInstance(friend.guid)));
    let activeStatus = user.activeStatus;
    let mobilePlatform = user.mobilePlatform ?? null;
    if (checkConnected) {
      if (!(await SocketService.getConnectedUserIds([userId])).length) activeStatus = "offline";
      else if (activeStatus === "online") mobilePlatform = await SocketService.getMobilePlatform(userId);
    }
    const statusFor = new Map<number, IUserStatus>();
    for (const setting of await UserPeerSettingService.listForUser(userId)) {
      if (setting.maskedStatus) statusFor.set(setting.peerId, setting.maskedStatus);
    }
    const blocks = await database.Friendship.findAll({
      where: { initiatorId: userId, status: FriendshipStatus.BLOCKED },
      attributes: ["recipientId"],
    });
    for (const block of blocks) statusFor.set(block.recipientId, "offline");
    const peers = friends.filter((friend: any) => statusFor.has(friend.id));
    const updatedAt = new Date(await storage.federation.nextPresenceVersion(user.guid)).toISOString();
    const presences = new Map<string, IFederatedPresence>();
    for (const domain of domains.filter((domain) => friendDomains.has(domain)))
      presences.set(domain, {
        userGuid: user.guid,
        activeStatus,
        mobilePlatform: activeStatus === "online" ? mobilePlatform : null,
        statusMessage: user.statusMessage ?? null,
        statusEmoji: user.statusEmoji ?? null,
        masks: peers
          .filter((peer: any) => guidInstance(peer.guid) === domain)
          .map((peer: any) => ({ viewerGuid: peer.guid, status: statusFor.get(peer.id)! })),
      });
    return { updatedAt, presences };
  });
}
