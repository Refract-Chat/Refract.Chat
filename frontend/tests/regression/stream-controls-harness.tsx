import { useState } from "react";
import { createRoot } from "react-dom/client";
import { RoomContext } from "@livekit/components-react";
import { ConnectionState, Room, RoomEvent, Track, type RemoteParticipant } from "livekit-client";
import { Toaster } from "sonner";
import { FloatingCallBar } from "../../src/components/shell/FloatingCallBar.tsx?streamControlsRegression";
import { ScreenTile } from "../../src/components/stage/ScreenTile.tsx?streamControlsRegression";
import { StreamViewersBridge } from "../../src/components/StreamViewersBridge.tsx?streamControlsRegression";
import { useFullscreen } from "../../src/hooks/useFullscreen";
import { appAudio, type AppSound } from "../../src/lib/audio";
import {
  decodeWatching,
  encodeWatching,
  STREAM_VIEWERS_TOPIC,
  type WatchingMessage,
} from "../../src/lib/streamViewers";
import { recordSubscription, useLivekit } from "./stream-controls-contexts";
import "./styles.css";

const participant = new Room().localParticipant;
const params = new URLSearchParams(location.search);
const remote = params.has("remote");

/**
 * With ?stats, the share's track reports WebRTC stats whose counters move a
 * second's worth on each reading: 1080p at 60fps and 6 Mb/s, in H.264 from a
 * hardware encoder (sent) or decoder (received), held back by the processor
 * with ?cpu.
 */
function statsTrack() {
  let reading = 0;
  return {
    isLocal: !remote,
    attach() {},
    detach() {},
    on() {},
    off() {},
    async getRTCStatsReport() {
      reading += 1;
      const common = {
        id: "video",
        kind: "video",
        timestamp: reading * 1_000,
        frameWidth: 1920,
        frameHeight: 1080,
        codecId: "codec",
      };
      const stream = remote
        ? {
            ...common,
            type: "inbound-rtp",
            bytesReceived: reading * 750_000,
            framesDecoded: reading * 60,
            packetsLost: 0,
            packetsReceived: reading * 600,
            decoderImplementation: "D3D11VideoDecoder",
          }
        : {
            ...common,
            type: "outbound-rtp",
            bytesSent: reading * 750_000,
            framesSent: reading * 60,
            encoderImplementation: "MediaFoundationVideoEncodeAccelerator",
            qualityLimitationReason: params.has("cpu") ? "cpu" : "none",
          };
      return new Map<string, unknown>([
        ["video", stream],
        ["codec", { type: "codec", id: "codec", mimeType: "video/H264" }],
      ]);
    },
  };
}

function makeTrack(source: Track.Source) {
  const publication = {
    trackSid: source,
    source,
    track: params.has("stats") && source === Track.Source.ScreenShare ? statsTrack() : undefined,
    kind: source === Track.Source.ScreenShare ? Track.Kind.Video : Track.Kind.Audio,
    isDesired: true,
    setSubscribed(subscribed: boolean) {
      this.isDesired = subscribed;
      recordSubscription(source, subscribed);
    },
  };
  return { participant, source, publication } as any;
}
const videoTrack = makeTrack(Track.Source.ScreenShare);
const audioTrack = makeTrack(Track.Source.ScreenShareAudio);

const person = {
  sid: "PA_sharer",
  identity: participant.identity,
  name: remote ? "Peer" : "You",
  username: remote ? "Peer" : "You",
  isLocal: !remote,
  speaking: false,
  muted: false,
  deafened: false,
  camera: false,
  screen: true,
};
const item = {
  kind: "screen" as const,
  id: videoTrack.publication.trackSid,
  person,
  video: videoTrack,
  audio: audioTrack,
};

