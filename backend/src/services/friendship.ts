import { ApplicationError } from "../lib/applicationError";
import { generateGuid } from "../lib/utils";
import { Op } from "sequelize";

import database from "../../models";
const { Friendship, User, Media } = database;

import UserService from "./user";
import UserDiscoveryService from "./userDiscovery";
import SocketService from "./socket";
import { API_ERROR_MESSAGES, FriendshipStatus, SocketEventType, guidInstance } from "@refract-chat/sdk";
import AutoBadgeService from "./autoBadge";
import FederationEvents from "../federation/events";
import FederationClient from "../federation/client";
import UserPeerSettingService from "./userPeerSetting";
import type { IUserFull, IUserStatus } from "@refract-chat/sdk";

export default class FriendshipService {
  // transform a friendship record with the "other" user for api response (full details)
  private static transformFriendshipWithUser(friendship: any, currentUserId: number): any {
    const friendshipObj = friendship.toJSON();
    const otherUser = friendshipObj.initiatorId === currentUserId ? friendshipObj.recipient : friendshipObj.initiator;

    // let transformToStandard handle the media transformation
    return {
      id: friendshipObj.id,
      initiatorId: friendshipObj.initiatorId,
      recipientId: friendshipObj.recipientId,
      status: friendshipObj.status,
      user: UserService.transformToStandard(otherUser),
      createdAt: friendshipObj.createdAt,
      updatedAt: friendshipObj.updatedAt,
    };
  }

