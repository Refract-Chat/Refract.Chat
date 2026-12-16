import { useSyncExternalStore } from "react";
import { masterVolumePercent } from "@refract-chat/sdk";
import {
  DEFAULT_VOICE_FILTER_OPTIONS,
  normalizeVoiceFilter,
  normalizeVoiceFilterOptions,
  type VoiceFilter,
  type VoiceFilterOptions,
} from "./voiceFilterSettings";
import type { AudioCaptureOptions, LocalAudioTrack } from "livekit-client";
import { localControlLink } from "./localControlLink";

// the chain itself (lib/micProcessor) and livekit load with the first microphone, not with the app
import {
  RNNOISE_SAMPLE_RATE,
  getDenoiseFailure,
  subscribeDenoiseFailure,
  type MicProcessingConfig,
} from "./micProcessorState";

/**
 * off: the microphone as captured.
 * standard: the browser's own suppression, which takes out steady hiss and hum.
 * enhanced: local RNNoise and speech detection for automatic sensitivity.
 */
export type NoiseSuppressionMode = "off" | "standard" | "enhanced";

export type InputMode = "voiceActivity" | "pushToTalk";

/**
 * A key by its physical position (`code`), so it keeps working when the
 * keyboard layout changes, or a mouse button other than the two used to click.
 * `label` is what the key showed when it was bound.
 */
export type PushToTalkBinding =
  | { kind: "key"; code: string; label: string }
  | { kind: "mouse"; button: number; label: string };

/** How the microphone is cleaned up and when it is sent. Part of the persisted audio settings. */
export interface VoiceInputSettings {
  voiceFilter: VoiceFilter;
  voiceFilterOptions: VoiceFilterOptions;
  /** Hear the filtered call microphone locally; independent of outgoing volume. */
  voiceFilterSidetone: boolean;
  /** Local monitoring volume, 0–100 percent. */
  voiceFilterSidetoneVolume: number;
  noiseSuppressionMode: NoiseSuppressionMode;
  inputMode: InputMode;
  /** transmit when clearly louder than the background noise, rather than above sensitivityDb */
  autoSensitivity: boolean;
  /** in dBFS; only used with autoSensitivity off. The minimum sends everything. */
  sensitivityDb: number;
  pushToTalkKey: PushToTalkBinding | null;
  /** keep sending this long after the key comes up, so the last word is not cut off */
  pushToTalkReleaseMs: number;
  /** Play local blips when push to talk is pressed and released. */
  pushToTalkSoundEnabled: boolean;
  /** PTT blip volume, 0–100 percent; 100 uses the original cue level, scaled by notification volume. */
  pushToTalkSoundVolume: number;
  /**
   * Push to talk the other way round: held to send nothing, under voice
   * activity. Null until someone chooses one, and never in use with push to talk.
   */
  pushToMuteKey: PushToTalkBinding | null;
}

export const DEFAULT_VOICE_INPUT_SETTINGS: VoiceInputSettings = {
  voiceFilter: "off",
  voiceFilterOptions: DEFAULT_VOICE_FILTER_OPTIONS,
  voiceFilterSidetone: false,
  voiceFilterSidetoneVolume: 25,
  noiseSuppressionMode: "enhanced",
  inputMode: "voiceActivity",
  autoSensitivity: true,
  sensitivityDb: -50,
  pushToTalkKey: null,
  pushToTalkReleaseMs: 200,
  pushToTalkSoundEnabled: true,
  pushToTalkSoundVolume: 100,
  pushToMuteKey: null,
};

/** the range the sensitivity slider and level meter cover, in dBFS */
export const MIN_SENSITIVITY_DB = -100;
export const MAX_SENSITIVITY_DB = 0;
export const MAX_PUSH_TO_TALK_RELEASE_MS = 1000;

/** the capture and processing settings the microphone is built from */
export interface MicSettings extends VoiceInputSettings {
  channelCount: 1 | 2;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** percent, 100 untouched */
  inputVolume: number;
}

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

