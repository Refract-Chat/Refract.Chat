import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { normalizeSoundboardBuffer } from "../../src/lib/soundboardNormalization.ts";

function buffer(channels: number[][], sampleRate = 1000) {
  const pcm = channels.map((samples) => Float32Array.from(samples));
  return {
    length: pcm[0]?.length ?? 0,
    sampleRate,
    numberOfChannels: pcm.length,
    getChannelData: (channel: number) => pcm[channel],
  };
}

const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} should be close to ${expected}`);

test("loud sustained clips are attenuated with one gain that preserves their dynamics", () => {
  const samples = Array.from({ length: 200 }, (_, i) => (i % 2 ? -0.4 : 0.8));
  const clip = buffer([samples]);
  assert.equal(normalizeSoundboardBuffer(clip), clip);
  const gain = 0.1 / Math.sqrt((0.8 ** 2 + 0.4 ** 2) / 2);
  clip.getChannelData(0).forEach((sample, i) => close(sample, samples[i] * gain));
});

test("isolated near-full-scale transients respect the peak ceiling without clipping", () => {
  const samples = Array<number>(800).fill(0.01);
  samples[400] = -0.99;
  const clip = normalizeSoundboardBuffer(buffer([samples], 8000));
  const ceiling = 10 ** (-3 / 20);
  close(clip.getChannelData(0)[400], -ceiling);
  close(clip.getChannelData(0)[0], (0.01 * ceiling) / 0.99);
});

test("silence and crossing fixed block boundaries cannot hide a loud 50 ms section", () => {
  for (const start of [100, 125]) {
    const samples = Array<number>(300).fill(0);
    samples.fill(0.8, start, start + 50);
    const clip = normalizeSoundboardBuffer(buffer([samples]));
    clip.getChannelData(0).forEach((sample, i) => close(sample, i >= start && i < start + 50 ? 0.1 : 0));
  }
});

test("the loudest stereo channel determines a shared gain and keeps channel balance", () => {
  const clip = normalizeSoundboardBuffer(buffer([Array(200).fill(0.8), Array(200).fill(0.2)]));
  clip.getChannelData(0).forEach((sample) => close(sample, 0.1));
  clip.getChannelData(1).forEach((sample) => close(sample, 0.025));
});

test("quiet audio and silence are never boosted, including empty clips", () => {
  for (const samples of [[], Array(200).fill(0), [0.01, -0.02, 0.03, 0, -0.05]]) {
    const clip = buffer([samples]);
    const before = clip.getChannelData(0).slice();
    assert.equal(normalizeSoundboardBuffer(clip), clip);
    assert.deepEqual(clip.getChannelData(0), before);
  }
});

test("clips shorter than 50 ms use their actual length", () => {
  const clip = normalizeSoundboardBuffer(buffer([[0.5, -0.5, 0.5, -0.5, 0.5]]));
  clip.getChannelData(0).forEach((sample, i) => close(sample, i % 2 ? -0.1 : 0.1));
});

test("nonfinite PCM becomes silence without poisoning the normalization measurement", () => {
  const samples = Array<number>(800).fill(0.8);
  samples.splice(0, 3, NaN, Infinity, -Infinity);
  const clip = normalizeSoundboardBuffer(buffer([samples], 8000));
  clip.getChannelData(0).forEach((sample, i) => close(sample, i < 3 ? 0 : 0.1));
  const invalid = normalizeSoundboardBuffer(buffer([[NaN, Infinity, -Infinity]]));
  assert.deepEqual(invalid.getChannelData(0), new Float32Array(3));
});

test("the shipped join cue and a normalized entrance transient retain mix headroom at full volume", async () => {
  const wave = await readFile(new URL("../../public/audio/voice-join.wav", import.meta.url));
  assert.equal(wave.toString("ascii", 0, 4), "RIFF");
  assert.equal(wave.toString("ascii", 8, 12), "WAVE");
  let pcm: Buffer | undefined;
  let formatFound = false;
  for (let offset = 12; offset + 8 <= wave.length; ) {
    const size = wave.readUInt32LE(offset + 4);
    const kind = wave.toString("ascii", offset, offset + 4);
    if (kind === "fmt ") {
      assert.equal(wave.readUInt16LE(offset + 8), 1, "fixture must be PCM");
      assert.equal(wave.readUInt16LE(offset + 22), 16, "fixture must be 16-bit");
      formatFound = true;
    }
    if (kind === "data") pcm = wave.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  assert.ok(formatFound && pcm?.length);
  let cuePeak = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    cuePeak = Math.max(cuePeak, Math.abs(pcm.readInt16LE(offset) / 32768));
  }
  assert.ok(cuePeak > 0.1, "the join cue must remain audible");
  const transient = Array<number>(4800).fill(0);
  transient[2400] = 1;
  const clip = normalizeSoundboardBuffer(buffer([transient], 48000));
  const entrancePeak = Math.max(...clip.getChannelData(0));
  // The sum of absolute peaks bounds every relative start time and phase,
  // including a cold download starting the entrance late. Reserve 10% headroom.
  assert.ok(cuePeak + entrancePeak < 0.9, `combined peak bound: ${cuePeak + entrancePeak}`);
});
