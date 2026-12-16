import { guidInstance } from "@refract-chat/sdk";

/**
 * Shape a server, channel or user for clients. One owned by another instance
 * carries that instance's domain as `instance`; the bookkeeping behind it
 * (which instance row, when it was last synced) stays on the server. Local
 * objects come out exactly as before.
 */
export function applyFederationFields<T>(target: T): T {
  const object = target as any;
  if (!object || typeof object !== "object") return target;
  if (object.instanceId) object.instance = guidInstance(object.guid);
  delete object.instanceId;
  delete object.remoteSyncedAt;
  delete object.remoteVersion;
  return target;
}