/** a saved push to talk or push to mute key, or null for anything that is not one */
const validBinding = (key: PushToTalkBinding | null | undefined): PushToTalkBinding | null =>
  key &&
  typeof key.label === "string" &&
  ((key.kind === "key" && typeof key.code === "string" && key.code !== "") ||
    (key.kind === "mouse" && typeof key.button === "number"))
    ? key
    : null;

/**
 * The key held to change what is sent, for the input mode in use: push to
 * talk's opens the microphone, and under voice activity push to mute's shuts
 * it. Only one of them is ever listened for, which is what lets the desktop
 * app and an activity's page watch a single key.
 */
export const heldKeyBinding = (
  voice: Pick<VoiceInputSettings, "inputMode" | "pushToTalkKey" | "pushToMuteKey">,
): PushToTalkBinding | null => (voice.inputMode === "pushToTalk" ? voice.pushToTalkKey : voice.pushToMuteKey);

/** Stored preferences are loosely typed, so anything unrecognised falls back to the default. */
export function normalizeVoiceInput(settings: Partial<VoiceInputSettings>): VoiceInputSettings {
  const defaults = DEFAULT_VOICE_INPUT_SETTINGS;
  const validKey = validBinding(settings.pushToTalkKey);
  return {
    noiseSuppressionMode: ["off", "standard", "enhanced"].includes(settings.noiseSuppressionMode as string)
      ? (settings.noiseSuppressionMode as NoiseSuppressionMode)
      : defaults.noiseSuppressionMode,
    voiceFilter: normalizeVoiceFilter(settings.voiceFilter),
    voiceFilterOptions: normalizeVoiceFilterOptions(settings.voiceFilterOptions, settings.voiceFilter),
    voiceFilterSidetone: settings.voiceFilterSidetone === true,
    voiceFilterSidetoneVolume: clamp(settings.voiceFilterSidetoneVolume, 0, 100, defaults.voiceFilterSidetoneVolume),
    inputMode: settings.inputMode === "pushToTalk" ? "pushToTalk" : "voiceActivity",
    autoSensitivity:
      typeof settings.autoSensitivity === "boolean" ? settings.autoSensitivity : defaults.autoSensitivity,
    sensitivityDb: clamp(settings.sensitivityDb, MIN_SENSITIVITY_DB, MAX_SENSITIVITY_DB, defaults.sensitivityDb),
    pushToTalkKey: validKey,
    pushToTalkSoundEnabled:
      typeof settings.pushToTalkSoundEnabled === "boolean"
        ? settings.pushToTalkSoundEnabled
        : defaults.pushToTalkSoundEnabled,
    pushToTalkSoundVolume: clamp(settings.pushToTalkSoundVolume, 0, 100, defaults.pushToTalkSoundVolume),
    pushToTalkReleaseMs: clamp(
      settings.pushToTalkReleaseMs,
      0,
      MAX_PUSH_TO_TALK_RELEASE_MS,
      defaults.pushToTalkReleaseMs,
    ),
    pushToMuteKey: validBinding(settings.pushToMuteKey),
  };
}

// ---------------------------------------------------------------------------
// the call's audio context

/**
 * Chromium resamples between a context and its streams, so the call's context
 * can run at the rate RNNoise needs whatever the output device uses. Firefox
 * cannot connect a microphone to a context at a different rate from it, and
 * Safari's support is uncertain, so those keep the device's rate and only get
 * enhanced suppression when that happens to be 48 kHz.
 */
const RESAMPLES_STREAMS = typeof navigator !== "undefined" && /Chrome\//.test(navigator.userAgent);

let sharedContext: AudioContext | null = null;
let holders = 0;
const contextListeners = new Set<() => void>();

/**
 * One AudioContext for everything voice: the call's playback and microphone
 * (handed to livekit as its web audio mix context) and the settings mic test.
 * Held while in use and suspended once nothing holds it, so an idle page is not
 * keeping an audio device open.
 */
