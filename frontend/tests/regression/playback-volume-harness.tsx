import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import {
  ConnectionState,
  Room,
  RemoteAudioTrack,
  Track,
  type LocalAudioTrack,
  type RemoteParticipant,
} from "livekit-client";
import { RoomAudioRenderer, RoomContext } from "@livekit/components-react";
import type { ISoundboardSound } from "@refract-chat/sdk";
import { ParticipantInfo, ParticipantInfo_State, TrackInfo, TrackType } from "@livekit/protocol";
import { ParticipantVolumeBridge } from "../../src/components/ParticipantVolumeBridge.tsx?volumeRegression";
import { callVolumePercent, MAX_CALL_VOLUME } from "../../src/lib/callVolume";
import { updatePlayback } from "./playback-volume-contexts";
import meterUrl from "./voice-processing-meter.worklet.js?url";
import { AUDIO_PROGRESS_TIMEOUT_MS, waitForAudioTime } from "./audio-test-time";
import { rmsDecibels } from "./audio-measurement";
import { soundboardPlayer } from "../../src/lib/soundboardPlayer";
import { fadeOutClip, scheduleClipEnvelope } from "../../src/lib/clipEnvelope";
import { acquireVoiceAudioContext, currentVoiceAudioContext } from "../../src/lib/micPipeline";

const root = createRoot(document.getElementById("root")!);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sources = {
  voice: Track.Source.Microphone,
  stream: Track.Source.ScreenShareAudio,
  soundboard: Track.Source.Unknown,
};
type Source = keyof typeof sources;
let context: AudioContext;
let speaker: AudioDestinationNode;
let output: MediaStreamAudioDestinationNode;
let room: Room;
let participant: RemoteParticipant;
let rendererKey = 0;
const tracks = new Map<Source, RemoteAudioTrack>();
const levels = new Map<Source, GainNode>();
let soundboardTrack: LocalAudioTrack | null = null;

// Only publishing crosses the network; decoding, playback, mute and natural ending are real.
const soundboardRoom = {
  localParticipant: {
    publishTrack: async (track: LocalAudioTrack) => {
      soundboardTrack = track;
    },
    unpublishTrack: async (track: LocalAudioTrack) => track.stop(),
  },
} as unknown as Room;

function renderPlayback() {
  root.render(
    <RoomContext.Provider value={room}>
      <ParticipantVolumeBridge />
      <RoomAudioRenderer key={rendererKey} />
    </RoomContext.Provider>,
  );
}

// Only signaling and incoming RTP are simulated. The Room creates participants
// and assigns its audio context; the production renderer owns every attachment.
function signalParticipant(client: "mobile" | "desktop", state = ParticipantInfo_State.ACTIVE) {
  const info = new ParticipantInfo({
    sid: `PA_quiet_${client}`,
    identity: "quiet-peer-guid",
    name: "different-display-name",
    state,
    attributes: client === "mobile" ? { client } : {},
    tracks: Object.entries(sources).map(
      ([kind, source]) =>
        new TrackInfo({ sid: `TR_${kind}`, name: kind, type: TrackType.AUDIO, source: Track.sourceToProto(source) }),
    ),
  });
  (room as unknown as { handleParticipantUpdates(infos: ParticipantInfo[]): void }).handleParticipantUpdates([info]);
  participant = room.remoteParticipants.get(info.identity)!;
}

async function start() {
  context = new AudioContext();
  speaker = context.destination;
  output = context.createMediaStreamDestination();
  // Capture the real LiveKit output before the speakers. The only hardware-bound
  // node below is a meter whose output is silence; these tests make no sound.
  Object.defineProperty(context, "destination", { value: output });
  await context.audioWorklet.addModule(meterUrl);
  await context.resume();
  room = new Room({ webAudioMix: { audioContext: context } });
  await room.startAudio();
  room.state = ConnectionState.Connected;
  signalParticipant("desktop");
  flushSync(renderPlayback);
  await attachTracks();
}

async function attachTracks() {
  await sleep(0);
  tracks.forEach((track) => {
    track.stop();
  });
  for (const kind of Object.keys(sources) as Source[]) {
    const oscillator = context.createOscillator();
    oscillator.frequency.value = 440;
    const level = context.createGain();
    level.gain.value = 0;
    const captured = context.createMediaStreamDestination();
    oscillator.connect(level).connect(captured);
    oscillator.start();
    levels.set(kind, level);
    const sid = `TR_${kind}`;
    const publication = participant.trackPublications.get(sid)!;
    // Exercise LiveKit's new-subscription path too: it must recover the level
    // stored by the bridge before an audio publication existed.
    flushSync(() =>
      participant.addSubscribedMediaTrack(
        captured.stream.getAudioTracks()[0],
        sid,
        captured.stream,
        undefined as never,
      ),
    );
    const track = publication.track as RemoteAudioTrack;
    tracks.set(kind, track);
  }
  await waitForAudioTime(context, 200);
}

