import { Op } from "sequelize";

import { FriendshipStatus, IFederationActivity } from "@refract-chat/sdk";

import database from "../../../models";
const { Friendship, User } = database;

import { ApplicationError } from "../../lib/applicationError";
import { appLogger } from "../../middleware/logging";
import FriendshipService from "../../services/friendship";
import FederationEvents from "../events";
import { InboxRejection } from "../inbox";
import FederationShadows from "../shadows";

/** One of our own users, by GUID. */
async function localUser(guid: string) {
  return User.findOne({ where: { guid, instanceId: null } });
}

/** The friendship between two people, either way round, by its GUID or else by the two of them. */
async function friendshipBetween(guid: string | null, a: number, b: number, where: object = {}) {
  const pair = {
    [Op.or]: [
      { initiatorId: a, recipientId: b },
      { initiatorId: b, recipientId: a },
    ],
  };
  if (guid) {
    const named = await Friendship.findOne({ where: { guid, ...pair, ...where } });
    if (named) return named;
  }
  return Friendship.findOne({ where: { ...pair, ...where } });
}

/**
 * Friendships with people elsewhere. Both instances keep the friendship, under
 * the GUID the asker's instance gave it; each applies the other's changes
 * through FriendshipService, acting as the remote person's local copy, so the
 * same rules and socket events apply.
 */
export default {
  "friend.requested": async (activity: IFederationActivity<"friend.requested">, instance: any) => {
    const { from, toGuid, friendshipGuid } = activity.payload;
    const recipient = await localUser(toGuid);
    if (!recipient) throw new InboxRejection("no such user here");
    const initiatorId = await FederationShadows.upsertUser(instance, from);
    if (!initiatorId) throw new InboxRejection("requester can't be held here");

    // the two asked each other at once: that is a yes from both. Each side keeps the
    // smaller of the two GUIDs, so both name the friendship the same
    const crossed = await Friendship.findOne({
      where: { initiatorId: recipient.id, recipientId: initiatorId, status: FriendshipStatus.PENDING },
    });
    if (crossed) {
      if (!crossed.guid || friendshipGuid < crossed.guid) await crossed.update({ guid: friendshipGuid });
      await FriendshipService.acceptFriendRequest(crossed.id, initiatorId);
      return;
    }
    try {
      await FriendshipService.sendFriendRequest(initiatorId, recipient.id, { guid: friendshipGuid });
    } catch (error) {
      // their search setting doesn't let the requester find them: the requester's instance
      // asked us first, so this is one that skipped the check, and it isn't kept
      if (error instanceof ApplicationError && error.status === 404)
        throw new InboxRejection("the recipient does not take requests from them");
      if (!(error instanceof ApplicationError) || error.status !== 409) throw error;
      // already asked, already friends, or blocked. Their side may have forgotten it (wiped,
      // say), so answer as it stands here: friends are told so again, and a request still
      // waiting takes the name they gave it now. A block says nothing.
      const existing = await friendshipBetween(null, initiatorId, recipient.id);
      if (existing?.status === FriendshipStatus.ACCEPTED) {
        await FederationEvents.friendAccepted(recipient.id, initiatorId, existing.guid);
      } else if (existing?.status === FriendshipStatus.PENDING && existing.initiatorId === initiatorId) {
        await existing.update({ guid: friendshipGuid });
      }
      appLogger.info("[federation] friend request for an existing friendship", {
        origin: instance.baseUrl,
        status: existing?.status,
      });
    }
  },

  "friend.accepted": async (activity: IFederationActivity<"friend.accepted">, instance: any) => {
    const { by, requesterGuid, friendshipGuid } = activity.payload;
    const requester = await localUser(requesterGuid);
    if (!requester) throw new InboxRejection("no such user here");
    const accepterId = await FederationShadows.upsertUser(instance, by);
    if (!accepterId) return;
    const pending = await friendshipBetween(friendshipGuid, requester.id, accepterId, {
      initiatorId: requester.id,
      status: FriendshipStatus.PENDING,
    });
    if (pending) await FriendshipService.acceptFriendRequest(pending.id, accepterId);
  },

  "friend.removed": async (activity: IFederationActivity<"friend.removed">, instance: any) => {
    const { byGuid, otherGuid, friendshipGuid } = activity.payload;
    const other = await localUser(otherGuid);
    const remover = await User.findOne({ where: { guid: byGuid, instanceId: instance.id } });
    if (!other || !remover) return;
    // a block placed here stays: only our own user can lift it
    const friendship = await friendshipBetween(friendshipGuid, remover.id, other.id, {
      status: { [Op.ne]: FriendshipStatus.BLOCKED },
    });
    if (friendship) await FriendshipService.removeFriendship(friendship.id, remover.id);
  },
};
