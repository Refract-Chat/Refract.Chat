import { IFederationActivity, SocketEventType } from "@refract-chat/sdk";

import database from "../../../models";
const { Channel, User } = database;

import redisStorage from "../../redis/redis";
import SocketController from "../../controllers/socket";
import PermissionService from "../../services/permission";
import SocketService from "../../services/socket";
import FederationShadows from "../shadows";

/**
 * Who is typing. The channel's owner keeps the list: someone typing in a copy
 * tells it through their own instance, and it sends the whole list to every
 * instance that can see the channel. Held in Redis only, never stored.
 */
export default {
  /** someone from the sender typing in one of our channels, checked as anyone here would be */
  "channel.typing.set": async (activity: IFederationActivity<"channel.typing.set">, instance: any) => {
    const { channelGuid, typing } = activity.payload;
    const [user, channel] = await Promise.all([
      User.findOne({ where: { guid: activity.actor, instanceId: instance.id } }),
      Channel.findOne({ where: { guid: channelGuid, instanceId: null } }),
    ]);
    if (!user || !channel) return;
    if (typing && !(await PermissionService.isUserChannelMember(user.id, channel.id))) return;
    await SocketController.setTyping(user, channel, typing);
  },

  /** who is typing in a channel the sender owns, as it holds it */
  "channel.typing.updated": async (activity: IFederationActivity<"channel.typing.updated">, instance: any) => {
    const { channelGuid, users } = activity.payload;
    const channel = await Channel.findOne({ where: { guid: channelGuid, instanceId: instance.id } });
    if (!channel) return;
    const ids = await FederationShadows.userIdsByGuid(users.map((user) => user.userGuid));
    // The live lane can overtake the server/member snapshot lane. Resolve an
    // unknown person from their own instance instead of dropping their typing.
    await Promise.all(
      users
        .filter((user) => !ids.has(user.userGuid))
        .map(async (user) => {
          const resolved = await FederationShadows.resolveUser(instance, user.userGuid);
          if (resolved) ids.set(user.userGuid, resolved.id);
        }),
    );
    const typing = users.flatMap((user) => {
      const userId = ids.get(user.userGuid);
      return userId ? [{ userId, userGuid: user.userGuid, username: user.username }] : [];
    });
    const live = await redisStorage.channelLive.setTypingUsers(channel.id, typing, channel.guid, channel.serverId);
    await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_TYPING, {
      channelId: channel.id,
      typing: live.typing,
      timestamp: Date.now(),
    });
  },
};