function Fixture() {
  const state = useLivekit();
  // what the stage decides; receiving the share is the stage's to change, and tested with it
  const [watched, setWatched] = useState(true);
  const stage = useFullscreen<HTMLDivElement>();
  return (
    <main className="flex h-screen gap-6 p-6">
      {/* wide enough that the call bar, fixed to the bottom left, stays clear of the stage */}
      <div className="w-96 shrink-0" data-testid="call-bar">
        <FloatingCallBar />
        <output data-testid="state">{JSON.stringify(state)}</output>
      </div>
      <div ref={stage.ref} data-testid="stage" className="relative flex-1 bg-black">
        <ScreenTile
          item={remote ? item : { ...item, audio: undefined }}
          rect={{ left: 0, top: 0, width: 640, height: 360 }}
          focused
          small={false}
          watched={watched}
          onShow={() => setWatched(true)}
          onStopWatching={() => setWatched(false)}
          isFullscreen={stage.isFullscreen}
          onToggleFullscreen={stage.toggle}
          portalContainer={stage.isFullscreen ? stage.ref.current : undefined}
        />
      </div>
      <Toaster />
    </main>
  );
}

// Use the real room event emitter and bridge; only the network and audio devices
// are replaced, so this exercises connection, share and data-packet lifecycles.
function viewerFixture() {
  const room = new Room();
  room.state = ConnectionState.Connected;
  room.localParticipant.identity = "host";
  Object.defineProperty(room.localParticipant, "permissions", { value: { canPublishData: true } });
  let publication = {
    trackSid: "screen-1",
    isMuted: false,
    track: { mediaStreamTrack: { readyState: "live" } },
  };
  room.localParticipant.getTrackPublication = (() => publication) as any;
  const sent: WatchingMessage[] = [];
  room.localParticipant.publishData = async (payload) => {
    sent.push(decodeWatching(payload)!);
  };
  const sounds: AppSound[] = [];
  appAudio.play = (sound) => {
    sounds.push(sound);
    return 0;
  };
  const join = (identity: string) => {
    const remote = {
      identity,
      sid: `PA_${identity}`,
      getTrackPublication: () => undefined,
    } as unknown as RemoteParticipant;
    room.remoteParticipants.set(identity, remote);
    room.emit(RoomEvent.ParticipantConnected, remote);
  };
  join("existing");
  window.streamViewerProbe = {
    ready: () => room.listenerCount(RoomEvent.DataReceived) > 0,
    sounds: () => sounds,
    sent: () => sent,
    join,
    report(identity, watching, flags = {}) {
      room.emit(
        RoomEvent.DataReceived,
        encodeWatching({ watching, ...flags }),
        room.remoteParticipants.get(identity),
        undefined,
        STREAM_VIEWERS_TOPIC,
      );
    },
    leave(identity) {
      const remote = room.remoteParticipants.get(identity)!;
      room.remoteParticipants.delete(identity);
      room.emit(RoomEvent.ParticipantDisconnected, remote);
    },
    connection(connected) {
      room.state = connected ? ConnectionState.Connected : ConnectionState.Reconnecting;
      room.emit(RoomEvent.ConnectionStateChanged, room.state);
      if (connected) room.emit(RoomEvent.Reconnected);
    },
    share(sid) {
      publication = {
        ...publication,
        trackSid: sid ?? publication.trackSid,
        track: { mediaStreamTrack: { readyState: sid ? "live" : "ended" } },
      };
      room.emit(
        sid ? RoomEvent.LocalTrackPublished : RoomEvent.LocalTrackUnpublished,
        publication as any,
        room.localParticipant,
      );
    },
  };
  return room;
}

function ViewerFixture({ room }: { room: Room }) {
  const state = useLivekit();
  return (
    <RoomContext.Provider value={room}>
      <StreamViewersBridge />
      <output data-testid="state">{JSON.stringify(state)}</output>
    </RoomContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  new URLSearchParams(location.search).has("viewers") ? <ViewerFixture room={viewerFixture()} /> : <Fixture />,
);
