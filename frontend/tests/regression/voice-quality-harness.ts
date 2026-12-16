import { createVoiceFilterGraph, type VoiceFilterOptions } from "../../src/lib/voiceFilters";
import recorderUrl from "./voice-quality-recorder.worklet.js?url&no-inline";
import { AUDIO_PROGRESS_TIMEOUT_MS } from "./audio-test-time";

function wave(samples: Float32Array, sampleRate: number) {
  const data = new Uint8Array(44 + samples.length * 2);
  const header = new DataView(data.buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) data[offset + i] = text.charCodeAt(i);
  };
  write(0, "RIFF");
  header.setUint32(4, data.length - 8, true);
  write(8, "WAVE");
  write(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  write(36, "data");
  header.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++)
    header.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  let binary = "";
  for (let i = 0; i < data.length; i += 16384) binary += String.fromCharCode(...data.subarray(i, i + 16384));
  return btoa(binary);
}

async function render(
  encoded: string,
  options: Partial<VoiceFilterOptions> | "off",
  gain = 1,
  sampleRate = 48000,
  windows: Record<string, [number, number]> = {},
) {
  const context = new AudioContext({ sampleRate, latencyHint: "interactive" });
  let filter: Awaited<ReturnType<typeof createVoiceFilterGraph>> | null = null;
  let source: AudioBufferSourceNode | undefined;
  let volume: GainNode | undefined;
  let recorder: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await context.resume();
    await context.audioWorklet.addModule(recorderUrl);
    const data = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const buffer = await context.decodeAudioData(data.buffer);
    let error: unknown = null;
    filter =
      options === "off"
        ? null
        : await createVoiceFilterGraph(
            context,
            (failure) => {
              error = failure;
            },
            () => true,
          );
    if (options !== "off") filter!.configure(options);
    source = context.createBufferSource();
    source.buffer = buffer;
    volume = context.createGain();
    volume.gain.value = gain;
    source.connect(volume);
    const start = Math.ceil(((context.currentTime + 0.1) * sampleRate) / 128) * 128;
    const length = Math.ceil((buffer.duration + (filter?.latency ?? 0) + 0.3) * sampleRate);
    recorder = new AudioWorkletNode(context, "voice-quality-recorder", { processorOptions: { start, length } });
    if (filter) {
      volume.connect(filter.input);
      filter.output.connect(recorder);
    } else volume.connect(recorder);
    recorder.connect(context.destination);
    const recording = new Promise<Float32Array>((resolve, reject) => {
      recorder!.port.onmessage = ({ data }) => resolve(data);
      recorder!.onprocessorerror = () => reject(new Error("Recorder failed"));
      timer = setTimeout(
        () => reject(new Error(`Recording stalled (${context.state}, audio time ${context.currentTime.toFixed(2)} s)`)),
        buffer.duration * 1000 + AUDIO_PROGRESS_TIMEOUT_MS,
      );
    });
    source.start(start / sampleRate);
    const samples = await recording;
    if (error) throw error;
    let peak = 0,
      squares = 0,
      nonfinite = 0,
      largestStep = 0;
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) nonfinite++;
      peak = Math.max(peak, Math.abs(samples[i]));
      squares += samples[i] * samples[i];
      if (i) largestStep = Math.max(largestStep, Math.abs(samples[i] - samples[i - 1]));
    }
    const levels: Record<string, number> = {};
    for (const [name, [from, to]] of Object.entries(windows)) {
      const start = Math.round((from + (filter?.latency ?? 0)) * sampleRate);
      const end = Math.round((to + (filter?.latency ?? 0)) * sampleRate);
      let energy = 0;
      for (let i = start; i < end; i++) energy += samples[i] ** 2;
      levels[name] = 10 * Math.log10(energy / (end - start));
    }
    return {
      wav: wave(samples, sampleRate),
      latencyMs: (filter?.latency ?? 0) * 1000,
      peakDb: 20 * Math.log10(peak),
      rmsDb: 10 * Math.log10(squares / samples.length),
      peak,
      nonfinite,
      largestStep,
      duration: length / sampleRate,
      levels,
    };
  } finally {
    clearTimeout(timer);
    filter?.destroy();
    source?.disconnect();
    volume?.disconnect();
    recorder?.disconnect();
    recorder?.port.close();
    await context.close();
  }
}

// Deterministic voiced harmonics, unvoiced consonants, and silence complement
// the manual speech recordings without committing microphone audio to the repo.
async function probe(options: Partial<VoiceFilterOptions>, fundamental: number, gain = 1, sampleRate = 48000) {
  const samples = new Float32Array(sampleRate * 2);
  let seed = 12345,
    previous = 0;
  for (let i = 0; i < samples.length; i++) {
    const time = i / sampleRate;
    if (time < 0.7) {
      let vowel = 0;
      for (let harmonic = 1; harmonic <= 24; harmonic++) {
        const frequency = fundamental * harmonic;
        const envelope = 0.15 / harmonic + 0.03 * Math.exp(-(((frequency - 800) / 200) ** 2));
        vowel += envelope * Math.sin(2 * Math.PI * frequency * time);
      }
      const fade = Math.min(1, time / 0.025, (0.7 - time) / 0.025);
      samples[i] = vowel * Math.max(0, fade);
    } else if (time < 1.15) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 0xffffffff - 0.5;
      const fade = Math.min(1, (time - 0.7) / 0.025, (1.15 - time) / 0.025);
      samples[i] = (noise - previous) * 0.09 * Math.max(0, fade);
      previous = noise;
    }
  }
  const { wav: _wav, ...metrics } = await render(wave(samples, sampleRate), options, gain, sampleRate, {
    vowel: [0.15, 0.6],
    consonant: [0.85, 1.05],
    silence: [1.6, 1.9],
  });
  return metrics;
}
(window as any).voiceQuality = { render, probe };
