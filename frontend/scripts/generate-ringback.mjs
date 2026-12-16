import { writeFile } from "node:fs/promises";

// A quiet pair of warm synth pings, followed by breathing room. The loop ends
// in silence so repeating it adds no click, and each ping has a soft envelope.
const rate = 22050;
const seconds = 4;
const samples = rate * seconds;
const wav = Buffer.alloc(44 + samples * 2);
wav.write("RIFF");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24);
wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i++) {
  const t = i / rate;
  let value = 0;
  for (const [start, frequency] of [
    [0.05, 440],
    [0.56, 554.365],
  ]) {
    const phase = t - start;
    if (phase < 0 || phase >= 0.58) continue;
    const envelope = Math.min(1, phase / 0.025) * (1 - phase / 0.58) ** 2;
    value += envelope * (Math.sin(2 * Math.PI * frequency * phase) + 0.18 * Math.sin(4 * Math.PI * frequency * phase));
  }
  wav.writeInt16LE(Math.round(value * 0.2 * 32767), 44 + i * 2);
}
await writeFile(new URL("../public/audio/ringback.wav", import.meta.url), wav);
