import { useEffect } from "react";
import { toast } from "sonner";
import { SocketEventType } from "@refract-chat/sdk";

import { useSocket } from "../contexts/SocketContext";
import { selectionStore } from "../lib/stores/selectionStore";

/**
 * Says so when someone adds this user to a server outright - an instant
 * invite, which needs no accepting.
 *
 * Without this a server just appears in the list with nothing to say where it
 * came from. Accepting an invite yourself joins the same way but carries no
 * `addedBy`, so it is not announced back to you. lib/stores/serverStore reads
 * the list again; this only announces it.
 */
export function ServerJoinedBridge(): null {
  const { socket } = useSocket();
  const { selectServer } = selectionStore;

  useEffect(
    () =>
      socket.on(SocketEventType.SERVER_JOINED, (data: any) => {
        const serverId = Number(data?.server?.id);
        const serverName = typeof data?.server?.name === "string" ? data.server.name : null;
        const addedBy = typeof data?.addedBy?.username === "string" ? data.addedBy.username : null;
        if (!serverId || !serverName || !addedBy) return;

        toast.success(`${addedBy} added you to ${serverName}`, {
          action: { label: "Open", onClick: () => selectServer(serverId) },
        });
      }),
    [socket, selectServer],
  );

  return null;
}
