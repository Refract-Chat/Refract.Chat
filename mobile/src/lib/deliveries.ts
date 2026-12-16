import {
  displayInstanceDomain,
  FEDERATION_DELIVERY_LABELS,
  federationDeliveryLook,
  federationDeliveryMark,
  type FederationDeliveriesByInstance,
  type FederationDeliveryKind,
  type FederationDeliveryLook,
  type IFederationDeliveryUpdate,
  type IQueuedMessage,
} from "@refract-chat/sdk";

/**
 * Where what this account sent stands at other instances, as the server tells
 * it while the app is open (`FEDERATION_DELIVERY_UPDATED`): by kind and id,
 * then by instance, as the web's federationDeliveryStore keeps it. What an
 * item carried when loaded (`delivery`) is the starting point; this is what
 * changed since.
 *
 * One for the whole app, so a message's row and a friend request's read the
 * same thing wherever they are drawn, and what is heard of a message before
 * its row exists (the answer to its send can come second) is not lost.
 * `components/DeliveryBridge` keeps it current from the socket; a row reads
 * it with `hooks/useDelivery`.
 */
let held = new Map<string, FederationDeliveriesByInstance>();
const listeners = new Set<() => void>();
const keyOf = (kind: FederationDeliveryKind, id: number) => `${kind}:${id}`;
const changed = () => listeners.forEach((listener) => listener());

export const deliveries = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: (kind: FederationDeliveryKind, id: number): FederationDeliveriesByInstance | undefined =>
    held.get(keyOf(kind, id)),

  /** What the server said became of something sent. */
  heard(update: IFederationDeliveryUpdate): void {
    if (!update?.domain || !Number.isFinite(update.id)) return;
    const key = keyOf(update.kind, update.id);
    const known = held.get(key);
    // events can come out of order: the later word of an instance stands
    if (known?.[update.domain] && known[update.domain].at > update.at) return;
    held.set(key, { ...known, [update.domain]: update });
    changed();
  },

  /** Another account, or none: what the last one sent is not this one's. */
  reset(): void {
    if (held.size === 0) return;
    held = new Map();
    changed();
  },
};

/** What a row shows of where something sent stands: a mark, and what a tap on it says. */
export interface DeliveryMarkView {
  look: FederationDeliveryLook;
  /** what the mark is called: for a screen reader, and the heading of what a tap says */
  label: string;
  /** where it stands at each instance, a line each; for a message still held here, why it waits */
  detail: string;
}

/**
 * The mark for something sent, or null when it went to no other instance:
 * the web's FederationDeliveryBadge, in words. `clock` writes a time of day.
 */
export function deliveryMarkView(
  loaded: readonly IFederationDeliveryUpdate[] | undefined,
  live: FederationDeliveriesByInstance | undefined,
  queued: IQueuedMessage | null | undefined,
  clock: (at: number) => string,
): DeliveryMarkView | null {
  const mark = federationDeliveryMark(loaded, live, queued);
  if (!mark) return null;
  const { look, label } = mark;
  if (queued) {
    const instance = displayInstanceDomain(queued.domain);
    const detail =
      queued.state === "failed"
        ? `Not sent to ${instance}${queued.message ? `: ${queued.message}` : "."}`
        : `Waiting for ${instance}, which can't be reached. It is sent as soon as it answers, and kept until ${clock(queued.expiresAt)}.`;
    return { look, label, detail };
  }
  const detail = mark.instances
    .map(
      (update) =>
        `${FEDERATION_DELIVERY_LABELS[federationDeliveryLook(update.state)]} to ${displayInstanceDomain(update.domain)}`,
    )
    .join("\n");
  return { look, label, detail };
}