async function measure(kind: Source, settleMs = 250): Promise<number> {
  levels.forEach((level, key) => level.gain.setValueAtTime(key === kind ? 0.02 * Math.SQRT2 : 0, context.currentTime));
  await waitForAudioTime(context, settleMs);
  const source = context.createMediaStreamSource(output.stream);
  const meter = new AudioWorkletNode(context, "regression-voice-meter", {
    processorOptions: {
      frames: Math.round(context.sampleRate * 0.3),
      warmupFrames: Math.round(context.sampleRate * 0.1),
    },
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<number>((resolve, reject) => {
      timeout = setTimeout(
        () => reject(new Error("Playback did not render measured samples")),
        AUDIO_PROGRESS_TIMEOUT_MS,
      );
      meter.onprocessorerror = () => {
        reject(new Error("Playback meter failed"));
      };
      meter.port.onmessage = ({ data }) => {
        try {
          resolve(rmsDecibels(data.sum, data.samples));
        } catch (error) {
          reject(error);
        }
      };
      source.connect(meter).connect(speaker);
    });
  } finally {
    clearTimeout(timeout);
    source.disconnect();
    meter.disconnect();
    meter.onprocessorerror = null;
    meter.port.onmessage = null;
    meter.port.close();
  }
}

(window as any).playbackProbe = {
  async normalizedSoundboardPlayback(url: string, volume: number, preview = false) {
    soundboardPlayer.detach();
    const { context: playbackContext, release } = acquireVoiceAudioContext();
    const speaker = playbackContext.destination;
    const destinationDescriptor = Object.getOwnPropertyDescriptor(playbackContext, "destination");
    const sourceFactoryDescriptor = Object.getOwnPropertyDescriptor(playbackContext, "createBufferSource");
    const createBufferSource = playbackContext.createBufferSource;
    const monitor = playbackContext.createMediaStreamDestination();
    const meters: AudioWorkletNode[] = [];
    const inputs: MediaStreamAudioSourceNode[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    let source: AudioBufferSourceNode | undefined;
    let ended: Promise<void> | undefined;
    // Capture both monitor and preview before either can connect to the speakers.
    Object.defineProperty(playbackContext, "destination", { configurable: true, value: monitor });
    // Observe the real source only so preview can run its normal onended cleanup.
    Object.defineProperty(playbackContext, "createBufferSource", {
      configurable: true,
      value: () => {
        source = createBufferSource.call(playbackContext);
        ended = new Promise<void>((resolve) => source!.addEventListener("ended", () => resolve(), { once: true }));
        return source;
      },
    });
    const measureStream = (stream: MediaStream): Promise<number> => {
      const input = playbackContext.createMediaStreamSource(stream);
      const meter = new AudioWorkletNode(playbackContext, "regression-voice-meter", {
        processorOptions: {
          frames: Math.round(playbackContext.sampleRate * 0.3),
          warmupFrames: Math.round(playbackContext.sampleRate * 0.1),
        },
      });
      inputs.push(input);
      meters.push(meter);
      return new Promise<number>((resolve, reject) => {
        timers.push(
          setTimeout(() => reject(new Error("Soundboard playback did not render samples")), AUDIO_PROGRESS_TIMEOUT_MS),
        );
        meter.onprocessorerror = () => reject(new Error("Soundboard playback meter failed"));
        meter.port.onmessage = ({ data }) => {
          try {
            resolve(rmsDecibels(data.sum, data.samples));
          } catch (error) {
            reject(error);
          }
        };
        // The meter outputs silence while keeping its real input graph rendering.
        input.connect(meter).connect(speaker);
      });
    };
    try {
      await playbackContext.audioWorklet.addModule(meterUrl);
      await playbackContext.resume();
      const sound = {
        id: 1,
        guid: url,
        name: "Normalization fixture",
        url: new URL(url, location.href).href,
        volume,
      } as ISoundboardSound;
      if (preview) await soundboardPlayer.preview(sound);
      else {
        soundboardPlayer.setMonitorLevel(1);
        soundboardPlayer.attach(soundboardRoom);
        await soundboardPlayer.play(sound);
      }
      const [monitorLevel, publishedLevel] = await Promise.all([
        measureStream(monitor.stream),
        preview ? Promise.resolve(null) : measureStream(new MediaStream([soundboardTrack!.mediaStreamTrack])),
      ]);
      return { monitor: monitorLevel, published: publishedLevel };
    } finally {
      try {
        try {
          source?.stop();
        } catch {
          /* already ended */
        }
        soundboardPlayer.detach();
        if (ended) {
          await Promise.race([
            ended,
            new Promise<never>((_, reject) => {
              timers.push(
                setTimeout(() => reject(new Error("Soundboard source did not end")), AUDIO_PROGRESS_TIMEOUT_MS),
              );
            }),
          ]);
        }
      } finally {
        timers.forEach(clearTimeout);
        inputs.forEach((input) => input.disconnect());
        meters.forEach((meter) => {
          meter.disconnect();
          meter.onprocessorerror = null;
          meter.port.onmessage = null;
          meter.port.close();
        });
        monitor.stream.getTracks().forEach((track) => track.stop());
        if (destinationDescriptor) Object.defineProperty(playbackContext, "destination", destinationDescriptor);
        else Reflect.deleteProperty(playbackContext, "destination");
        if (sourceFactoryDescriptor)
          Object.defineProperty(playbackContext, "createBufferSource", sourceFactoryDescriptor);
        else Reflect.deleteProperty(playbackContext, "createBufferSource");
        soundboardPlayer.setMonitorLevel(0);
        release();
      }
    }
  },
  async clipEnvelope(interrupted: boolean, duration = 0.05) {
    const offline = new OfflineAudioContext(1, 4800, 48000);
    const source = offline.createBufferSource();
    source.buffer = offline.createBuffer(1, Math.round(duration * offline.sampleRate), offline.sampleRate);
    source.buffer.getChannelData(0).fill(1);
    const gain = offline.createGain();
    scheduleClipEnvelope(gain.gain, 0.25, 0, duration);
    source.connect(gain).connect(offline.destination);
    source.start();
    if (interrupted) source.stop(fadeOutClip(gain.gain, 0.017));
    const samples = (await offline.startRendering()).getChannelData(0);
    let maxJump = Math.abs(samples[0]);
    for (let i = 1; i < samples.length; i++) maxJump = Math.max(maxJump, Math.abs(samples[i] - samples[i - 1]));
    return { maxJump, first: samples[0], peak: Math.max(...samples), last: samples[samples.length - 1] };
  },
  soundboard: {
    play: (url = "/audio/call.wav") => {
      soundboardPlayer.setMonitorLevel(0);
      soundboardPlayer.attach(soundboardRoom);
      return soundboardPlayer.play({
        id: 1,
        guid: url,
        name: "Test clip",
        url: new URL(url, location.href).href,
        volume: 100,
      } as ISoundboardSound);
    },
    prepare: () => {
      soundboardPlayer.setMonitorLevel(0);
      soundboardPlayer.attach(soundboardRoom);
      return soundboardPlayer.prepare();
    },
    stop: () => soundboardPlayer.stop(),
    settle: () => waitForAudioTime(currentVoiceAudioContext()!, 30),
    detach: () => soundboardPlayer.detach(),
    state: () => ({
      playing: soundboardPlayer.playingSoundId(),
      muted: soundboardTrack?.isMuted,
      ended: soundboardTrack?.mediaStreamTrack.readyState === "ended",
    }),
  },
  start,
  measure,
  update(update: Parameters<typeof updatePlayback>[0]) {
    flushSync(() => updatePlayback(update));
  },
  /** rejoin from the mobile app, or from the desktop: the client attribute their token gives them */
  joinFrom(client: "mobile" | "desktop") {
    flushSync(() => {
      signalParticipant(client, ParticipantInfo_State.DISCONNECTED);
      signalParticipant(client);
    });
    return attachTracks();
  },
  reattach() {
    flushSync(() => {
      rendererKey++;
      renderPlayback();
    });
  },
  resubscribe(kind: Source) {
    const previous = tracks.get(kind)!;
    const media = previous.mediaStreamTrack.clone();
    previous.stop();
    const sid = `TR_${kind}`;
    flushSync(() => participant.addSubscribedMediaTrack(media, sid, new MediaStream([media]), undefined as never));
    const track = participant.trackPublications.get(sid)!.track as RemoteAudioTrack;
    tracks.set(kind, track);
  },
  senderMute(kind: Source, muted: boolean) {
    tracks.get(kind)!.setMuted(muted);
  },
  enabled(kind: Source) {
    return tracks.get(kind)!.mediaStreamTrack.enabled;
  },
  elements() {
    return [...document.querySelectorAll("audio")].map((element) => ({ muted: element.muted, volume: element.volume }));
  },
  bounds() {
    return { max: MAX_CALL_VOLUME, excessive: callVolumePercent(999), invalid: callVolumePercent(NaN) };
  },
};
