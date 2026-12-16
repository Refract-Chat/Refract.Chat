import { ChannelType, IFederationActivity, SocketEventType } from "@refract-chat/sdk";

import database from "../../../models";
const { Channel, User } = database;

import ConfigLibrary from "../../lib/config";
import redisStorage from "../../redis/redis";
import ChannelService from "../../services/channel";
import PermissionService from "../../services/permission";
import SocketService from "../../services/socket";
import FederationEvents from "../events";

/**
 * Whether a buzz from someone elsewhere is taken: they must be in the
 * conversation and not blocked, and this instance's cooldown applies as it
 * would to one of ours. Their home claimed its own, but no one instance is
 * trusted to keep it for everyone.
 */
async function admits(channel: any, sender: any): Promise<boolean> {
  if (channel.type !== ChannelType.PRIVATE) return false;
  if (!(await PermissionService.isUserChannelMember(sender.id, channel.id))) return false;
  if (await ChannelService.messagingRefusal(channel.id, sender.id)) return false;
  const { cooldownSeconds } = ConfigLibrary.getBuzzConfig();
  return (await redisStorage.buzzCooldown.claim(sender.id, channel.id, cooldownSeconds)).allowed;
}

/** Shake the screens of our members of a conversation, as a buzz from one of ours does, unless buzz is off here. */
async function shake(channel: any, sender: any) {
  if (!ConfigLibrary.getBuzzConfig().enabled) return;
  await SocketService.emitToChannelExcept(channel.id, sender.id, SocketEventType.CHANNEL_BUZZ, {
    channelId: channel.id,
    channelGuid: channel.guid,
    sender: { id: sender.id, guid: sender.guid, username: sender.username },
    sentAt: Date.now(),
  });
}

/**
 * Buzzes in conversations across instances. The sender's home shakes its own
 * members and tells the conversation's owner, which shakes its own and tells
 * the instances of the rest. Nothing is stored.
 */
export default {
  /** someone of the sender's buzzed one of our conversations */
  "channel.buzz.sent": async (activity: IFederationActivity<"channel.buzz.sent">, instance: any) => {
    const [sender, channel] = await Promise.all([
      User.findOne({ where: { guid: activity.actor, instanceId: instance.id } }),
      Channel.findOne({ where: { guid: activity.payload.channelGuid, instanceId: null } }),
    ]);
    if (!sender || !channel || !(await admits(channel, sender))) return;
    await shake(channel, sender);
    await FederationEvents.buzzRelayed(channel, sender.guid, instance.baseUrl);
  },

  /** someone buzzed a conversation the sender owns */
  "channel.buzz": async (activity: IFederationActivity<"channel.buzz">, instance: any) => {
    const { channelGuid, senderGuid } = activity.payload;
    const [sender, channel] = await Promise.all([
      User.findOne({ where: { guid: senderGuid } }),
      Channel.findOne({ where: { guid: channelGuid, instanceId: instance.id } }),
    ]);
    // someone of ours buzzing is shaken here directly, never told back
    if (!sender?.instanceId || !channel || !(await admits(channel, sender))) return;
    await shake(channel, sender);
  },
};
