import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent, Track, type RemoteParticipant } from "livekit-client";

import { useLivekit } from "../contexts/LivekitContext";
import { appAudio } from "../lib/audio";
import {
  decodeWatching,
  encodeWatching,
  sameList,
  sameViewers,
  shownStreams,
  STREAM_VIEWERS_TOPIC,
  viewersBySharer,
  type WatchingMessage,
} from "../lib/streamViewers";

/**
 * Tells the call whose screen shares this client is watching, and gathers
 * what everyone else says, so each stream can show who is watching it.
 *
 * Watching means receiving the share and having it on screen: a stream
 * subscribed to but not drawn anywhere (the viewer is reading another channel,
 * say) does not count.
 */
export function StreamViewersBridge(): null {
  const room = useRoomContext();
  const { _setStreamViewers } = useLivekit();

  useEffect(() => {
    if (!room) return;

    const watchingByViewer = new Map<string, string[]>();
    let sent: string[] | null = null;
    // whether this connection has asked everyone for their lists yet
    let synced = false;
    let viewers: Record<string, string[]> = {};
    let initialViewers = new Set(room.remoteParticipants.keys());
    let sharedTrackSid: string | undefined;
    let wasConnected = room.state === ConnectionState.Connected;

    const sharing = () => {
      const publication = room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
      return room.state === ConnectionState.Connected &&
        !publication?.isMuted &&
        publication?.track?.mediaStreamTrack.readyState === "live"
        ? publication.trackSid
        : undefined;
    };

    // data needs the permissions the backend grants once it has checked the
    // join; until then publishing would only be refused
    const canSend = () =>
      room.state === ConnectionState.Connected && room.localParticipant.permissions?.canPublishData === true;

    const localWatching = () =>
      [...room.remoteParticipants.values()]
        .filter(
          (participant) =>
            participant.getTrackPublication(Track.Source.ScreenShare)?.isSubscribed &&
            shownStreams.has(participant.identity),
        )
        .map((participant) => participant.identity)
        .sort();

    const publish = (message: WatchingMessage, to?: string[]) => {
      room.localParticipant
        .publishData(encodeWatching(message), {
          reliable: true,
          topic: STREAM_VIEWERS_TOPIC,
          destinationIdentities: to,
        })
        .catch((error) => console.warn("[stream viewers] could not send:", error));
    };

    const refresh = () => {
      const local = room.localParticipant.identity;
      const connected = room.state === ConnectionState.Connected;
      if (!connected || !wasConnected) {
        synced = false;
        sent = null;
        watchingByViewer.clear();
        initialViewers = new Set(room.remoteParticipants.keys());
      }
      wasConnected = connected;
      const share = sharing();
      if (share !== sharedTrackSid) {
        // A stopped/replaced share has no audience yet. Late unsubscribe
        // reports from its old viewers must not become leave notifications.
        sharedTrackSid = share;
        for (const [viewer, watching] of watchingByViewer)
          watchingByViewer.set(
            viewer,
            watching.filter((identity) => identity !== local),
          );
        // Replacing the capture does not change peers' watched identity lists.
        // Ask for fresh snapshots so their existing subscriptions reappear.
        if (share) synced = false;
      }
      const watching = localWatching();
      if (local) watchingByViewer.set(local, watching);

      if (canSend()) {
        if (!synced) {
          synced = true;
          sent = watching;
          publish({ watching, sync: true });
        } else if (!sent || !sameList(sent, watching)) {
          sent = watching;
          publish({ watching });
        }
      }

      const present = [local, ...[...room.remoteParticipants.values()].map((participant) => participant.identity)];
      const next = viewersBySharer(watchingByViewer, present);
      if (!sameViewers(viewers, next)) {
        viewers = next;
        _setStreamViewers(next);
      }
    };

    const received = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      // a packet without a participant came from the server, not a viewer
      if (topic !== STREAM_VIEWERS_TOPIC || !participant) return;
      const message = decodeWatching(payload);
      if (!message) return;

      refresh();
      const previous = watchingByViewer.get(participant.identity);
      const snapshot = initialViewers.delete(participant.identity) || message.snapshot || (message.sync && !!previous);
      const local = room.localParticipant.identity;
      watchingByViewer.set(participant.identity, message.watching);
      // they have just arrived and know nothing yet; answer them alone
      if (message.sync && canSend()) publish({ watching: localWatching(), snapshot: true }, [participant.identity]);
      if (
        sharedTrackSid &&
        !snapshot &&
        participant.identity !== local &&
        room.remoteParticipants.has(participant.identity)
      ) {
        const before = previous?.includes(local) ?? false;
        const after = message.watching.includes(local);
        if (before !== after) appAudio.play(after ? "streamJoin" : "streamLeave", { interrupt: true });
      }
      refresh();
    };

    const left = (participant: RemoteParticipant) => {
      refresh();
      const wasWatching = watchingByViewer.get(participant.identity)?.includes(room.localParticipant.identity);
      watchingByViewer.delete(participant.identity);
      initialViewers.delete(participant.identity);
      if (sharedTrackSid && wasWatching) appAudio.play("streamLeave", { interrupt: true });
      refresh();
    };

    // messages sent while the connection was down are gone, so ask again
    const reconnected = () => {
      synced = false;
      watchingByViewer.clear();
      initialViewers = new Set(room.remoteParticipants.keys());
      refresh();
    };

    const refreshEvents = [
      RoomEvent.ConnectionStateChanged,
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantPermissionsChanged,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      // fires as soon as "stop watching" is pressed, before the server answers
      RoomEvent.TrackSubscriptionStatusChanged,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ] as const;

    for (const event of refreshEvents) room.on(event, refresh);
    room.on(RoomEvent.DataReceived, received);
    room.on(RoomEvent.ParticipantDisconnected, left);
    room.on(RoomEvent.Reconnected, reconnected);
    const stopWatchingShown = shownStreams.subscribe(refresh);
    refresh();

    return () => {
      for (const event of refreshEvents) room.off(event, refresh);
      room.off(RoomEvent.DataReceived, received);
      room.off(RoomEvent.ParticipantDisconnected, left);
      room.off(RoomEvent.Reconnected, reconnected);
      stopWatchingShown();
      _setStreamViewers({});
    };
  }, [room, _setStreamViewers]);

  return null;
}
