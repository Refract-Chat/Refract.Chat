import { useEffect, useRef, useState } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent } from "livekit-client";
import { ENTRANCE_SOUND_ATTRIBUTE } from "@refract-chat/sdk";

import { useLivekit } from "../contexts/LivekitContext";
import { useLiveChannel } from "../hooks/useLiveChannels";
import { ENTRANCE_WINDOW_MS } from "../lib/entranceSound";
import { canPlaySounds, soundboardPlayer } from "../lib/soundboardPlayer";
import { soundboardStore } from "../lib/stores/soundboardStore";
import { useChannel } from "../hooks/useChannels";

/**
 * Plays your entrance sound for the call's server into the call, once, when
 * you join. Mounted per call (keyed by its token), so each join gets its own.
 */
export function EntranceSoundBridge(): null {
  const room = useRoomContext();
  const { connectedChannelId } = useLivekit();
  const connectedChannel = useChannel(connectedChannelId);
  const connectedCall = useLiveChannel(connectedChannelId);
  // the channel list only holds the server in view; the channel's live record names its server otherwise
  const serverId: number | null = connectedChannel?.serverId ?? connectedCall?.serverId ?? null;
  // The clip the call's host announced to listeners, whatever preferences say
  // since: they may finish syncing or change after the entry token was issued.
  const soundId = Number(room?.localParticipant.attributes?.[ENTRANCE_SOUND_ATTRIBUTE]) || null;
  // when the call first let this client play into it: connected, and its join checked by the backend
  const [joinedAt, setJoinedAt] = useState<number | null>(null);
  const played = useRef(false);

  useEffect(() => {
    if (!room) return;
    const check = () => {
      if (room.state === ConnectionState.Connected && canPlaySounds(room)) setJoinedAt((at) => at ?? Date.now());
    };
    room.on(RoomEvent.ConnectionStateChanged, check);
    room.on(RoomEvent.ParticipantPermissionsChanged, check);
    check();
    return () => {
      room.off(RoomEvent.ConnectionStateChanged, check);
      room.off(RoomEvent.ParticipantPermissionsChanged, check);
    };
  }, [room]);

  useEffect(() => {
    if (!room || joinedAt === null || played.current || !serverId || !soundId) return;
    if (Date.now() - joinedAt > ENTRANCE_WINDOW_MS) return;
    played.current = true;
    void (async () => {
      try {
        const sounds = await soundboardStore.sounds(serverId);
        // a sound since deleted plays nothing: the store follows every change
        const sound = sounds.find((candidate) => candidate.id === soundId);
        if (sound && room.state === ConnectionState.Connected) await soundboardPlayer.play(sound, { entrance: true });
      } catch (error) {
        console.warn("[entrance sound] could not play:", error);
      }
    })();
  }, [room, joinedAt, serverId, soundId]);

  return null;
}
