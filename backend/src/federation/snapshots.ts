import { IFederationActivity } from "@refract-chat/sdk";

import { createActivity } from "./outbox";

/**
 * The current state of servers and conversations we own, as sent to the
 * instances that hold copies of them. Built when a queued delivery is sent,
 * not when it was queued.
 */
export default class FederationSnapshots {
  /** The activity to deliver for a queued snapshot, or null when there is nothing to send. */
  static async activityFor(
    kind: "server" | "channel",
    id: number,
    domain: string,
  ): Promise<IFederationActivity | null> {
    if (kind === "server") {
      const FederationServers = require("./servers").default as typeof import("./servers").default;
      const snapshot = await FederationServers.buildSnapshot(id, domain);
      return snapshot ? createActivity("server.snapshot", { snapshot }) : null;
    }
    const FederationChannels = require("./channels").default as typeof import("./channels").default;
    const snapshot = await FederationChannels.buildSnapshot(id);
    return snapshot ? createActivity("channel.snapshot", { snapshot }) : null;
  }
}
