import { IFederationActivity } from "@refract-chat/sdk";

import FederationVoice from "../voice";

/** Calls in channels another instance owns, happening on its LiveKit. */
export default {
  "channel.live.updated": async (activity: IFederationActivity<"channel.live.updated">, instance: any) => {
    await FederationVoice.applyLive(instance, activity.payload.channelGuid, activity.payload.live);
  },

  "channel.call.ringing": async (activity: IFederationActivity<"channel.call.ringing">, instance: any) => {
    await FederationVoice.applyRinging(instance, activity.payload.channelGuid, activity.payload.caller);
  },

  "channel.call.cancelled": async (activity: IFederationActivity<"channel.call.cancelled">, instance: any) => {
    await FederationVoice.applyCancelled(instance, activity.payload.channelGuid, activity.payload.callerGuid);
  },

  /** something a call's owner did to one of our users in it */
  "channel.call.user": async (activity: IFederationActivity<"channel.call.user">, instance: any) => {
    await FederationVoice.applyCallUser(instance, activity.payload);
  },
};