  // transform a friendship record with simple user data for pending requests
  private static transformFriendshipWithSimpleUser(friendship: any, currentUserId: number): any {
    const friendshipObj = friendship.toJSON();
    const otherUser = friendshipObj.initiatorId === currentUserId ? friendshipObj.recipient : friendshipObj.initiator;

    // use transformToMinimal which properly handles media objects
    return {
      id: friendshipObj.id,
      initiatorId: friendshipObj.initiatorId,
      recipientId: friendshipObj.recipientId,
      status: friendshipObj.status,
      user: UserService.transformToMinimal(otherUser),
      createdAt: friendshipObj.createdAt,
      updatedAt: friendshipObj.updatedAt,
    };
  }
  // send a friend request from initiator to recipient
  /**
   * Ask someone to be friends. `guid` names a request someone elsewhere sent,
   * as their instance named it; one asked for here gets a GUID of ours.
   */
  static async sendFriendRequest(
    initiatorId: number,
    recipientId: number,
    options: { guid?: string } = {},
  ): Promise<any> {
    // prevent self-friending
    if (initiatorId === recipientId) {
      throw new ApplicationError("invalid_parameters", "You cannot send a friend request to yourself.", 400);
    }

    if (await User.findOne({ where: { id: [initiatorId, recipientId], isBot: true }, attributes: ["id"] })) {
      throw new ApplicationError("insufficient_permissions", "Bots cannot send or receive friend requests.", 403);
    }

    // check if recipient exists
    const recipient = await User.findByPk(recipientId, {
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });
    // someone here takes requests only from those their search setting lets find them,
    // answered as if there were nobody; someone elsewhere is asked by their instance below
    if (!recipient || (!recipient.instanceId && !(await UserDiscoveryService.canDiscover(initiatorId, recipient)))) {
      throw new ApplicationError("user_not_found", API_ERROR_MESSAGES.user_not_found, 404);
    }

    // check if friendship already exists in either direction
    const existing = await Friendship.findOne({
      where: {
        [Op.or]: [
          { initiatorId, recipientId },
          { initiatorId: recipientId, recipientId: initiatorId },
        ],
      },
    });

    if (existing) {
      throw new ApplicationError(
        "invalid_parameters",
        "You already have a friend request, friendship or block with this user. Check your friends list.",
        409,
      );
    }

    // someone elsewhere: their instance must take the request, or the asker is told why now
    if (recipient.instanceId) {
      const initiator = await User.findByPk(initiatorId, { attributes: ["guid"] });
      await FederationClient.assertDeliverable(guidInstance(recipient.guid)!, recipient.guid, initiator.guid, "search");
    }

    // create new friendship request
    const friendship = await Friendship.create({
      guid: options.guid ?? generateGuid("friendship"),
      initiatorId,
      recipientId,
      status: FriendshipStatus.PENDING,
    });

    // fetch full initiator details
    const initiator = await UserService.getUserWithStandardFields(initiatorId);

    // inform recipient of incoming request
    await SocketService.emitToUser(recipientId, SocketEventType.FRIEND_REQUEST, {
      friendshipId: friendship.id,
      initiator,
    });
    // someone on another instance hears through it
    await FederationEvents.friendRequested(initiatorId, recipientId, friendship.guid, friendship.id);

    // return friendship with recipient user data
    const friendshipWithUser = await Friendship.findByPk(friendship.id, {
      include: [
        {
          model: User,
          as: "recipient",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    return this.transformFriendshipWithUser(friendshipWithUser, initiatorId);
  }

  // accept a pending friend request
  static async acceptFriendRequest(friendshipId: number, userId: number): Promise<any> {
    const friendship = await Friendship.findByPk(friendshipId, {
      include: [
        {
          model: User,
          as: "initiator",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
        {
          model: User,
          as: "recipient",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    if (!friendship) {
      throw new ApplicationError(
        "invalid_friendship_id",
        "That friend request no longer exists. Refresh your friends list.",
        404,
      );
    }

    // only recipient can accept
    if (friendship.recipientId !== userId) {
      throw new ApplicationError("insufficient_permissions", "Only the recipient can accept this friend request.", 403);
    }

    // must be in pending status
    if (friendship.status !== FriendshipStatus.PENDING) {
      throw new ApplicationError("invalid_parameters", "That friend request has already been answered.", 409);
    }

    friendship.status = FriendshipStatus.ACCEPTED;
    await friendship.save();
    AutoBadgeService.recordAction(friendship.initiatorId, "friend_add");
    AutoBadgeService.recordAction(friendship.recipientId, "friend_add");

    // transform full user details for both parties
    let initiator = UserService.transformToStandard(friendship.initiator);
    let recipient = UserService.transformToStandard(friendship.recipient);

    if (!initiator || !recipient) {
      throw new ApplicationError("user_not_found", "No user matches that ID.", 404);
    }

    // These direct acceptance events bypass the subscriber broadcast, so apply
    // the same presence masks before including either person's current device.
    const maskFor = async (user: IUserFull, viewerId: number): Promise<IUserFull> => {
      const maskedStatus = (await UserPeerSettingService.getMasksForViewer(viewerId)).get(user.id);
      return maskedStatus
        ? {
            ...user,
            activeStatus: maskedStatus as IUserStatus,
            mobilePlatform: null,
            statusMessage: null,
            statusEmoji: null,
          }
        : user;
    };
    [initiator, recipient] = await Promise.all([
      maskFor(initiator, friendship.recipientId),
      maskFor(recipient, friendship.initiatorId),
    ]);

    // inform initiator that request was accepted (with recipient details)
    await SocketService.emitToUser(friendship.initiatorId, SocketEventType.FRIEND_ACCEPT, {
      friendshipId: friendship.id,
      friend: recipient,
    });

    // inform recipient that request was accepted (with initiator details)
    await SocketService.emitToUser(friendship.recipientId, SocketEventType.FRIEND_ACCEPT, {
      friendshipId: friendship.id,
      friend: initiator,
    });

    // broadcast status updates to each other
    // initiator gets recipient status
    await SocketService.emitToUser(friendship.initiatorId, SocketEventType.USER_STATUS, {
      userId: recipient.id,
      activeStatus: recipient.activeStatus,
      mobilePlatform: recipient.mobilePlatform ?? null,
      statusMessage: recipient.statusMessage,
      statusEmoji: recipient.statusEmoji,
      timestamp: Date.now(),
    });

    // recipient gets initiator status
    await SocketService.emitToUser(friendship.recipientId, SocketEventType.USER_STATUS, {
      userId: initiator.id,
      activeStatus: initiator.activeStatus,
      mobilePlatform: initiator.mobilePlatform ?? null,
      statusMessage: initiator.statusMessage,
      statusEmoji: initiator.statusEmoji,
      timestamp: Date.now(),
    });
    await FederationEvents.friendAccepted(friendship.recipientId, friendship.initiatorId, friendship.guid);
    // friends see each other's presence, someone elsewhere through their own instance
    await FederationEvents.presenceBetween(friendship.initiatorId, friendship.recipientId);

    return this.transformFriendshipWithUser(friendship, userId);
  }

  // reject a pending friend request
  static async rejectFriendRequest(friendshipId: number, userId: number): Promise<any> {
    const friendship = await Friendship.findByPk(friendshipId, {
      include: [
        {
          model: User,
          as: "initiator",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    if (!friendship) {
      throw new ApplicationError(
        "invalid_friendship_id",
        "That friend request no longer exists. Refresh your friends list.",
        404,
      );
    }

    // only recipient can reject
    if (friendship.recipientId !== userId) {
      throw new ApplicationError(
        "insufficient_permissions",
        "Only the recipient can decline this friend request.",
        403,
      );
    }

    // must be in pending status
    if (friendship.status !== FriendshipStatus.PENDING) {
      throw new ApplicationError("invalid_parameters", "That friend request has already been answered.", 409);
    }

    const transformedFriendship = this.transformFriendshipWithUser(friendship, userId);
    await friendship.destroy();
    await FederationEvents.friendRemoved(userId, friendship.initiatorId, friendship.guid);
    return transformedFriendship;
  }

  // remove/unfriend - can be done by either party
  static async removeFriendship(friendshipId: number, userId: number): Promise<void> {
    const friendship = await Friendship.findByPk(friendshipId);

    if (!friendship) {
      throw new ApplicationError("not_found", "That friendship no longer exists. Refresh your friends list.", 404);
    }

    // only parties involved can remove
    if (friendship.initiatorId !== userId && friendship.recipientId !== userId) {
      throw new ApplicationError("insufficient_permissions", "You can only change your own friendships.", 403);
    }

    const otherUserId = friendship.initiatorId === userId ? friendship.recipientId : friendship.initiatorId;

    await friendship.destroy();
    await this.revokeFederatedPresence(userId, otherUserId);

    // inform both users (especially the one who didn't trigger it)
    await SocketService.emitToUser(userId, SocketEventType.FRIEND_REMOVE, {
      friendshipId,
    });
    await SocketService.emitToUser(otherUserId, SocketEventType.FRIEND_REMOVE, {
      friendshipId,
      removerId: userId,
    });
    await FederationEvents.friendRemoved(userId, otherUserId, friendship.guid);
  }

  /** Remove the remote person's cached presence from local clients as soon as friendship ends. */
  private static async revokeFederatedPresence(userId: number, otherUserId: number): Promise<void> {
    const users = await User.findAll({ where: { id: [userId, otherUserId] }, attributes: ["id", "instanceId"] });
    if (users.length !== 2 || users[0].instanceId === users[1].instanceId) return;
    for (const viewer of users.filter((user: any) => !user.instanceId)) {
      await SocketService.emitToUser(viewer.id, SocketEventType.USER_STATUS, {
        userId: viewer.id === userId ? otherUserId : userId,
        activeStatus: "offline",
        mobilePlatform: null,
        statusMessage: null,
        statusEmoji: null,
        timestamp: Date.now(),
      });
    }
  }

  // block a user
  static async blockUser(blockerId: number, blockedId: number): Promise<any> {
    // prevent self-blocking
    if (blockerId === blockedId) {
      throw new ApplicationError("invalid_parameters", "You cannot block yourself.", 400);
    }

    // check if blocked user exists
    const blocked = await User.findByPk(blockedId, {
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });
    if (!blocked) {
      throw new ApplicationError("user_not_found", "No user matches that ID.", 404);
    }

    // find or create friendship record
    let friendship = await Friendship.findOne({
      where: {
        [Op.or]: [
          { initiatorId: blockerId, recipientId: blockedId },
          { initiatorId: blockedId, recipientId: blockerId },
        ],
      },
    });

    if (friendship) {
      // a block is kept here only; someone elsewhere just sees the friendship end
      if (friendship.status !== FriendshipStatus.BLOCKED) {
        await FederationEvents.friendRemoved(blockerId, blockedId, friendship.guid);
      }
      // update existing to blocked
      friendship.status = FriendshipStatus.BLOCKED;
      // ensure the blocker is the initiator for clarity
      friendship.initiatorId = blockerId;
      friendship.recipientId = blockedId;
      await friendship.save();
    } else {
      // create new blocked relationship
      friendship = await Friendship.create({
        guid: generateGuid("friendship"),
        initiatorId: blockerId,
        recipientId: blockedId,
        status: FriendshipStatus.BLOCKED,
      });
    }

    await this.revokeFederatedPresence(blockerId, blockedId);
    // someone blocked sees the blocker offline, wherever they are
    await FederationEvents.presenceBetween(blockerId, blockedId);

    // return friendship with blocked user data
    const friendshipWithUser = await Friendship.findByPk(friendship.id, {
      include: [
        {
          model: User,
          as: "recipient",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    return this.transformFriendshipWithUser(friendshipWithUser, blockerId);
  }

  /**
   * Is there a block between these two users, in either direction?
   *
   * Symmetric on purpose: for the purpose of messaging it does not matter who
   * blocked whom, only that neither can reach the other.
   */
  static async isBlockedBetween(userIdA: number, userIdB: number): Promise<boolean> {
    if (userIdA === userIdB) return false;

    const block = await Friendship.findOne({
      where: {
        status: FriendshipStatus.BLOCKED,
        [Op.or]: [
          { initiatorId: userIdA, recipientId: userIdB },
          { initiatorId: userIdB, recipientId: userIdA },
        ],
      },
      attributes: ["id"],
    });

    return !!block;
  }

  /** everyone with a block between them and this user, in either direction */
  static async getBlockedPartnerIds(userId: number): Promise<Set<number>> {
    const blocks = await Friendship.findAll({
      where: {
        status: FriendshipStatus.BLOCKED,
        [Op.or]: [{ initiatorId: userId }, { recipientId: userId }],
      },
      attributes: ["initiatorId", "recipientId"],
    });

    const partners = new Set<number>();
    blocks.forEach((block) => {
      partners.add(block.initiatorId === userId ? block.recipientId : block.initiatorId);
    });

    return partners;
  }

  // unblock a user
  static async unblockUser(blockerId: number, blockedId: number): Promise<void> {
    const friendship = await Friendship.findOne({
      where: {
        initiatorId: blockerId,
        recipientId: blockedId,
        status: FriendshipStatus.BLOCKED,
      },
    });

    if (!friendship) {
      throw new Error("no block relationship found");
    }

    await friendship.destroy();
    await FederationEvents.presenceBetween(blockerId, blockedId);
  }

  // get all friends for a user (accepted friendships)
  static async getUserFriends(userId: number): Promise<any[]> {
    const friendships = await Friendship.findAll({
      where: {
        [Op.or]: [{ initiatorId: userId }, { recipientId: userId }],
        status: FriendshipStatus.ACCEPTED,
      },
      include: [
        {
          model: User,
          as: "initiator",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
        {
          model: User,
          as: "recipient",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    // map to return friendship with the friend user (full details)
    return friendships.map((friendship) => {
      const friendshipObj = friendship.toJSON();
      const friend = friendshipObj.initiatorId === userId ? friendshipObj.recipient : friendshipObj.initiator;

      // let transformToStandard handle the media transformation
      const transformed = UserService.transformToStandard(friend);

      return {
        id: friendshipObj.id,
        initiatorId: friendshipObj.initiatorId,
        recipientId: friendshipObj.recipientId,
        status: friendshipObj.status,
        user: transformed,
        createdAt: friendshipObj.createdAt,
        updatedAt: friendshipObj.updatedAt,
      };
    });
  }

  // get pending incoming friend requests
  static async getIncomingRequests(userId: number): Promise<any[]> {
    const requests = await Friendship.findAll({
      where: {
        recipientId: userId,
        status: FriendshipStatus.PENDING,
      },
      include: [
        {
          model: User,
          as: "initiator",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    return requests.map((request) => {
      return this.transformFriendshipWithSimpleUser(request, userId);
    });
  }

  // get pending outgoing friend requests
  static async getOutgoingRequests(userId: number): Promise<any[]> {
    const requests = await Friendship.findAll({
      where: {
        initiatorId: userId,
        status: FriendshipStatus.PENDING,
      },
      include: [
        {
          model: User,
          as: "recipient",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    return requests.map((request) => {
      return this.transformFriendshipWithSimpleUser(request, userId);
    });
  }

  // get blocked users
  static async getBlockedUsers(userId: number): Promise<any[]> {
    const blocks = await Friendship.findAll({
      where: {
        initiatorId: userId,
        status: FriendshipStatus.BLOCKED,
      },
      include: [
        {
          model: User,
          as: "recipient",
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    return blocks.map((block) => {
      return this.transformFriendshipWithSimpleUser(block, userId);
    });
  }

  // check friendship status between two users
  static async getFriendshipStatus(userId1: number, userId2: number): Promise<any> {
    const friendship = await Friendship.findOne({
      where: {
        [Op.or]: [
          { initiatorId: userId1, recipientId: userId2 },
          { initiatorId: userId2, recipientId: userId1 },
        ],
      },
    });

    if (!friendship) {
      return { status: "NONE", friendship: null };
    }

    return {
      status: friendship.status,
      friendship: {
        id: friendship.id,
        initiatorId: friendship.initiatorId,
        recipientId: friendship.recipientId,
        createdAt: friendship.createdAt,
      },
    };
  }
}
