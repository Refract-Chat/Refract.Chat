import { useEffect } from "react";
import { SocketEventType } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { deliveries } from "../lib/deliveries";

/**
 * Keeps `lib/deliveries` current: what the server says became of the messages
 * and friend requests this account sent to other instances, for the marks on
 * their rows (`DeliveryMark`). Draws nothing.
 */
export function DeliveryBridge() {
  const { user, instanceUrl, status } = useSession();
  const { socket } = useSocket();
  const userId = status === "signedIn" ? (user?.id ?? null) : null;

  // another account, or none, starts from what its own items carry
  useEffect(() => {
    deliveries.reset();
  }, [userId, instanceUrl]);

  useEffect(() => socket.on(SocketEventType.FEDERATION_DELIVERY_UPDATED, deliveries.heard), [socket]);

  return null;
}
