import { IFederationActivity, guidInstance } from "@refract-chat/sdk";

import FederationMessages from "../messages";
import FederationOutgoing from "../outgoing";
import FederationPolicy from "../policy";

/** Messages in channels another instance owns, as it stores them. */
export default {
  "message.created": async (activity: IFederationActivity<"message.created">, instance: any) => {
    const { message, author } = activity.payload;
    const applied = await FederationMessages.apply(instance, message, author, { live: true });
    await FederationMessages.announce(applied);
    // One of ours that its owner stored although its answer to us was lost: if we were still holding
    // it to send again, it has arrived, and its writer sees the message rather than one that waits
    if (applied && message.authorGuid && FederationPolicy.isLocal(guidInstance(message.authorGuid))) {
      await FederationOutgoing.settled(message.guid, () => FederationMessages.projected(applied.id));
    }
  },

  "message.updated": async (activity: IFederationActivity<"message.updated">, instance: any) => {
    await FederationMessages.announce(
      await FederationMessages.apply(instance, activity.payload.message, null, { live: true }),
    );
  },

  "message.deleted": async (activity: IFederationActivity<"message.deleted">, instance: any) => {
    const { messageGuid, channelGuid } = activity.payload;
    await FederationMessages.removeCopy(instance, messageGuid, channelGuid);
  },
};
