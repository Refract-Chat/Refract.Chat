import type { FederationDeliveryState, IFederationDeliveryUpdate, IQueuedMessage } from "./types/federation.js";

/**
 * What a sender is shown of where something they sent to other instances
 * stands (see IFederationDeliveryUpdate), the same in every client: on its
 * way, taken, or not.
 */
export type FederationDeliveryLook = "failed" | "sending" | "delivered";

/** Why it is still on its way is for admins; the sender only sees that it is. */
export function federationDeliveryLook(state: FederationDeliveryState): FederationDeliveryLook {
  return state === "failed" ? "failed" : state === "delivered" ? "delivered" : "sending";
}

/** What each is called, of one instance ("Delivered to chat.example") or of the whole. */
export const FEDERATION_DELIVERY_LABELS: Record<FederationDeliveryLook, string> = {
  failed: "Not delivered",
  sending: "Sending",
  delivered: "Delivered",
};

/** The worst of them is what shows. */
const WORST: FederationDeliveryLook[] = ["failed", "sending", "delivered"];

/** What was heard of something sent since it was loaded, by instance. */
export type FederationDeliveriesByInstance = Readonly<Record<string, IFederationDeliveryUpdate>>;

export interface FederationDeliveryMark {
  look: FederationDeliveryLook;
  /** what the mark is called */
  label: string;
  /** where it stands at each instance, the latest word of each; none for a message still held here */
  instances: IFederationDeliveryUpdate[];
}

/**
 * The mark for something sent to other instances, or null when it went to
 * none. `loaded` is what the item carried when loaded (`delivery`) and `live`
 * what was heard since (`FEDERATION_DELIVERY_UPDATED`), the latest per
 * instance winning. `queued` is a message the sender's own instance still
 * holds for another that can't be reached: it waits, or was given up on,
 * rather than being on its way.
 */
export function federationDeliveryMark(
  loaded: readonly IFederationDeliveryUpdate[] | undefined,
  live: FederationDeliveriesByInstance | undefined,
  queued?: Pick<IQueuedMessage, "state"> | null,
): FederationDeliveryMark | null {
  if (queued) {
    const failed = queued.state === "failed";
    return { look: failed ? "failed" : "sending", label: failed ? "Not sent" : "Waiting to send", instances: [] };
  }
  const byDomain = new Map<string, IFederationDeliveryUpdate>();
  for (const update of [...(loaded ?? []), ...Object.values(live ?? {})]) {
    const known = byDomain.get(update.domain);
    if (!known || update.at >= known.at) byDomain.set(update.domain, update);
  }
  const instances = [...byDomain.values()];
  const look = WORST.find((candidate) =>
    instances.some((update) => federationDeliveryLook(update.state) === candidate),
  );
  return look ? { look, label: FEDERATION_DELIVERY_LABELS[look], instances } : null;
}