export function acquireVoiceAudioContext(): { context: AudioContext; release: () => void } {
  if (!sharedContext || sharedContext.state === "closed") {
    sharedContext = new AudioContext({
      latencyHint: "interactive",
      ...(RESAMPLES_STREAMS ? { sampleRate: RNNOISE_SAMPLE_RATE } : {}),
    });
    contextListeners.forEach((listener) => listener());
  }
  const context = sharedContext;
  holders++;
  if (context.state === "suspended") {
    void context.resume().catch(() => {
      /* needs a gesture; the call and the mic test each recover on the next one */
    });
  }

  let released = false;
  return {
    context,
    release: () => {
      if (released) return;
      released = true;
      holders--;
      if (holders === 0 && context === sharedContext) void context.suspend().catch(() => {});
    },
  };
}

/** the voice context while something holds it, e.g. during a call */
export const currentVoiceAudioContext = (): AudioContext | null => (holders > 0 ? sharedContext : null);

// ---------------------------------------------------------------------------
// enhanced noise suppression availability

export type EnhancedAvailability =
  | { available: true }
  | { available: false; reason: "unsupported" | "sample-rate" | "failed"; sampleRate?: number }
  /** not yet known: depends on the output device's rate, found out when audio first starts */
  | { available: null };

export function enhancedAvailability(context: BaseAudioContext | null = sharedContext): EnhancedAvailability {
  if (typeof AudioWorkletNode === "undefined" || typeof WebAssembly === "undefined") {
    return { available: false, reason: "unsupported" };
  }
  if (getDenoiseFailure()) return { available: false, reason: "failed" };
  if (context) {
    return context.sampleRate === RNNOISE_SAMPLE_RATE
      ? { available: true }
      : { available: false, reason: "sample-rate", sampleRate: context.sampleRate };
  }
  return RESAMPLES_STREAMS ? { available: true } : { available: null };
}

function subscribeAvailability(listener: () => void) {
  contextListeners.add(listener);
  const unsubscribe = subscribeDenoiseFailure(listener);
  return () => {
    contextListeners.delete(listener);
    unsubscribe();
  };
}

// memoised by what it depends on, since useSyncExternalStore compares snapshots by identity
let lastAvailability: { key: string; value: EnhancedAvailability } | null = null;
function availabilitySnapshot(): EnhancedAvailability {
  const value = enhancedAvailability();
  const key = JSON.stringify(value);
  if (lastAvailability?.key !== key) lastAvailability = { key, value };
  return lastAvailability.value;
}

export function useEnhancedAvailability(): EnhancedAvailability {
  return useSyncExternalStore(subscribeAvailability, availabilitySnapshot);
}

// ---------------------------------------------------------------------------
// building the microphone

/** whether RNNoise will run, rather than just being asked for */
function denoises(settings: MicSettings, context: BaseAudioContext | null) {
  return settings.noiseSuppressionMode === "enhanced" && enhancedAvailability(context).available === true;
}

/**
 * getUserMedia constraints for the microphone. Asking for enhanced suppression
 * where RNNoise cannot run gets the browser's suppression instead, rather than
 * none.
 */
export function micCaptureOptions(
  settings: MicSettings,
  deviceId: string,
  context: BaseAudioContext | null,
): AudioCaptureOptions {
  const voice = normalizeVoiceInput(settings);
  return {
    channelCount: settings.channelCount,
    echoCancellation: settings.echoCancellation,
    noiseSuppression:
      voice.noiseSuppressionMode === "standard" ||
      (voice.noiseSuppressionMode === "enhanced" && !denoises({ ...settings, ...voice }, context)),
    autoGainControl: settings.autoGainControl,
    // ideal rather than exact, so an unplugged device falls back to the default
    deviceId: deviceId ? { ideal: deviceId } : undefined,
  };
}

