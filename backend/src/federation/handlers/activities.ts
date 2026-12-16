import { IFederationActivity } from "@refract-chat/sdk";

import FederationActivities from "../activities";

/** What is open in the calls of channels another instance owns: the web apps a call opens together. */
export default {
  "channel.activity.updated": async (activity: IFederationActivity<"channel.activity.updated">, instance: any) => {
    await FederationActivities.applyUpdate(instance, activity.payload);
  },
};
