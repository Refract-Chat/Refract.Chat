import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { waitForAudioTime } from "./audio-test-time";
import { rmsDecibels } from "./audio-measurement";
import { LocalAudioTrack } from "livekit-client";
import { MicProcessorBridge } from "../../src/components/MicProcessorBridge.tsx?bridgeRegression";
import {
  acquireVoiceAudioContext,
  micCaptureOptions,
  useHeldMute,
  type MicSettings,
  type NoiseSuppressionMode,
} from "../../src/lib/micPipeline";
import { acquireMicPreviewPlayback } from "../../src/lib/micMonitoring";
import { MicProcessor } from "../../src/lib/micProcessor";
import { appAudio, type AppSound, type PlaySoundOptions } from "../../src/lib/audio";
import { reportFramePushToTalk, setRecordingBinding } from "../../src/lib/pushToTalk";
import { useMicPreview } from "../../src/hooks/useMicPreview";
import { normalizeVoiceFilterOptions, type VoiceFilter, type VoiceFilterOptions } from "../../src/lib/voiceFilters";
import { rawSettings, setBridgeState } from "./voice-bridge-contexts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const root = createRoot(document.getElementById("root")!);
let track: LocalAudioTrack;
let context: AudioContext;
let monitor: MediaStreamAudioDestinationNode;
let settings = rawSettings;
const pttSounds: { action: "play" | "stop"; sound: AppSound; options?: PlaySoundOptions }[] = [];
if (new URLSearchParams(location.search).has("pttSounds")) {
  appAudio.play = (sound, options) => {
    pttSounds.push({ action: "play", sound, options });
    return pttSounds.length;
  };
  appAudio.stop = (sound) => {
    if (sound) pttSounds.push({ action: "stop", sound });
  };
}

function SettingsPreview() {
  useMicPreview(settings, "", "");
  return null;
}

// What the call panel's microphone is told while push to mute's key is down.
// A root of its own, so it is read whatever the bridge's root is showing.
let heldMute = false;
function HeldMuteProbe() {
  heldMute = useHeldMute();
  return null;
}
createRoot(document.createElement("div")).render(<HeldMuteProbe />);
let releasePreview: (() => void) | undefined;
let monitorConnections = 0;
const connect = AudioNode.prototype.connect;
// Capture only the actual local playback destination. The published track is
// measured independently, so a misplaced sidetone gain cannot pass unnoticed.
AudioNode.prototype.connect = function (destination: AudioNode | AudioParam, output?: number, input?: number) {
  if (destination === context?.destination && monitor) {
    destination = monitor;
    monitorConnections++;
  }
  return destination instanceof AudioParam
    ? (connect as any).call(this, destination, output)
    : (connect as any).call(this, destination, output, input);
};

async function measure(track: MediaStreamTrack, frequency = false) {
  const source = context.createMediaStreamSource(new MediaStream([track]));
  const analyser = context.createAnalyser();
  analyser.fftSize = frequency ? 16384 : 2048;
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(analyser).connect(silent);
  (connect as any).call(silent, context.destination);
  try {
    // Allow the existing sensitivity hold and click-prevention close ramp to
    // finish. A long FFT window would include the legitimate transition tail.
    await waitForAudioTime(context, 650);
    if (frequency) {
      const bins = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(bins);
      let peak = 1;
      for (let index = 2; index < bins.length; index++) if (bins[index] > bins[peak]) peak = index;
      return (peak * context.sampleRate) / analyser.fftSize;
    }
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    return rmsDecibels(
      samples.reduce((sum, value) => sum + value * value, 0),
      samples.length,
    );
  } finally {
    source.disconnect();
    analyser.disconnect();
    silent.disconnect();
  }
}
let sourceConstraints: MediaTrackConstraints = {};
let captureGate: ReturnType<typeof deferred> | undefined;
let attachmentGate: ReturnType<typeof deferred> | undefined;
let pendingCaptures = 0;
let pendingAttachments = 0;
let completedAttachments = 0;
let completedRestarts = 0;
let completedDeviceSwitches = 0;
let stops = 0;
const captures: MediaTrackConstraints[] = [];

function deviceId(constraint: MediaTrackConstraints["deviceId"]) {
  if (typeof constraint === "string") return constraint;
  if (constraint && !Array.isArray(constraint)) return constraint.exact ?? constraint.ideal;
  return "default";
}

/** Real media track, with the capture boundary deterministic and inspectable. */
function microphone(constraints: MediaTrackConstraints) {
  let applied = structuredClone(constraints);
  const oscillator = context.createOscillator();
  const level = context.createGain();
  level.gain.value = 0.05;
  const destination = context.createMediaStreamDestination();
  oscillator.connect(level).connect(destination);
  oscillator.start();
  const mediaTrack = destination.stream.getAudioTracks()[0];
  const nativeSettings = mediaTrack.getSettings.bind(mediaTrack);
  const nativeStop = mediaTrack.stop.bind(mediaTrack);
  // AudioContext-generated tracks do not implement microphone constraints.
  // Model the getUserMedia boundary; all LiveKit locks and processor work are real.
  Object.defineProperties(mediaTrack, {
    getConstraints: { value: () => structuredClone(applied) },
    getSettings: { value: () => ({ ...nativeSettings(), ...applied, deviceId: deviceId(applied.deviceId) }) },
    applyConstraints: {
      value: async (next: MediaTrackConstraints) => {
        applied = structuredClone(next);
        sourceConstraints = applied;
      },
    },
    stop: {
      value: () => {
        nativeStop();
        oscillator.stop();
        oscillator.disconnect();
        level.disconnect();
      },
    },
  });
  sourceConstraints = applied;
  return destination.stream;
}

