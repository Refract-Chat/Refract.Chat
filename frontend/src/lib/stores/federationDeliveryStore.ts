import { SocketEventType, type IFederationDeliveryUpdate } from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";

/**
 * Where the friend requests and messages this user sent stand at other
 * instances, as the server reports each change while the app is open: by kind
 * and id, then by instance. What an item carried when loaded (`delivery`) is
 * the starting point; this is what changed since.
 */
export type DeliveryKey = `${IFederationDeliveryUpdate["kind"]}:${number}`;
export type DeliveryByInstance = Readonly<Record<string, IFederationDeliveryUpdate>>;

const deliveries = createKeyedStore<DeliveryKey, DeliveryByInstance>();

export const deliveryKey = (kind: IFederationDeliveryUpdate["kind"], id: number): DeliveryKey => `${kind}:${id}`;

function events() {
  return {
    [SocketEventType.FEDERATION_DELIVERY_UPDATED]: (update: IFederationDeliveryUpdate) => {
      if (!update?.domain || !Number.isFinite(update.id)) return;
      const key = deliveryKey(update.kind, update.id);
      deliveries.set(key, { ...deliveries.get(key), [update.domain]: update });
    },
  };
}

export const federationDeliveryStore = {
  subscribe: deliveries.subscribe,
  get: deliveries.get,
  events,
  clear: deliveries.clear,
};
