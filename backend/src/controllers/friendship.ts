import FriendshipService from "../services/friendship";
import FederationDelivery from "../federation/delivery";
import SocketService from "../services/socket";
import UserPeerSettingService from "../services/userPeerSetting";
import { userIdsFromGuids } from "../middleware/userGuid";

import { sendSuccess, sendError } from "../lib/responseHelper";
import {
  ISendFriendRequestResponse,
  IAcceptFriendRequestResponse,
  IRejectFriendRequestResponse,
  IRemoveFriendshipResponse,
  IBlockUserResponse,
  IUnblockUserResponse,
  IGetUserFriendsResponse,
  IGetIncomingFriendsResponse,
  IGetOutgoingFriendsResponse,
  IGetBlockedUsersResponse,
  SocketEventType,
} from "@refract-chat/sdk";

export default class FriendshipController {
  // send a friend request
  static sendFriendRequest = async (request, response, next) => {
    try {
      const initiatorId = request.user!.id;
      const [recipientId] = (await userIdsFromGuids([request.body?.recipientGuid])) ?? [];
      if (recipientId === undefined) return sendError(response, "user_not_found", undefined, 404);

      const friendship = await FriendshipService.sendFriendRequest(initiatorId, recipientId);

      return sendSuccess<ISendFriendRequestResponse>(response, {
        friendship,
      });
    } catch (error) {
      next(error);
    }
  };

  // accept a friend request
  static acceptFriendRequest = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const friendshipId = parseInt(request.params.friendshipId);

      if (isNaN(friendshipId)) {
        return sendError(response, "invalid_friendship_id");
      }

      const friendship = await FriendshipService.acceptFriendRequest(friendshipId, userId);
      request.statusMasks = await UserPeerSettingService.getMasksForViewer(userId);

      return sendSuccess<IAcceptFriendRequestResponse>(response, {
        friendship,
      });
    } catch (error) {
      next(error);
    }
  };

  // reject a friend request
  static rejectFriendRequest = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const friendshipId = parseInt(request.params.friendshipId);

      if (isNaN(friendshipId)) {
        return sendError(response, "invalid_friendship_id");
      }

      await FriendshipService.rejectFriendRequest(friendshipId, userId);

      return sendSuccess<IRejectFriendRequestResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // remove/unfriend
  static removeFriendship = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const friendshipId = parseInt(request.params.friendshipId);

      if (isNaN(friendshipId)) {
        return sendError(response, "invalid_friendship_id");
      }

      await FriendshipService.removeFriendship(friendshipId, userId);

      return sendSuccess<IRemoveFriendshipResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // block a user
  /**
   * Tell both people that the block between them changed, so a direct message
   * between them switches to or from read-only without a reload.
   *
   * Reports whether *any* block remains rather than what just happened: lifting
   * one side's block while the other side's still stands leaves them unable to
   * message, and both clients need to keep saying so.
   */
  private static async announceBlockChange(userIdA: number, userIdB: number): Promise<void> {
    try {
      const blocked = await FriendshipService.isBlockedBetween(userIdA, userIdB);

      await SocketService.emitToUser(userIdA, SocketEventType.USER_BLOCK_CHANGED, { userId: userIdB, blocked });
      await SocketService.emitToUser(userIdB, SocketEventType.USER_BLOCK_CHANGED, { userId: userIdA, blocked });
    } catch (error) {
      // the change is stored; clients pick it up on their next load
      console.error("failed to announce block change:", error);
    }
  }

  static blockUser = async (request, response, next) => {
    try {
      const blockerId = request.user!.id;
      const [blockedId] = (await userIdsFromGuids([request.body?.blockedGuid])) ?? [];
      if (blockedId === undefined) return sendError(response, "user_not_found", undefined, 404);

      const friendship = await FriendshipService.blockUser(blockerId, blockedId);

      // the blocked user should stop seeing this user's presence immediately
      UserPeerSettingService.clearMaskCache();
      request.statusMasks = await UserPeerSettingService.getMasksForViewer(blockerId);

      await FriendshipController.announceBlockChange(blockerId, blockedId);

      return sendSuccess<IBlockUserResponse>(response, {
        friendship,
      });
    } catch (error) {
      next(error);
    }
  };

  // unblock a user
  static unblockUser = async (request, response, next) => {
    try {
      const blockerId = request.user!.id;
      // resolved from the GUID in the path by resolveUserGuid
      const blockedId = Number(request.params.userId);

      try {
        await FriendshipService.unblockUser(blockerId, blockedId);
        UserPeerSettingService.clearMaskCache();

        await FriendshipController.announceBlockChange(blockerId, blockedId);
      } catch (error: any) {
        // not blocked in the first place is a normal outcome, not a fault
        if (error?.message === "no block relationship found") {
          return sendError(response, "not_found", "user is not blocked", 404);
        }
        throw error;
      }

      return sendSuccess<IUnblockUserResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // get all friends
  static getFriends = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const friendships = await FriendshipService.getUserFriends(userId);

      return sendSuccess<IGetUserFriendsResponse>(response, {
        friendships,
      });
    } catch (error) {
      next(error);
    }
  };

  // get incoming friend requests
  static getIncomingRequests = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const requests = await FriendshipService.getIncomingRequests(userId);

      return sendSuccess<IGetIncomingFriendsResponse>(response, {
        requests,
      });
    } catch (error) {
      next(error);
    }
  };

  // get outgoing friend requests
  static getOutgoingRequests = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      // a request sent elsewhere that hasn't arrived there says so
      const requests = await FederationDelivery.attach(
        "friendship",
        await FriendshipService.getOutgoingRequests(userId),
      );

      return sendSuccess<IGetOutgoingFriendsResponse>(response, {
        requests,
      });
    } catch (error) {
      next(error);
    }
  };

  // get blocked users
  static getBlockedUsers = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const blocked = await FriendshipService.getBlockedUsers(userId);

      return sendSuccess<IGetBlockedUsersResponse>(response, {
        blocked,
      });
    } catch (error) {
      next(error);
    }
  };
}
