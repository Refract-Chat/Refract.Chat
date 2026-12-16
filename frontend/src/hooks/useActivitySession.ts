import { useEffect, useSyncExternalStore } from "react";
import { api, SocketEventType, type ActivitySessionUpdatedEvent } from "@refract-chat/sdk";

import { useSocket } from "../contexts/SocketContext";
import { useInstanceConfig } from "./useInstanceConfig";
import { activitySessions } from "../lib/activities";

/**
 * The activity open in a call, if any, kept current: read once when the call
 * is shown and again after a reconnect, then from the socket as people
 * start, join, leave and end it, or the call itself ends.
 */
export function useActivitySession(channelId: number | null | undefined) {
  const { socket } = useSocket();
  const { activitiesSupported } = useInstanceConfig();
  const session = useSyncExternalStore(activitySessions.subscribe, () => activitySessions.get(channelId));

  useEffect(() => {
    // Older backends do not have these routes. Wait for instance details
    // rather than probing an unavailable endpoint on every channel change.
    if (!activitiesSupported || channelId == null) return;
    let current = true;
    let revision = 0;
    const offChanges = activitySessions.subscribe((change) => {
      if (change.channelId === channelId) revision++;
    });
    const load = () => {
      const requestedAt = revision;
      return api.activity.getSession(channelId).then(
        ({ session }) => {
          // A delayed snapshot must not overwrite a live start/stop received meanwhile.
          if (current && revision === requestedAt) activitySessions.set(channelId, session, "snapshot");
        },
        // left as it was: the socket still brings changes
        () => undefined,
      );
    };
    void load();
    const offConnect = socket.on("connect", () => void load());
    return () => {
      current = false;
      offChanges();
      offConnect();
    };
  }, [socket, channelId, activitiesSupported]);

  useEffect(() => {
    if (!activitiesSupported) return;
    const offUpdated = socket.on(SocketEventType.ACTIVITY_SESSION_UPDATED, (event: ActivitySessionUpdatedEvent) => {
      if (Number.isSafeInteger(event?.channelId)) activitySessions.set(event.channelId, event.session ?? null);
    });
    const offFinished = socket.on(SocketEventType.CHANNEL_ROOM_FINISHED, (event: { channelId?: number }) => {
      if (Number.isSafeInteger(event?.channelId)) activitySessions.set(event.channelId!, null);
    });
    return () => {
      offUpdated();
      offFinished();
    };
  }, [socket, activitiesSupported]);

  return activitiesSupported ? session : null;
}
