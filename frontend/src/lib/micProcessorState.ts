import type { VoiceFilter, VoiceFilterOptions } from "./voiceFilterSettings";

/**
 * What the microphone chain is and how it is doing, without the chain itself
 * (lib/micProcessor), which needs livekit and the worklets: settings and the
 * app's startup read these, and should not load all of that to do it.
 */

/** What the microphone chain does to the audio before it is published. */
export interface MicProcessingConfig {
  /** Optional for older callers; absent means ordinary voice. */
  voiceFilter?: VoiceFilter;
  voiceFilterOptions?: Partial<VoiceFilterOptions>;
  /** input volume as a multiplier; 1 leaves the level alone */
  gain: number;
  /** run RNNoise over the microphone */
  denoise: boolean;
  /**
   * send nothing quieter than this, in dBFS; "auto" follows the background
   * noise and opens when you are clearly above it; null sends everything
   */
  threshold: number | "auto" | null;
  /** send nothing unless setTransmitting(true) */
  pushToTalk: boolean;
  /**
   * send nothing while setSilenced(true): push to talk the other way round,
   * and only without it. Optional for older callers; absent means no such key.
   */
  pushToMute?: boolean;
  /** keep sending this long after push to talk is released */
  releaseDelayMs: number;
}

/** RNNoise is trained on 48 kHz audio and the worklet assumes it */
export const RNNOISE_SAMPLE_RATE = 48000;

// Once RNNoise has failed to load there is no point retrying on every call; the
// same thing (a blocked fetch, a missing worklet) will fail again.
let denoiseFailure: unknown = null;
const denoiseFailureListeners = new Set<() => void>();

/** why enhanced noise suppression could not start in this page, if it could not */
export const getDenoiseFailure = () => denoiseFailure;

export function subscribeDenoiseFailure(listener: () => void): () => void {
  denoiseFailureListeners.add(listener);
  return () => denoiseFailureListeners.delete(listener);
}

/** enhanced noise suppression could not start; said once, and remembered for the page */
export function reportDenoiseFailure(error: unknown) {
  if (denoiseFailure) return;
  console.error("[voice] enhanced noise suppression is unavailable:", error);
  denoiseFailure = error ?? new Error("unknown failure");
  denoiseFailureListeners.forEach((listener) => listener());
}