navigator.mediaDevices.getUserMedia = async (constraints) => {
  const audio = typeof constraints?.audio === "object" ? constraints.audio : {};
  captures.push(structuredClone(audio));
  const wait = captureGate;
  if (wait) {
    pendingCaptures++;
    await wait.promise;
    pendingCaptures--;
    if (captureGate === wait) captureGate = undefined;
  }
  return microphone(audio);
};

const probe = {
  async start(mode: NoiseSuppressionMode = "off", capturedMode: NoiseSuppressionMode = mode) {
    ({ context } = acquireVoiceAudioContext());
    await context.resume();
    settings = { ...rawSettings, noiseSuppressionMode: mode };
    monitor = context.createMediaStreamDestination();
    const capture = micCaptureOptions({ ...settings, noiseSuppressionMode: capturedMode }, "", context);
    track = new LocalAudioTrack(microphone(capture).getAudioTracks()[0], capture, false);

    const setProcessor = track.setProcessor.bind(track);
    track.setProcessor = async (processor) => {
      const wait = attachmentGate;
      if (wait) {
        const init = processor.init.bind(processor);
        processor.init = async (options) => {
          pendingAttachments++;
          await wait.promise;
          pendingAttachments--;
          if (attachmentGate === wait) attachmentGate = undefined;
          return init(options);
        };
      }
      await setProcessor(processor);
      completedAttachments++;
    };
    const stopProcessor = track.stopProcessor.bind(track);
    track.stopProcessor = async (...args) => {
      await stopProcessor(...args);
      stops++;
    };
    const restartTrack = track.restartTrack.bind(track);
    track.restartTrack = async (...args) => {
      await restartTrack(...args);
      completedRestarts++;
    };

    // Let LocalAudioTrack finish its initial setMediaStreamTrack before adoption.
    await new Promise((resolve) => setTimeout(resolve, 0));
    setBridgeState({ track, settings });
    flushSync(() => root.render(<MicProcessorBridge />));
  },
  mode(mode: NoiseSuppressionMode) {
    settings = { ...rawSettings, noiseSuppressionMode: mode };
    setBridgeState({ settings });
  },
  filter(voiceFilter: VoiceFilter, options: Partial<VoiceFilterOptions> = {}) {
    settings = { ...rawSettings, voiceFilter, voiceFilterOptions: normalizeVoiceFilterOptions(options) };
    setBridgeState({ settings });
  },
  settings(update: Partial<MicSettings>) {
    settings = { ...settings, ...update };
    setBridgeState({ settings });
  },
  deafen(isDeafened: boolean) {
    setBridgeState({ isDeafened });
  },
  mute(on: boolean) {
    return on ? track.mute() : track.unmute();
  },
  transmit(on: boolean) {
    (track.getProcessor() as MicProcessor).setTransmitting(on);
  },
  preview(on: boolean) {
    releasePreview?.();
    releasePreview = on ? acquireMicPreviewPlayback() : undefined;
  },
  pttSounds: () => pttSounds.slice(),
  clearPttSounds: () => {
    pttSounds.length = 0;
  },
  framePushToTalk: reportFramePushToTalk,
  heldMute: () => heldMute,
  recordingBinding: setRecordingBinding,
  settingsPreview() {
    flushSync(() =>
      root.render(
        <>
          <MicProcessorBridge />
          <SettingsPreview />
        </>,
      ),
    );
  },
  unmount() {
    flushSync(() => root.render(null));
  },
  restart() {
    return track.restartTrack();
  },
  monitor: () => measure(monitor.stream.getAudioTracks()[0]),
  published: () => measure(track.mediaStreamTrack),
  monitorFrequency: () => measure(monitor.stream.getAudioTracks()[0], true),
  remount(mode: NoiseSuppressionMode) {
    flushSync(() => root.render(null));
    setBridgeState({ settings: { ...rawSettings, noiseSuppressionMode: mode } });
    flushSync(() => root.render(<MicProcessorBridge />));
  },
  switchDevice(audioInputDeviceId: string) {
    setBridgeState({ audioInputDeviceId });
    // LivekitContext changes the room's input device outside this bridge.
    void track.setDeviceId({ ideal: audioInputDeviceId }).then(() => {
      completedDeviceSwitches++;
    });
  },
  holdCapture() {
    captureGate = deferred();
  },
  releaseCapture() {
    captureGate?.resolve();
  },
  holdAttachment() {
    attachmentGate = deferred();
  },
  releaseAttachment() {
    attachmentGate?.resolve();
  },
  state() {
    const processor = track?.getProcessor();
    return {
      capturedNoiseSuppression: sourceConstraints.noiseSuppression,
      declaredNoiseSuppression: track?.constraints.noiseSuppression,
      capturedDeviceId: deviceId(sourceConstraints.deviceId),
      declaredDeviceId: deviceId(track?.constraints.deviceId),
      processor: !!processor,
      denoising: processor instanceof MicProcessor && processor.denoising,
      filtering: processor instanceof MicProcessor && processor.filtering,
      captures,
      pendingCaptures,
      pendingAttachments,
      completedAttachments,
      completedRestarts,
      completedDeviceSwitches,
      stops,
      monitorConnections,
    };
  },
};

(window as any).voiceBridgeProbe = probe;
