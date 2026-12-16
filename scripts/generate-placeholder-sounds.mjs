import { mkdir, writeFile } from "node:fs/promises";

// Original, synthesised placeholders: no samples or external audio dependencies.
// Run deliberately; this replaces these four files. Once final sounds arrive,
// replace the WAVs instead, then run mobile/scripts/sync-sounds.mjs.
const destination = new URL("../frontend/public/audio/", import.meta.url);
const sampleRate = 44100;
const C5 = 523.25;
const E5 = 659.25;
const G5 = 783.99;
const C6 = 1046.5;

// [frequency in Hz, start in seconds, duration in seconds]
const cues = {
  "stream-join": [
    [C5, 0.006, 0.18],
    [G5, 0.1, 0.24],
  ],
  "stream-leave": [
    [G5, 0.006, 0.18],
    [C5, 0.1, 0.24],
  ],
  "activity-start": [
    [C5, 0.006, 0.22],
    [E5, 0.1, 0.22],
    [G5, 0.19, 0.22],
    [C6, 0.28, 0.3],
  ],
  "activity-stop": [
    [G5, 0.006, 0.22],
    [E5, 0.11, 0.22],
    [C5, 0.22, 0.28],
  ],
};

await mkdir(destination, { recursive: true });
for (const [name, notes] of Object.entries(cues)) {
  const duration =
    Math.max(...notes.map(([, start, length]) => start + length)) + 0.04;
  const samples = new Float64Array(Math.ceil(duration * sampleRate));
  for (const [frequency, start, length] of notes) {
    const offset = Math.round(start * sampleRate);
    for (let i = 0; i < Math.floor(length * sampleRate); i++) {
      const t = i / sampleRate;
      // Gentle attack, bell decay and a smooth tail prevent clicks.
      const envelope =
        Math.min(t / 0.008, 1) *
        Math.exp((-5 * t) / length) *
        Math.sin((Math.PI * Math.min((length - t) / 0.04, 1)) / 2) ** 2;
      const phase = 2 * Math.PI * frequency * t;
      samples[offset + i] +=
        envelope *
        (Math.sin(phase) +
          0.22 * Math.sin(phase * 2.01) +
          0.04 * Math.sin(phase * 3.99));
    }
  }
  // Match peaks across cues with ample headroom, even when notes overlap.
  const peak = samples.reduce(
    (maximum, value) => Math.max(maximum, Math.abs(value)),
    0,
  );
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, index) =>
    wav.writeInt16LE(Math.round((value / peak) * 0.22 * 32767), 44 + index * 2),
  );
  await writeFile(new URL(`${name}.wav`, destination), wav);
  console.log(`${name}.wav: ${duration.toFixed(2)}s`);
}
