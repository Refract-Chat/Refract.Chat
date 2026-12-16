import stretchWorkletUrl from "signalsmith-stretch?url";
// Keep a same-origin file: production CSP disallows data: worklet modules.
import limiterWorkletUrl from "./voiceFilterLimiter.worklet.js?url&no-inline";
import textureWorkletUrl from "./voiceCharacterTexture.worklet.js?url&no-inline";
import { normalizeVoiceFilterOptions, type VoiceFilterOptions } from "./voiceFilterSettings";

export {
  normalizeVoiceFilter,
  normalizeVoiceFilterOptions,
  type VoiceFilter,
  type VoiceFilterOptions,
} from "./voiceFilterSettings";

let failure: unknown = null;
const listeners = new Set<() => void>();
export const getVoiceFilterFailure = () => failure;
export const subscribeVoiceFilterFailure = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function reportVoiceFilterFailure(error: unknown) {
  if (failure) return;
  failure = error ?? new Error("Voice filter failed");
  console.error("[voice] character filters unavailable:", failure);
  listeners.forEach((listener) => listener());
}

const modules = new WeakMap<AudioContext, Promise<void>>();

export interface VoiceFilterGraph {
  input: GainNode;
  output: AudioWorkletNode;
  latency: number;
  configure: (options: Partial<VoiceFilterOptions>) => void;
  destroy: () => void;
}

/**
 * Use the published WASM worklet directly, with bounded initialization and
 * explicit cleanup. Its factory otherwise waits indefinitely on a failed node.
 * The worklet asset includes WASM and is bundled locally through Vite.
 */
