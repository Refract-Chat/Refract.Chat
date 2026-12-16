import { useSyncExternalStore } from "react";
import type { FederationDeliveriesByInstance, FederationDeliveryKind } from "@refract-chat/sdk";

import { deliveries } from "../lib/deliveries";

/** What was heard since it was loaded of where a message or friend request stands: see `lib/deliveries`. */
export function useDelivery(kind: FederationDeliveryKind, id: number): FederationDeliveriesByInstance | undefined {
  return useSyncExternalStore(deliveries.subscribe, () => deliveries.get(kind, id));
}
