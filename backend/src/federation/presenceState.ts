import { FriendshipStatus, IFederatedPresence, SocketEventType } from "@refract-chat/sdk";
import { Op } from "sequelize";

import database from "../../models";
import storage from "../redis/redis";
import UserService from "../services/user";
import UserPeerSettingService from "../services/userPeerSetting";
import SocketService from "../services/socket";
import FederationShadows from "./shadows";
import { fromFederatedEmojis } from "./emojis";
import { withCopyLock } from "./locks";

/** Apply presence and privacy masks together; older deliveries cannot restore stale availability or a phone badge. */
export async function applyFederatedPresence(
  instance: any,
  presence: IFederatedPresence,
  updatedAt: string,
): Promise<boolean> {
  const version = Date.parse(updatedAt);
  if (!Number.isFinite(version)) return false;
  return withCopyLock(`presence:${presence.userGuid}`, async () => {
    const { userGuid, activeStatus, mobilePlatform, statusMessage, masks } = presence;
    const user = await database.User.findOne({ where: { guid: userGuid, instanceId: instance.id } });
    if (!user || version < (await storage.federation.presenceVersion(userGuid))) return false;
    const friendships = await database.Friendship.findAll({
      where: {
        status: FriendshipStatus.ACCEPTED,
        [Op.or]: [{ initiatorId: user.id }, { recipientId: user.id }],
      },
      attributes: ["initiatorId", "recipientId"],
    });
    const friendIds = friendships.map((row: any) => (row.initiatorId === user.id ? row.recipientId : row.initiatorId));
    if (!friendIds.length || !(await database.User.count({ where: { id: friendIds, instanceId: null } }))) return false;
    const viewers = await FederationShadows.userIdsByGuid(masks.map((mask) => mask.viewerGuid));
    const statusFor = new Map<number, string>();
    for (const mask of masks) {
      const viewerId = viewers.get(mask.viewerGuid);
      if (viewerId) statusFor.set(viewerId, mask.status);
    }
    UserPeerSettingService.forgetMasksFor(await storage.federation.setRemoteMasks(user.id, statusFor));
    // stored for friends only, so a stranger's presence never has an image looked up
    const statusEmoji = presence.statusEmoji && (await fromFederatedEmojis(presence.statusEmoji));
    await user.update({
      activeStatus,
      mobilePlatform: activeStatus === "online" ? (mobilePlatform ?? null) : null,
      statusMessage,
      statusEmoji,
    });
    const standard = await UserService.getUserWithStandardFields(user.id);
    await storage.userLive.setUserLive(user.id, standard);
    await storage.federation.rememberPresenceVersion(userGuid, version);
    await storage.federation.rememberPresenceReceivedAt(userGuid);
    await SocketService.emitToLiveStatusSubscribers(
      user.id,
      SocketEventType.USER_STATUS,
      UserService.extractStatusUpdate(user.id, standard),
      statusFor,
    );
    return true;
  });
}

/** Failed refreshes stop advertising stale online/device state, while preserving the source's privacy masks. */
export async function expireFederatedPresence(instance: any, userGuid: string, maxAgeMs = 120_000): Promise<boolean> {
  return withCopyLock(`presence:${userGuid}`, async () => {
    const receivedAt = await storage.federation.presenceReceivedAt(userGuid);
    if (Date.now() - receivedAt < maxAgeMs) return false;
    const user = await database.User.findOne({ where: { guid: userGuid, instanceId: instance.id } });
    if (!user || (user.activeStatus === "offline" && !user.mobilePlatform)) return false;
    await user.update({ activeStatus: "offline", mobilePlatform: null });
    const standard = await UserService.getUserWithStandardFields(user.id);
    await storage.userLive.setUserLive(user.id, standard);
    await SocketService.emitToLiveStatusSubscribers(
      user.id,
      SocketEventType.USER_STATUS,
      UserService.extractStatusUpdate(user.id, standard),
      await storage.federation.getRemoteMasksBy(user.id),
    );
    return true;
  });
}
