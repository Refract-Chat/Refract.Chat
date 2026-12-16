import React from "react";
import { createRoot } from "react-dom/client";
import { RoomContext } from "@livekit/components-react";
import { ConnectionState, ParticipantEvent, Room, RoomEvent, Track } from "livekit-client";
import { api } from "@refract-chat/sdk";
import { LivekitProvider, useLivekit } from "../../src/contexts/LivekitContext.tsx?voiceStateRegression";
import { RoomStateBridge } from "../../src/components/LiveKitBridge.tsx?voiceStateRegression";
import { VoiceStateBridge } from "../../src/components/VoiceStateBridge.tsx?voiceStateRegression";

const room = new Room();
const participant = room.localParticipant;
let microphoneEnabled = !new URLSearchParams(location.search).has("connectingMuted");
const requests: unknown[] = [];
const microphoneRequests: boolean[] = [];
let pending: Promise<void> = Promise.resolve();
let holdNext = false;
let release: (() => void) | undefined;
let waiting = false;
const track = {
  isMuted: !microphoneEnabled,
  async mute() {
    microphoneEnabled = false;
    track.isMuted = true;
    participant.emit(ParticipantEvent.TrackMuted, publication as any);
    room.emit(RoomEvent.TrackMuted, publication as any, participant);
  },
};
const publication = {
  track,
  source: Track.Source.Microphone,
  get isMuted() {
    return track.isMuted;
  },
};
Object.defineProperty(participant, "isMicrophoneEnabled", { get: () => microphoneEnabled });
participant.getTrackPublication = ((source: Track.Source) =>
  source === Track.Source.Microphone ? publication : undefined) as any;
participant.setMicrophoneEnabled = (async (enabled: boolean) => {
  microphoneRequests.push(enabled);
  if (holdNext) {
    holdNext = false;
    waiting = true;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    waiting = false;
  }
  microphoneEnabled = enabled;
  track.isMuted = !enabled;
  participant.emit(enabled ? ParticipantEvent.TrackUnmuted : ParticipantEvent.TrackMuted, publication as any);
  room.emit(enabled ? RoomEvent.TrackUnmuted : RoomEvent.TrackMuted, publication as any, participant);
  return publication;
}) as any;
api.live.getLivekitToken = async () => ({ participantToken: "token", serverUrl: "wss://voice.test" });
api.live.releaseTemporaryAccess = async () => {};
api.live.setVoiceState = async (channelId, state) => {
  requests.push({ channelId, ...state });
};

function Probe() {
  const voice = useLivekit();
  Object.assign(window, {
    voiceRoom: {
      async join(microphoneEnabled?: boolean) {
        await voice.joinRTC(11, microphoneEnabled);
      },
      connect(sid = "PA_connected") {
        participant.sid = sid;
        room.state = ConnectionState.Connected;
        room.emit(RoomEvent.ConnectionStateChanged, ConnectionState.Connected);
      },
      reconnect() {
        room.state = ConnectionState.Reconnecting;
        room.emit(RoomEvent.ConnectionStateChanged, ConnectionState.Reconnecting);
      },
      deafen: voice.toggleDeafen,
      mute() {
        pending = voice.toggleMicrophone();
      },
      hold() {
        holdNext = true;
      },
      release() {
        release?.();
      },
      settle: () => pending,
      state: () => ({
        requests,
        microphoneRequests,
        microphoneEnabled,
        contextMicrophoneEnabled: voice.isMicrophoneEnabled,
        initialMicrophoneEnabled: voice.initialMicrophoneEnabled,
        deafened: voice.isDeafened,
        sid: voice.localParticipantSid,
        waiting,
      }),
    },
  });
  return null;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LivekitProvider>
      <RoomContext.Provider value={room}>
        <RoomStateBridge />
        <VoiceStateBridge />
        <Probe />
      </RoomContext.Provider>
    </LivekitProvider>
  </React.StrictMode>,
);
