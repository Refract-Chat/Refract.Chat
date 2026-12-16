import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Track } from "livekit-client";

import { MicProcessor, type MicProcessingConfig } from "../../src/lib/micProcessor";
import {
  DEFAULT_VOICE_INPUT_SETTINGS,
  acquireVoiceAudioContext,
  enhancedAvailability,
  micCaptureOptions,
  micProcessingConfig,
  needsMicProcessing,
  normalizeVoiceInput,
  type MicSettings,
  type VoiceInputSettings,
} from "../../src/lib/micPipeline";
import { usePushToTalk } from "../../src/hooks/usePushToTalk";
import { useMicPreview } from "../../src/hooks/useMicPreview";
import {
  InputModeSettings,
  NoiseSuppressionSettings,
  SidetoneSettings,
  VoiceFilterSettings,
} from "../../src/components/settings/VoiceInputSettings";
import meterWorkletUrl from "./voice-processing-meter.worklet.js?url";
import { AUDIO_PROGRESS_TIMEOUT_MS, waitForAudioTime } from "./audio-test-time";
import { rmsDecibels } from "./audio-measurement";
import { appAudio, type AppSound, type PlaySoundOptions } from "../../src/lib/audio";
import "./styles.css";

const previewSounds: { sound: AppSound; options?: PlaySoundOptions }[] = [];
if (new URLSearchParams(location.search).has("pttSounds")) {
  appAudio.play = (sound, options) => previewSounds.push({ sound, options });
}

/** a microphone stand-in: a steady tone or white noise at a set RMS level */
function fakeMicrophone(context: AudioContext, signal: "tone" | "noise", rmsDb: number) {
  const rms = Math.pow(10, rmsDb / 20);
  let source: AudioScheduledSourceNode;
  const level = context.createGain();
  if (signal === "tone") {
    const oscillator = context.createOscillator();
    oscillator.frequency.value = 440;
    // a sine's RMS is its peak over root two
    level.gain.value = rms * Math.SQRT2;
    source = oscillator;
  } else {
    const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const data = buffer.getChannelData(0);
    // uniform noise in [-a, a] has an RMS of a over root three
    level.gain.value = rms * Math.sqrt(3);
    // Every chain gets the same broadband signal; random fixture noise can move
    // RNNoise's output across a threshold even when the graph is unchanged.
    let seed = 0x1234abcd;
    for (let i = 0; i < data.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      data[i] = ((seed >>> 0) / 0x100000000) * 2 - 1;
    }
    const player = context.createBufferSource();
    player.buffer = buffer;
    player.loop = true;
    source = player;
  }
  const destination = context.createMediaStreamDestination();
  source.connect(level).connect(destination);
  source.start();
  const scale = signal === "tone" ? Math.SQRT2 : Math.sqrt(3);
  return {
    track: destination.stream.getAudioTracks()[0],
    /** change the level, as if someone started talking over the background */
    setLevel: (db: number) => level.gain.setValueAtTime(Math.pow(10, db / 20) * scale, context.currentTime),
    stop: () => {
      source.stop();
      destination.stream.getTracks().forEach((track) => track.stop());
    },
  };
}

const loadedMeters = new WeakMap<AudioContext, Promise<void>>();

