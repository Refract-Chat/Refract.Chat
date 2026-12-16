import { useEffect } from "react";
import { AppState } from "react-native";
import { ConnectionState, RoomEvent, Track, type RemoteParticipant } from "livekit-client";

import { useCall } from "../contexts/CallContext";
import { navigationRef } from "../navigation/ref";

// The desktop's stream-viewer protocol. Mobile only receives screen shares.
const TOPIC = "refract.stream-viewers";
interface WatchingMessage {
  watching: string[];
  sync?: boolean;
  snapshot?: boolean;
}

/** Keep answering sync requests even while the call screen is closed. */
export function useStreamViewerReporting(): void {
  const { room, channelId } = useCall();

  useEffect(() => {
    if (!room || channelId === null) return;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let foreground = AppState.currentState === "active";
    let sent: string | null = null;
    let synced = false;
    let disposed = false;

    const canSend = () =>
      room.state === ConnectionState.Connected && room.localParticipant.permissions?.canPublishData === true;
    const watching = (): string[] => {
      const route = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
      if (!foreground || route?.name !== "VoiceStage" || route.params.channelId !== channelId) return [];
      return [...room.remoteParticipants.values()]
        .filter((participant) => {
          const publication = participant.getTrackPublication(Track.Source.ScreenShare);
          return publication?.isSubscribed && publication.track && !publication.isMuted;
        })
        .map((participant) => participant.identity)
        .sort();
    };
    const publish = (message: WatchingMessage, destination?: string) => {
      if (!canSend()) return;
      const key = JSON.stringify(message.watching);
      void room.localParticipant
        .publishData(encoder.encode(JSON.stringify(message)), {
          reliable: true,
          topic: TOPIC,
          ...(destination ? { destinationIdentities: [destination] } : {}),
        })
        .catch((error: unknown) => {
          if (disposed) return;
          if (!destination && sent === key) {
            sent = null;
            synced = false;
          }
          console.warn("failed to report stream viewers", error);
        });
    };
    const refresh = () => {
      if (!canSend()) {
        synced = false;
        return;
      }
      const current = watching();
      const key = JSON.stringify(current);
      if (synced && sent === key) return;
      const sync = !synced;
      sent = key;
      synced = true;
      publish(sync ? { watching: current, sync: true } : { watching: current });
    };
    const received = (
      payload: Uint8Array,
      participant: RemoteParticipant | undefined,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic !== TOPIC || !participant || payload.byteLength > 16 * 1024 || !canSend()) return;
      try {
        const message: unknown = JSON.parse(decoder.decode(payload));
        if (!message || typeof message !== "object") return;
        const { sync, watching: reported } = message as Record<string, unknown>;
        if (
          sync !== true ||
          !Array.isArray(reported) ||
          reported.length > 64 ||
          !reported.every((identity) => typeof identity === "string" && identity.length > 0 && identity.length <= 128)
        )
          return;
        publish({ watching: watching(), snapshot: true }, participant.identity);
      } catch {
        // Other participants can send arbitrary data; only well-formed sync requests need a reply.
      }
    };

    const events = [
      RoomEvent.ConnectionStateChanged,
      RoomEvent.ParticipantPermissionsChanged,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackUnpublished,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.TrackSubscriptionStatusChanged,
    ] as const;
    events.forEach((event) => room.on(event, refresh));
    room.on(RoomEvent.DataReceived, received);
    const offState = navigationRef.addListener("state", refresh);
    const offReady = navigationRef.addListener("ready", refresh);
    const appState = AppState.addEventListener("change", (state) => {
      foreground = state === "active";
      refresh();
    });
    refresh();

    return () => {
      disposed = true;
      events.forEach((event) => room.off(event, refresh));
      room.off(RoomEvent.DataReceived, received);
      offState();
      offReady();
      appState.remove();
      if (sent !== null && sent !== "[]") publish({ watching: [] });
    };
  }, [room, channelId]);
}