export async function createVoiceFilterGraph(
  context: AudioContext,
  onFailure: (error: unknown) => void,
  isCurrent: () => boolean,
): Promise<VoiceFilterGraph> {
  let loading = modules.get(context);
  if (!loading) {
    loading = Promise.all([
      context.audioWorklet.addModule(stretchWorkletUrl),
      context.audioWorklet.addModule(limiterWorkletUrl),
      context.audioWorklet.addModule(textureWorkletUrl),
    ]).then(() => undefined);
    modules.set(context, loading);
    loading.catch(() => modules.delete(context));
  }
  await loading;
  if (!isCurrent()) throw new Error("Voice filter loading superseded");
  const input = new AudioWorkletNode(context, "signalsmith-stretch", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  const pending = new Map<number | "ready", { resolve: (value: any) => void; reject: (error: unknown) => void }>();
  let nextId = 0;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rpc = (method: string, ...args: unknown[]) =>
    new Promise<any>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      input.port.postMessage([id, method, ...args]);
    });
  const ready = new Promise<void>((resolve, reject) => {
    pending.set("ready", { resolve, reject });
  });
  input.port.onmessage = ({ data }) => {
    const request = pending.get(data[0]);
    if (!request) return;
    pending.delete(data[0]);
    request.resolve(data[1]);
  };
  const fail = (error: unknown) => {
    pending.forEach((request) => request.reject(error));
    pending.clear();
    if (!destroyed) onFailure(error);
  };
  input.onprocessorerror = () => fail(new Error("Voice filter worklet stopped processing"));

  // Remove rumble before shifting, retaining lower fundamentals in deep voices.
  const entry = context.createGain();
  const shifted = context.createGain();
  shifted.gain.value = 0;
  const natural = context.createGain();
  natural.gain.value = 0;
  const naturalDelay = context.createDelay(0.5);
  const highpass = context.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 50;
  const bass = context.createBiquadFilter();
  bass.type = "lowshelf";
  bass.frequency.value = 250;
  const mud = context.createBiquadFilter();
  mud.type = "peaking";
  mud.frequency.value = 430;
  mud.Q.value = 0.8;
  mud.gain.value = 0;
  const tone = context.createBiquadFilter();
  tone.type = "peaking";
  tone.Q.value = 0.8;
  const lowpass = context.createBiquadFilter();
  lowpass.type = "lowpass";
  const oscillator = context.createOscillator();
  const texture = new AudioWorkletNode(context, "refract-voice-character-texture", { outputChannelCount: [2] });
  texture.onprocessorerror = () => fail(new Error("Voice character texture stopped processing"));
  const clean = context.createGain();
  const ring = context.createGain();
  ring.gain.value = 0;
  const carrier = context.createOscillator();
  carrier.connect(ring.gain);
  const ringMix = context.createGain();
  ringMix.gain.value = 0;
  const chorus = context.createDelay(0.02);
  chorus.delayTime.value = 0.006;
  const chorusDepth = context.createGain();
  chorusDepth.gain.value = 0;
  const chorusMix = context.createGain();
  chorusMix.gain.value = 0;
  oscillator.connect(chorusDepth).connect(chorus.delayTime);
  const saturation = context.createWaveShaper();
  const output = context.createGain();
  const limiter = new AudioWorkletNode(context, "refract-voice-filter-limiter", { outputChannelCount: [2] });
  limiter.onprocessorerror = () => fail(new Error("Voice filter limiter stopped processing"));
  entry.connect(highpass).connect(input);
  input.connect(shifted).connect(bass);
  highpass.connect(naturalDelay).connect(natural).connect(bass);
  bass.connect(mud).connect(tone).connect(saturation).connect(lowpass);
  lowpass.connect(texture);
  texture.connect(clean).connect(output);
  texture.connect(ring).connect(ringMix).connect(output);
  lowpass.connect(chorus).connect(chorusMix).connect(output);
  output.connect(limiter);
  oscillator.start();
  carrier.start();

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    pending.forEach((request) => request.reject(new Error("Voice filter disposed")));
    pending.clear();
    input.onprocessorerror = null;
    input.port.onmessage = null;
    input.port.close();
    oscillator.stop();
    carrier.stop();
    limiter.onprocessorerror = null;
    limiter.port.postMessage({ type: "destroy" });
    limiter.port.close();
    texture.onprocessorerror = null;
    texture.port.postMessage({ type: "destroy" });
    texture.port.close();
    [
      entry,
      shifted,
      natural,
      naturalDelay,
      input,
      highpass,
      bass,
      mud,
      tone,
      lowpass,
      oscillator,
      texture,
      clean,
      ring,
      carrier,
      ringMix,
      chorus,
      chorusDepth,
      chorusMix,
      saturation,
      output,
      limiter,
    ].forEach((node) => node.disconnect());
  };

  try {
    const initialize = async () => {
      await ready;
      // Longer analysis improves vowel/formant resolution; eight overlaps keep
      // transitions smooth while split computation avoids large CPU bursts.
      await rpc("configure", { blockMs: 48, intervalMs: 6, splitComputation: true });
      return Number(await rpc("latency"));
    };
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Voice filter initialization timed out")), 10_000);
    });
    const latency = await Promise.race([initialize(), timeout]);
    clearTimeout(timer);
    if (!Number.isFinite(latency) || latency < 0 || latency > 0.5) throw new Error("Invalid filter latency");
    let currentOptions: string | undefined;
    let currentShift: string | undefined;
    let currentDrive: number | undefined;
    let shiftBusy = false;
    let queuedShift: Record<string, unknown> | undefined;
    const scheduleShift = () => {
      if (destroyed || shiftBusy || !queuedShift) return;
      const next = queuedShift;
      queuedShift = undefined;
      shiftBusy = true;
      void rpc("schedule", next).then(() => {
        shiftBusy = false;
        scheduleShift();
      }, fail);
    };
    return {
      input: entry,
      output: limiter,
      // Include color delay, its maximum modulation, and limiter lookahead.
      latency: latency + 0.00635 + Math.ceil(context.sampleRate * 0.002) / context.sampleRate,
      destroy,
      configure(value) {
        const options = normalizeVoiceFilterOptions(value);
        const key = JSON.stringify(options);
        if (destroyed || currentOptions === key) return;
        const first = currentOptions === undefined;
        currentOptions = key;
        const robot = options.robot / 100;
        const config = {
          pitch: options.pitch,
          formant: options.resonance,
          shift: options.pitch !== 0 || options.resonance !== 0,
          air: options.breathiness * 0.0015,
          tremble: options.quaver * 0.002,
          jitter: options.quaver * 0.0000035,
          ring: robot * 0.35,
          chorus: robot * 0.075,
          drive: 1 + robot * 0.4,
        };
        const now = context.currentTime;
        const target = (parameter: AudioParam, value: number, seconds = 0.03) => {
          if (first) parameter.setValueAtTime(value, now);
          else parameter.setTargetAtTime(value, now, seconds);
        };
        const shiftKey = `${config.pitch}:${config.formant}`;
        if (currentShift !== shiftKey) {
          currentShift = shiftKey;
          // Coalesce rapid slider input; only pitch/resonance need a WASM update.
          queuedShift = {
            active: config.shift,
            semitones: config.pitch,
            formantSemitones: config.formant,
            formantCompensation: true,
            tonalityHz: 8000,
            formantBaseHz: config.pitch < 0 ? 100 : 180,
          };
          scheduleShift();
        }
        naturalDelay.delayTime.value = latency;
        target(shifted.gain, config.shift ? 1 : 0, 0.015);
        target(natural.gain, config.shift ? 0 : 1, 0.015);
        texture.port.postMessage({ type: "config", air: config.air, tremble: config.tremble, jitter: config.jitter });
        target(oscillator.frequency, 0.55, 0.04);
        target(carrier.frequency, 45);
        target(ringMix.gain, config.ring);
        target(clean.gain, 1 - config.ring * 0.5 - config.chorus * 0.5);
        target(chorusMix.gain, config.chorus);
        target(chorusDepth.gain, config.chorus ? 0.00035 : 0, 0.04);
        target(highpass.frequency, 50);
        target(bass.gain, options.warmth);
        target(tone.frequency, 2400, 0.02);
        target(tone.gain, -options.warmth * 0.15, 0.02);
        target(lowpass.frequency, Math.min(12000, context.sampleRate * 0.45), 0.02);
        if (currentDrive === config.drive) return;
        currentDrive = config.drive;
        if (config.drive === 1) saturation.curve = null;
        else {
          const curve = new Float32Array(4097);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = Math.tanh(x * config.drive) / config.drive;
          }
          saturation.curve = curve;
        }
      },
    };
  } catch (error) {
    destroy();
    throw error;
  }
}
