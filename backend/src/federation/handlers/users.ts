import { IFederationActivity, IUserProfileUpdatedEvent, SocketEventType } from "@refract-chat/sdk";

import database from "../../../models";
const { User } = database;

import storage from "../../redis/redis";
import UserService from "../../services/user";
import SocketService from "../../services/socket";
import FederationShadows from "../shadows";
import { applyFederatedPresence } from "../presenceState";

/** Tell whoever shows someone from elsewhere their status, under the masks their home instance sent. */
async function announceStatus(userId: number) {
  const user = await UserService.getUserWithStandardFields(userId);
  if (!user) return;
  await SocketService.emitToLiveStatusSubscribers(
    userId,
    SocketEventType.USER_STATUS,
    UserService.extractStatusUpdate(userId, user),
    await storage.federation.getRemoteMasksBy(userId),
  );
}

export default {
  /** Someone's home instance says their profile changed: update our copy, and redraw them for whoever shows them. */
  "user.updated": async (activity: IFederationActivity<"user.updated">, instance: any) => {
    const before = await User.findOne({
      where: { guid: activity.payload.user.guid, instanceId: instance.id },
      attributes: ["statusMessage"],
    });
    const userId = await FederationShadows.upsertUser(instance, activity.payload.user);
    if (!userId) return;
    const updated = await UserService.getUserWithStandardFields(userId);
    if (!updated) return;
    const event: IUserProfileUpdatedEvent = { userId, user: UserService.publicFields(updated) };
    await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_PROFILE_UPDATED, event);
    // the status message is shown with their status, which the profile event doesn't carry
    if (before && (before.statusMessage ?? null) !== (updated.statusMessage ?? null)) await announceStatus(userId);
  },

  /**
   * Someone's home instance says their presence changed. Kept on our copy of
   * them, as our own users' is, with whom they show another status to.
   */
  "user.presence.updated": async (activity: IFederationActivity<"user.presence.updated">, instance: any) => {
    await applyFederatedPresence(instance, activity.payload, activity.createdAt);
  },
};