export function micProcessingConfig(settings: MicSettings, context: BaseAudioContext | null): MicProcessingConfig {
  const voice = normalizeVoiceInput(settings);
  const pushToTalk = voice.inputMode === "pushToTalk";
  // push to talk decides by the key alone; the slider all the way down is an open mic
  let threshold: MicProcessingConfig["threshold"] = null;
  if (!pushToTalk) {
    if (voice.autoSensitivity) threshold = "auto";
    else if (voice.sensitivityDb > MIN_SENSITIVITY_DB) threshold = voice.sensitivityDb;
  }
  return {
    gain: masterVolumePercent(settings.inputVolume) / 100,
    voiceFilter: voice.voiceFilter,
    voiceFilterOptions: voice.voiceFilterOptions,
    denoise: denoises({ ...settings, ...voice }, context),
    threshold,
    pushToTalk,
    // the gate is what its key shuts, so a key bound means a gate even for an open mic; so does the
    // desktop app's local control, through which a program outside the app can hold it with no key bound
    pushToMute: !pushToTalk && (voice.pushToMuteKey !== null || localControlLink.isEnabled()),
    releaseDelayMs: voice.pushToTalkReleaseMs,
  };
}

/**
 * Whether the microphone has to go through MicProcessor at all. Only an open
 * mic with nothing else asked of it (no suppression beyond the browser's, full
 * volume, sensitivity all the way down, no push to mute key) skips it and is
 * published as captured: a web audio graph that a suspended context stops would
 * otherwise stand between the person and being heard, for no benefit.
 */
export const needsMicProcessing = (config: MicProcessingConfig) =>
  config.gain !== 1 ||
  config.denoise ||
  config.threshold !== null ||
  config.pushToTalk ||
  config.pushToMute === true ||
  normalizeVoiceFilter(config.voiceFilter) !== "off";

// ---------------------------------------------------------------------------
// whether you are transmitting

/**
 * Whether the call's microphone gate is open, as MicProcessorBridge hears it
 * from the chain; null when the microphone has no chain, i.e. an open mic.
 * RoomStateBridge shows it as your speaking ring.
 */
let localGate: boolean | null = null;
const localGateListeners = new Set<() => void>();

export function setLocalGate(open: boolean | null): void {
  if (open === localGate) return;
  localGate = open;
  localGateListeners.forEach((listener) => listener());
}

export function useLocalGate(): boolean | null {
  return useSyncExternalStore(
    (listener) => {
      localGateListeners.add(listener);
      return () => localGateListeners.delete(listener);
    },
    () => localGate,
  );
}

/**
 * Whether push to mute's key is holding the call's microphone shut, as
 * MicProcessorBridge hears it. Only you are shown it, on the call panel's
 * microphone: to everyone else it is a gate that has not opened.
 */
let heldMute = false;
const heldMuteListeners = new Set<() => void>();

export function setHeldMute(on: boolean): void {
  if (on === heldMute) return;
  heldMute = on;
  heldMuteListeners.forEach((listener) => listener());
}

export function useHeldMute(): boolean {
  return useSyncExternalStore(
    (listener) => {
      heldMuteListeners.add(listener);
      return () => heldMuteListeners.delete(listener);
    },
    () => heldMute,
  );
}

/**
 * Capture a microphone ready to publish, with its processor already attached.
 * Attaching one after publishing would send the raw microphone for a moment,
 * which under push to talk is an open mic.
 */
export async function createMicTrack(
  settings: MicSettings,
  deviceId: string,
  context: AudioContext,
): Promise<LocalAudioTrack> {
  const [{ createLocalAudioTrack }, { MicProcessor }] = await Promise.all([
    import("livekit-client"),
    import("./micProcessor"),
  ]);
  const track = await createLocalAudioTrack(micCaptureOptions(settings, deviceId, context));
  const config = micProcessingConfig(settings, context);
  if (!needsMicProcessing(config)) return track;

  track.setAudioContext(context);
  try {
    await track.setProcessor(new MicProcessor(config));
  } catch (error) {
    console.error("[voice] could not start microphone processing:", error);
    // push to talk that could not start would be an open mic; joining muted
    // at least shows that something is wrong
    if (config.pushToTalk) await track.mute();
  }
  return track;
}
