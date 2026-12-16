import { useEffect, useRef } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent, type RemoteParticipant } from "livekit-client";
import {
  canSendSoundboardData,
  CLIENT_KIND_ATTRIBUTE,
  ENTRANCE_SOUND_ATTRIBUTE,
  parseClientKind,
  SOUNDBOARD_DATA_TOPIC,
  SoundboardDataReceiver,
} from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { usePeerSettings } from "../hooks/usePeerSettings";
import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useLiveChannel } from "../hooks/useLiveChannels";
import { callVolumePercent, peerVolumePercent } from "../lib/callVolume";
import { scheduleClipEnvelope } from "../lib/clipEnvelope";
import { acquireVoiceAudioContext } from "../lib/micPipeline";
import { decodeSoundboardSound } from "../lib/soundboardPlayer";
import { soundboardVolumePercent } from "../lib/soundVolume";
import { masterVolumePercent } from "@refract-chat/sdk";
import { soundboardStore } from "../lib/stores/soundboardStore";
import { entranceSoundActivity, soundboardClipActivity } from "../lib/entranceSoundActivity";
import { useChannel } from "../hooks/useChannels";
import { useServer } from "../hooks/useServers";

/** Receives mobile clips and desktop entrances as permission-gated sound IDs. */
export function SoundboardDataBridge(): null {
  const room = useRoomContext();
  const { connectedChannelId, isDeafened, audioSettings } = useLivekit();
  const connectedChannel = useChannel(connectedChannelId);
  const { getUserIdByGuid } = useUserLookup();
  const { peerSettings } = usePeerSettings();
  const connectedCall = useLiveChannel(connectedChannelId);
  const { preferences } = usePreferences();
  const serverId = connectedChannel?.serverId ?? connectedCall?.serverId ?? null;
  const serverGuid = useServer(serverId)?.guid;
  const players = useRef(new Map<string, { gain: GainNode; entrance: boolean }>());
  const receiverRef = useRef<SoundboardDataReceiver<AudioBuffer> | null>(null);
  const muted = (identity: string) => {
    const userId = getUserIdByGuid(identity);
    return userId !== undefined && !!peerSettings[userId]?.soundboardMuted;
  };
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const levelFor = (identity: string, entrance: boolean) => {
    if (isDeafened) return 0;
    if (!entrance && muted(identity)) return 0;
    const userId = getUserIdByGuid(identity);
    const peer = userId === undefined ? undefined : peerSettings[userId];
    const client = parseClientKind(room?.remoteParticipants.get(identity)?.attributes[CLIENT_KIND_ATTRIBUTE]);
    return (
      (masterVolumePercent(audioSettings.outputVolume) / 100) *
      (soundboardVolumePercent(preferences.soundboardVolume) / 100) *
      Math.min(1, callVolumePercent(peerVolumePercent(peer, client)) / 100)
    );
  };
  const levelRef = useRef(levelFor);
  levelRef.current = levelFor;

  useEffect(() => {
    players.current.forEach(({ gain, entrance }, identity) => (gain.gain.value = levelRef.current(identity, entrance)));
    receiverRef.current?.refresh();
  }, [isDeafened, audioSettings.outputVolume, preferences.soundboardVolume, peerSettings, getUserIdByGuid]);

  useEffect(() => {
    if (!room || !serverId) return;
    const { context, release } = acquireVoiceAudioContext();
    const receiver = new SoundboardDataReceiver<AudioBuffer>({
      serverId,
      serverGuid,
      allowed: (identity) =>
        room.state === ConnectionState.Connected &&
        canSendSoundboardData(room.remoteParticipants.get(identity)?.permissions),
      muted: (identity) => mutedRef.current(identity),
      entranceSound: (identity) =>
        Number(room.remoteParticipants.get(identity)?.attributes[ENTRANCE_SOUND_ATTRIBUTE]) || null,
      // the server's list as the soundboard store holds it, rather than fetched for every clip
      sounds: () => soundboardStore.sounds(serverId),
      prepare: (sound) => decodeSoundboardSound(sound, context),
      play: (identity, sound, buffer, entrance) => {
        const source = context.createBufferSource();
        source.buffer = buffer;
        const envelope = context.createGain();
        const level = context.createGain();
        level.gain.value = levelRef.current(identity, entrance);
        players.current.set(identity, { gain: level, entrance });
        scheduleClipEnvelope(
          envelope.gain,
          Math.max(0, Math.min(100, sound.volume)) / 100,
          context.currentTime,
          buffer.duration,
        );
        source.connect(envelope).connect(level).connect(context.destination);
        let finished = false;
        let finishActivity = () => {};
        const finish = () => {
          if (finished) return;
          finished = true;
          finishActivity();
          try {
            source.stop();
          } catch {
            // A failed start leaves no playing source to stop.
          }
          source.disconnect();
          envelope.disconnect();
          level.disconnect();
          if (players.current.get(identity)?.gain === level) players.current.delete(identity);
        };
        source.onended = finish;
        try {
          source.start();
          finishActivity = (entrance ? entranceSoundActivity : soundboardClipActivity).start(room, identity);
        } catch (error) {
          finish();
          throw error;
        }
        return finish;
      },
    });
    receiverRef.current = receiver;
    const received = (
      payload: Uint8Array,
      participant: RemoteParticipant | undefined,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic === SOUNDBOARD_DATA_TOPIC && participant) {
        void receiver
          .receive(payload, participant.identity)
          .catch((error) => console.warn("[soundboard] mobile clip failed", error));
      }
    };
    const refresh = () => receiver.refresh();
    const disconnected = (participant: RemoteParticipant) => receiver.forget(participant.identity);
    room.on(RoomEvent.DataReceived, received);
    room.on(RoomEvent.ParticipantPermissionsChanged, refresh);
    room.on(RoomEvent.ParticipantDisconnected, disconnected);
    room.on(RoomEvent.ConnectionStateChanged, refresh);
    return () => {
      room.off(RoomEvent.DataReceived, received);
      room.off(RoomEvent.ParticipantPermissionsChanged, refresh);
      room.off(RoomEvent.ParticipantDisconnected, disconnected);
      room.off(RoomEvent.ConnectionStateChanged, refresh);
      receiver.dispose();
      if (receiverRef.current === receiver) receiverRef.current = null;
      release();
    };
  }, [room, serverId, serverGuid]);
  return null;
}
