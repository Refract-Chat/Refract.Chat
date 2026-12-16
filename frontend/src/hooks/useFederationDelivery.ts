import {
  federationDeliveryMark,
  type FederationDeliveryMark,
  type IFederationDeliveryUpdate,
  type IQueuedMessage,
} from "@refract-chat/sdk";

import { deliveryKey, federationDeliveryStore } from "../lib/stores/federationDeliveryStore";
import { useStoreValue } from "./useStoreValue";

/**
 * Where something this person sent to other instances stands, kept current:
 * what it carried when loaded (`loaded`), then what the server said since
 * (lib/stores/federationDeliveryStore). Null for what went to no other
 * instance. `queued` is a message our own instance still holds for another.
 */
export function useFederationDeliveryMark(
  kind: IFederationDeliveryUpdate["kind"],
  id: number,
  loaded?: IFederationDeliveryUpdate[],
  queued?: IQueuedMessage,
): FederationDeliveryMark | null {
  const live = useStoreValue(federationDeliveryStore, deliveryKey(kind, id));
  return federationDeliveryMark(loaded, live, queued);
}
