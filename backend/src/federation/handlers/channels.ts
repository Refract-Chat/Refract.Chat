import { IFederationActivity } from "@refract-chat/sdk";

import redisStorage from "../../redis/redis";
import FederationChannels from "../channels";

/** DMs and group chats another instance owns that some of our users are in. */
export default {
  "channel.snapshot": async (activity: IFederationActivity<"channel.snapshot">, instance: any) => {
    // sent before the conversation was deleted, and arriving after
    if (await redisStorage.federation.isTombstoned(activity.payload.snapshot.channel.guid)) return;
    await FederationChannels.applySnapshot(instance, activity.payload.snapshot);
  },

  /** some of the sender's people we put in a conversation of ours that their instance won't have them in */
  "channel.members.declined": async (activity: IFederationActivity<"channel.members.declined">, instance: any) => {
    await FederationChannels.declined(instance, activity.payload.channelGuid, activity.payload.userGuids);
  },

  "channel.removed": async (activity: IFederationActivity<"channel.removed">, instance: any) => {
    const { channelGuid, userGuids } = activity.payload;
    if (userGuids === null) await redisStorage.federation.tombstone(channelGuid);
    await FederationChannels.removeMembers(instance, channelGuid, userGuids);
  },
};
