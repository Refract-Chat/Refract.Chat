/* global AudioWorkletProcessor, registerProcessor, sampleRate */
import { Rnnoise } from "@shiguredo/rnnoise-wasm";
import { DenoiseFrames, DENOISE_LATENCY_MS } from "./voiceDenoiserCore.js";

// One loaded module per AudioContext, with independent state for each mic.
let engine;

class VoiceDenoiserProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.alive = true;
    this.frames = null;
    this.port.onmessage = ({ data }) => {
      if (data?.type === "destroy") {
        this.alive = false;
        this.frames?.destroy();
        this.frames = null;
      }
    };
    void this.initialize();
  }

  async initialize() {
    try {
      if (sampleRate !== 48000) throw new Error("RNNoise requires 48 kHz audio");
      engine ??= Rnnoise.load().catch((error) => {
        engine = null;
        throw error;
      });
      const loaded = await engine;
      if (!this.alive) return;
      this.frames = new DenoiseFrames(loaded);
      this.port.postMessage({ type: "ready", latencyMs: DENOISE_LATENCY_MS });
    } catch (error) {
      this.fail(error);
    }
  }

  fail(error) {
    if (!this.alive) return;
    this.frames?.destroy();
    this.frames = null;
    this.port.postMessage({ type: "error", message: String(error?.message ?? error) });
  }

  process(inputs, outputs) {
    if (!this.alive) return false;
    for (const output of outputs) for (const channel of output) channel.fill(0);
    if (this.frames) {
      try {
        this.frames.process(inputs[0] ?? [], outputs[0], outputs[1]);
      } catch (error) {
        for (const output of outputs) for (const channel of output) channel.fill(0);
        this.fail(error);
      }
    }
    return true;
  }
}

registerProcessor("refract-voice-denoiser", VoiceDenoiserProcessor);
