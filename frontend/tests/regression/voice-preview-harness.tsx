import React, { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { useMicPreview } from "../../src/hooks/useMicPreview";
import { DEFAULT_VOICE_INPUT_SETTINGS, type MicSettings } from "../../src/lib/micPipeline";
import { MicProcessor, type MicProcessingConfig } from "../../src/lib/micProcessor";
import { getMicPreviewPlayback } from "../../src/lib/micMonitoring";

const microphoneContext = new AudioContext({ sampleRate: 48000 });
const oscillator = microphoneContext.createOscillator();
const gain = microphoneContext.createGain();
gain.gain.value = 0.01;
oscillator.connect(gain);
oscillator.start();

interface Capture {
  constraints: MediaStreamConstraints;
  track: MediaStreamTrack;
  release: () => void;
}
const captures: Capture[] = [];
let holdCapture = false;
let pendingCaptures = 0;
let maxPendingCaptures = 0;
let holdWorklet = false;
let releaseWorklet: (() => void) | null = null;
let processor: MicProcessor | null = null;
const configurations = new WeakMap<MicProcessor, MicProcessingConfig>();
const players: HTMLAudioElement[] = [];
const NativeAudio = window.Audio;
window.Audio = function (...args: ConstructorParameters<typeof Audio>) {
  const player = new NativeAudio(...args);
  players.push(player);
  return player;
} as typeof Audio;

// Delay browser capture and module loading independently, while running the
// real hook and processor against a live Web Audio microphone stand-in.
navigator.mediaDevices.getUserMedia = async (constraints) => {
  pendingCaptures++;
  maxPendingCaptures = Math.max(maxPendingCaptures, pendingCaptures);
  await microphoneContext.resume();
  const destination = microphoneContext.createMediaStreamDestination();
  gain.connect(destination);
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  captures.push({ constraints: constraints!, track: destination.stream.getAudioTracks()[0], release });
  if (holdCapture) await ready;
  pendingCaptures--;
  return destination.stream;
};

const addModule = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = async function (url, options) {
  if (holdWorklet && String(url).includes("voiceGate")) {
    await new Promise<void>((resolve) => {
      releaseWorklet = resolve;
    });
  }
  return addModule.call(this, url, options);
};
const init = MicProcessor.prototype.init;
MicProcessor.prototype.init = async function (options) {
  processor = this;
  await init.call(this, options);
};
const configure = MicProcessor.prototype.configure;
MicProcessor.prototype.configure = function (config) {
  configure.call(this, config);
  configurations.set(this, structuredClone(config));
};

function Preview() {
  const [settings, setSettings] = useState<MicSettings>({
    ...DEFAULT_VOICE_INPUT_SETTINGS,
    noiseSuppressionMode: "standard",
    autoSensitivity: false,
    sensitivityDb: -100,
    channelCount: 1,
    echoCancellation: false,
    autoGainControl: false,
    inputVolume: 100,
  });
  const preview = useMicPreview(settings, "", "");
  (window as any).previewProbe = {
    start: preview.start,
    stop: preview.stop,
    playback: preview.setPlayback,
    // Fixture callers can start/release capture immediately after changing
    // settings. Commit that input before advancing the asynchronous boundary.
    settings: (next: Partial<MicSettings>) => flushSync(() => setSettings((current) => ({ ...current, ...next }))),
    holdCapture: (hold: boolean) => (holdCapture = hold),
    releaseCapture: (index: number) => captures[index].release(),
    holdWorklet: () => (holdWorklet = true),
    releaseWorklet: () => {
      holdWorklet = false;
      releaseWorklet?.();
    },
    state: () => ({
      testing: preview.testing,
      error: preview.error,
      pendingCaptures,
      maxPendingCaptures,
      workletPending: releaseWorklet !== null,
      denoising: processor?.denoising ?? false,
      filtering: processor?.filtering ?? false,
      configuration: processor ? configurations.get(processor) : null,
      processedTrackId: processor?.processedTrack?.id,
      playbackOwner: getMicPreviewPlayback(),
      players: players.map((player) => ({ volume: player.volume, connected: player.srcObject !== null })),
      captures: captures.map(({ constraints, track }) => ({ constraints, state: track.readyState })),
    }),
  };
  return <output>{preview.testing ? "Testing" : "Stopped"}</output>;
}

createRoot(document.getElementById("root")!).render(<Preview />);