/** RMS of a track over actual rendered frames, independent of page timer delays. */
async function measure(
  context: AudioContext,
  track: MediaStreamTrack,
  ms = 300,
  deadline = performance.now() + AUDIO_PROGRESS_TIMEOUT_MS,
): Promise<number> {
  let loaded = loadedMeters.get(context);
  if (!loaded) {
    loaded = context.audioWorklet.addModule(meterWorkletUrl);
    loadedMeters.set(context, loaded);
  }
  let source: MediaStreamAudioSourceNode | undefined;
  let meter: AudioWorkletNode | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const startedAt = context.currentTime;
  let stage = "loading meter module";
  let observedInputChannels: number | undefined;
  try {
    return await new Promise<number>((resolve, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new Error(
              `Audio did not load and render a ${ms} ms measurement window before its deadline: ` +
                JSON.stringify({
                  stage,
                  context: context.state,
                  renderedMs: Math.round((context.currentTime - startedAt) * 1000),
                  track: { state: track.readyState, muted: track.muted, enabled: track.enabled },
                  observedInputChannels,
                }),
            ),
          ),
        Math.max(0, deadline - performance.now()),
      );
      loaded
        .then(() => {
          // The shared module can finish loading after this measurement timed out.
          if (finished || performance.now() >= deadline) return;
          stage = "starting meter processor";
          source = context.createMediaStreamSource(new MediaStream([track]));
          meter = new AudioWorkletNode(context, "regression-voice-meter", {
            processorOptions: {
              frames: Math.ceil((context.sampleRate * ms) / 1000),
              // A newly attached MediaStream source initially supplies empty audio buffers.
              warmupFrames: Math.ceil(context.sampleRate * 0.05),
              reportProgress: true,
            },
          });
          meter.onprocessorerror = () => reject(new Error("The regression audio meter failed to process audio"));
          meter.port.onmessage = ({
            data,
          }: MessageEvent<{ type: string; sum: number; samples: number; channels: number }>) => {
            if (data.type !== "measurement") {
              stage = data.type === "input" ? "collecting rendered samples" : "waiting for source input";
              observedInputChannels = data.channels;
              return;
            }
            try {
              resolve(rmsDecibels(data.sum, data.samples));
            } catch (error) {
              reject(error);
            }
          };
          source.connect(meter).connect(context.destination);
        })
        .catch(reject);
    });
  } finally {
    finished = true;
    clearTimeout(timeout);
    source?.disconnect();
    if (meter) {
      meter.disconnect();
      meter.onprocessorerror = null;
      meter.port.onmessage = null;
      meter.port.close();
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Chain {
  context: AudioContext;
  processor: MicProcessor;
  ready: Promise<void>;
  levels: { db: number; open: boolean; threshold: number | null }[];
  gate: boolean[];
  setLevel: (db: number) => void;
  measure: (ms?: number, deadline?: number) => Promise<number>;
  restart: () => Promise<void>;
  stop: () => Promise<void>;
}

const chains: Chain[] = [];

function beginChain(config: MicProcessingConfig, signal: "tone" | "noise", rmsDb: number): number {
  const { context, release } = acquireVoiceAudioContext();
  const mic = fakeMicrophone(context, signal, rmsDb);
  const processor = new MicProcessor(config);
  const levels: Chain["levels"] = [];
  const gate: boolean[] = [];
  processor.setLevelListener((db, open, threshold) => levels.push({ db, open, threshold }));
  processor.setGateListener((open) => gate.push(open));
  const ready = (async () => {
    await context.resume();
    await processor.init({ kind: Track.Kind.Audio, track: mic.track, audioContext: context });
    // A new stream initially delivers silence. Cancelled initialization has no
    // track and may already have suspended the context, so nothing can render.
    if (processor.processedTrack) await waitForAudioTime(context, 250);
  })();
  const entry: Chain = {
    context,
    processor,
    ready,
    levels,
    gate,
    setLevel: mic.setLevel,
    measure: (ms, deadline) => measure(context, processor.processedTrack!, ms, deadline),
    restart: async () => {
      const previous = processor.processedTrack;
      // Match LiveKit's restart contract: it does not provide the AudioContext.
      await processor.restart({ kind: Track.Kind.Audio, track: mic.track } as Parameters<MicProcessor["restart"]>[0]);
      previous?.stop();
      if (processor.processedTrack) await waitForAudioTime(context, 250);
    },
    stop: async () => {
      processor.processedTrack?.stop();
      await processor.destroy();
      mic.stop();
      release();
    },
  };
  chains.push(entry);
  return chains.length - 1;
}

async function chain(config: MicProcessingConfig, signal: "tone" | "noise", rmsDb: number): Promise<number> {
  const id = beginChain(config, signal, rmsDb);
  await chains[id].ready;
  return id;
}

/** RNNoise must meet the unchanged threshold over three consecutive audio windows. */
async function measureBelow(id: number, threshold: number): Promise<number> {
  const readings: number[] = [];
  let consecutive: number[] = [];
  const deadline = performance.now() + AUDIO_PROGRESS_TIMEOUT_MS;
  while (performance.now() < deadline) {
    let db: number;
    try {
      db = await chains[id].measure(300, deadline);
    } catch (error) {
      throw new Error(
        `Suppression measurement below ${threshold} dBFS failed after rendered windows ` +
          `[${readings.map((db) => db.toFixed(2)).join(", ")}]: ${String(error)}`,
      );
    }
    readings.push(db);
    consecutive = db < threshold ? [...consecutive, db] : [];
    if (consecutive.length === 3) return Math.max(...consecutive);
  }
  throw new Error(
    `Suppression did not settle below ${threshold} dBFS for three rendered windows: ${readings.map((db) => db.toFixed(2)).join(", ")}`,
  );
}

const baseSettings: MicSettings = {
  ...DEFAULT_VOICE_INPUT_SETTINGS,
  channelCount: 2,
  echoCancellation: false,
  autoGainControl: false,
  inputVolume: 100,
};

(window as any).voiceProbe = {
  sampleRate: () => {
    const { context, release } = acquireVoiceAudioContext();
    release();
    return context.sampleRate;
  },
  chain,
  beginChain,
  ready: (id: number) => chains[id].ready,
  restart: (id: number) => chains[id].restart(),
  beginRestart: (id: number) => {
    chains[id].ready = chains[id].restart();
  },
  trackId: (id: number) => chains[id].processor.processedTrack?.id,
  measure: (id: number, ms?: number) => chains[id].measure(ms),
  measureBelow,
  configure: (id: number, config: MicProcessingConfig) => chains[id].processor.configure(config),
  transmit: (id: number, on: boolean) => chains[id].processor.setTransmitting(on),
  silence: (id: number, on: boolean) => chains[id].processor.setSilenced(on),
  mute: (id: number, on: boolean) => chains[id].processor.setMuted(on),
  filtering: (id: number) => chains[id].processor.filtering,
  filterLatency: (id: number) => chains[id].processor.filterLatencyMs,
  async frequency(id: number) {
    const { context, processor } = chains[id];
    const source = context.createMediaStreamSource(new MediaStream([processor.processedTrack!]));
    const analyser = context.createAnalyser();
    analyser.fftSize = 16384;
    analyser.smoothingTimeConstant = 0;
    const silent = context.createGain();
    silent.gain.value = 0;
    source.connect(analyser).connect(silent).connect(context.destination);
    try {
      await waitForAudioTime(context, 450);
      const spectrum = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(spectrum);
      let peak = 1;
      for (let bin = 2; bin < Math.ceil((1500 * analyser.fftSize) / context.sampleRate); bin++) {
        if (spectrum[bin] > spectrum[peak]) peak = bin;
      }
      return (peak * context.sampleRate) / analyser.fftSize;
    } finally {
      source.disconnect();
      analyser.disconnect();
      silent.disconnect();
    }
  },
  denoising: (id: number) => chains[id].processor.denoising,
  denoiseLatency: (id: number) => chains[id].processor.denoiseLatencyMs,
  failDenoiser: (id: number) => {
    const processor = chains[id].processor as any;
    processor.denoiser.node.onprocessorerror(new Event("processorerror"));
  },
  levels: (id: number) => chains[id].levels.slice(-5),
  gate: (id: number) => chains[id].gate.slice(),
  setLevel: (id: number, db: number) => chains[id].setLevel(db),
  stop: (id: number) => chains[id].stop(),
  async sleep(milliseconds: number) {
    const running = [...new Set(chains.map((chain) => chain.context))].filter((context) => context.state === "running");
    if (running.length) await Promise.all(running.map((context) => waitForAudioTime(context, milliseconds)));
    else await sleep(milliseconds);
  },
  availability: () => enhancedAvailability(),
  capture: (overrides: Partial<MicSettings>) => micCaptureOptions({ ...baseSettings, ...overrides }, "", null),
  config: (overrides: Partial<MicSettings>) => micProcessingConfig({ ...baseSettings, ...overrides }, null),
  needs: (overrides: Partial<MicSettings>) =>
    needsMicProcessing(micProcessingConfig({ ...baseSettings, ...overrides }, null)),
  normalize: (value: Partial<VoiceInputSettings>) => normalizeVoiceInput(value),
  previewSounds: () => previewSounds,
};

/** the settings screen's voice sections, with their own state in place of the livekit context */
function Settings() {
  const [settings, setSettings] = useState<MicSettings>(baseSettings);
  const update = (next: Partial<MicSettings>) => setSettings((previous) => ({ ...previous, ...next }));
  const preview = useMicPreview(settings, "", "");
  const held = usePushToTalk(settings.pushToTalkKey, settings.inputMode === "pushToTalk");
  const muteHeld = usePushToTalk(settings.pushToMuteKey, settings.inputMode === "voiceActivity");
  (window as any).voiceSettings = settings;
  return (
    <div>
      <input aria-label="Message" />
      <output data-testid="ptt-held">{held ? "held" : "released"}</output>
      <output data-testid="mute-held">{muteHeld ? "held" : "released"}</output>
      <NoiseSuppressionSettings settings={settings} onChange={update} />
      <SidetoneSettings settings={settings} onChange={update} />
      <VoiceFilterSettings settings={settings} onChange={update} />
      <InputModeSettings settings={settings} onChange={update} preview={preview} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Settings />);
