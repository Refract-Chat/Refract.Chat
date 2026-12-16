import { useEffect } from "react";
import { toast } from "sonner";
import { SocketEventType } from "@refract-chat/sdk";

import { useCurrentUser, useIsDoNotDisturb } from "../hooks/useCurrentUser";
import { useSocket } from "../contexts/SocketContext";

/**
 * Says so when a server this user was in is deleted, rather than letting it
 * vanish from the list with no explanation. The owner who deleted it already
 * knows. lib/stores/serverStore drops the server; this only announces it.
 */
export function ServerDeletedBridge(): null {
  const { socket } = useSocket();
  const currentUser = useCurrentUser();
  const isDoNotDisturb = useIsDoNotDisturb();

  useEffect(
    () =>
      socket.on(SocketEventType.SERVER_DELETED, (data: any) => {
        if (isDoNotDisturb()) return;
        const serverName = typeof data?.serverName === "string" ? data.serverName : null;
        if (!serverName) return;
        const deletedBy = data?.deletedBy;
        if (deletedBy?.id && deletedBy.id === currentUser?.id) return;

        toast(
          deletedBy?.username
            ? `${deletedBy.username} deleted ${serverName}`
            : `${serverName} was deleted by an instance admin`,
        );
      }),
    [socket, currentUser?.id],
  );

  return null;
}
