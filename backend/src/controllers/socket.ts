import { appLogger } from "../middleware/logging";

import { SocketEventType } from "@refract-chat/sdk";

import SocketService from "../services/socket";
import UserService from "../services/user";
import ChannelService from "../services/channel";
import PermissionService from "../services/permission";
import FederationEvents from "../federation/events";

import redisStorage from "../redis/redis";
import type { DeviceActivity } from "../redis/userLive";

const mobilePresenceUpdates = new Map<number, Promise<void>>();

export default class SocketController {
  /** Device changes do not rewrite the user's chosen availability. */
  static refreshMobilePresence(userId: number, activity?: DeviceActivity): Promise<void> {
    const previous = mobilePresenceUpdates.get(userId) ?? Promise.resolve();
    const pending = previous
      .catch(() => undefined)
      .then(async () => {
        if (activity) await redisStorage.userLive.rememberActiveDevice(userId, activity);
        await this.updateMobilePresence(userId);
      });
    mobilePresenceUpdates.set(userId, pending);
    void pending
      .finally(() => {
        if (mobilePresenceUpdates.get(userId) === pending) mobilePresenceUpdates.delete(userId);
      })
      .catch(() => undefined);
    return pending;
  }

  private static async updateMobilePresence(userId: number) {
    const current =
      (await redisStorage.userLive.getUserLive(userId)) ?? (await UserService.getUserWithStandardFields(userId));
    if (current.activeStatus !== "online") return;
    const mobilePlatform = await SocketService.getMobilePlatform(userId);
    if ((current.mobilePlatform ?? null) === mobilePlatform) return;
    const updated = await UserService.updateUser(userId, { mobilePlatform });
    if (!updated) return;
    await redisStorage.userLive.setUserLive(userId, updated);
    const statusUpdate = UserService.extractStatusUpdate(userId, updated);
    await SocketService.emitToUser(userId, SocketEventType.USER_STATUS, statusUpdate);
    await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_STATUS, statusUpdate);
  }

  // handle user socket connection
  static async handleConnect(userId: number) {
    try {
      // check if user exists
      const user = await UserService.getById(userId);
      if (!user) {
        appLogger.warn("socket connection for non-existent user", `userId: ${userId}`);
        return;
      }

      // online, unless they chose idle, do not disturb or invisible
      const updatedUser = await UserService.updateUser(userId, {
        activeStatus: (await UserService.getChosenStatus(userId)) ?? "online",
      });
      if (!updatedUser) {
        appLogger.warn("failed to update user status", `userId: ${userId}`);
        return;
      }

      // cache updated user
      await redisStorage.userLive.setUserLive(userId, updatedUser);

      // notify the user themselves that they came online
      const statusUpdate = UserService.extractStatusUpdate(userId, updatedUser);
      await SocketService.emitToUser(userId, SocketEventType.USER_STATUS, statusUpdate);

      // broadcast status to friends, server members, and dm members
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_STATUS, statusUpdate);

      appLogger.info("socket connected", `userId: ${userId}`);
    } catch (error) {
      appLogger.error("failed to handle socket connect", error);
      console.error("failed to handle socket connect", error);
      console.trace();
    }
  }

  // handle user socket disconnection
  static async handleDisconnect(userId: number) {
    try {
      await mobilePresenceUpdates.get(userId)?.catch(() => undefined);
      // A reconnect may have completed while the last activity write drained.
      if ((await SocketService.getConnectedUserIds([userId])).length) return;
      await redisStorage.userLive.removeLastActiveDevice(userId);
      // update user activeStatus to offline
      const updatedUser = await UserService.updateUser(userId, { activeStatus: "offline" });
      if (!updatedUser) {
        appLogger.warn("failed to update user status", `userId: ${userId}`);
        return;
      }

      // cache updated user
      await redisStorage.userLive.setUserLive(userId, updatedUser);

      // broadcast status to friends, server members, and dm members
      const statusUpdate = UserService.extractStatusUpdate(userId, updatedUser);
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_STATUS, statusUpdate);

      appLogger.info("socket disconnected", `userId: ${userId}`);
    } catch (error) {
      appLogger.error("failed to handle socket disconnect", error);
    }
  }

  /**
   * handle user typing start - validate membership, update redis, broadcast to channel
   */
  static async handleTypingStart(userId: number, channelId: number) {
    try {
      const user = await UserService.getById(userId);
      if (!user) return;

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        appLogger.warn("typing event for non-existent channel", `channelId: ${channelId}`);
        return;
      }

      // validate user is member of channel or server
      const isMember = await PermissionService.isUserChannelMember(userId, channelId);
      if (!isMember) {
        appLogger.warn("typing event from non-member", `userId: ${userId}, channelId: ${channelId}`);
        return;
      }

      await SocketController.setTyping(user, channel, true);
      // a channel elsewhere: its owner tells everyone, and its list comes back here
      if (channel.instanceId) await FederationEvents.typingSet(user, channel, true);

      appLogger.debug("user typing started", `userId: ${userId}, channelId: ${channelId}`);
    } catch (error) {
      appLogger.error("failed to handle typing start", error);
    }
  }

  /**
   * handle user typing stop - update redis, broadcast to channel
   */
  static async handleTypingStop(userId: number, channelId: number) {
    try {
      const user = await UserService.getById(userId);
      if (!user) return;

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        appLogger.warn("typing stop event for non-existent channel", `channelId: ${channelId}`);
        return;
      }

      await SocketController.setTyping(user, channel, false);
      if (channel.instanceId) await FederationEvents.typingSet(user, channel, false);

      appLogger.debug("user typing stopped", `userId: ${userId}, channelId: ${channelId}`);
    } catch (error) {
      appLogger.error("failed to handle typing stop", error);
    }
  }

  /**
   * Add someone to a channel's typing list, or take them off it, and tell the
   * channel. The caller has checked they may type there: one of our users
   * here, or someone from elsewhere whose instance told us.
   */
  static async setTyping(user: any, channel: any, typing: boolean) {
    const updatedChannel = typing
      ? await redisStorage.channelLive.addTypingUser(
          channel.id,
          { userId: user.id, userGuid: user.guid, username: user.username },
          channel.guid,
          channel.serverId,
        )
      : await redisStorage.channelLive.removeTypingUser(channel.id, user.id);
    if (!updatedChannel) return;

    await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_TYPING, {
      channelId: Number(channel.id),
      typing: updatedChannel.typing,
      timestamp: Date.now(),
    });
  }
}
