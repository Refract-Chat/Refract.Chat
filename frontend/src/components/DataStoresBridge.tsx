import { useEffect } from "react";

import { useAuth } from "../contexts/AuthContext";
import { useSocket } from "../contexts/SocketContext";
import { dataStores } from "../lib/stores";
import { dispatch, storeRoutes } from "../lib/stores/dispatch";
import { fetchScheduler } from "../lib/stores/fetchScheduler";
import { messageLinks } from "../lib/messageLinks";

/**
 * The one bridge for every data store (lib/stores): it subscribes once to each
 * socket event any store follows, for the signed-in session, and hands it to
 * the dispatcher, which applies it to every store that follows it and renders
 * their readers once. It empties every store, and drops every read waiting to
 * happen, when that user changes, since what they hold are answers for one
 * viewer. DataBootstrap mounts it, so the app and every test harness with data
 * have it. It renders nothing, and its effects run again only when the socket
 * or the user changes.
 */
export function DataStoresBridge(): null {
  const { socket } = useSocket();
  const { user } = useAuth();
  const userId = user?.id ?? null;

  useEffect(() => {
    fetchScheduler.clear();
    dataStores.forEach((store) => store.clear());
    messageLinks.clear();
  }, [userId]);

  useEffect(() => {
    const routes = storeRoutes(dataStores, { userId });
    const unsubscribes = [...routes].map(([event, handlers]) =>
      socket.on(event, (payload: unknown) => dispatch(handlers, payload)),
    );
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [socket, userId]);

  return null;
}
