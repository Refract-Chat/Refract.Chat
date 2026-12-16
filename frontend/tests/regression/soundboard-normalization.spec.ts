import { test, expect } from "./test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

function loudSineWave(): Buffer {
  const sampleRate = 48000;
  const sampleCount = sampleRate * 3;
  const wave = Buffer.alloc(44 + sampleCount * 2);
  wave.write("RIFF", 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(sampleRate, 24);
  wave.writeUInt32LE(sampleRate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(sampleCount * 2, 40);
  for (let sample = 0; sample < sampleCount; sample++) {
    wave.writeInt16LE(Math.round(0.9 * Math.sin((2 * Math.PI * 440 * sample) / sampleRate) * 32767), 44 + sample * 2);
  }
  return wave;
}

test("soundboard transmission, local monitor and preview share normalized samples before saved clip volume", async ({
  page,
}) => {
  const wave = loudSineWave();
  let downloads = 0;
  await page.route("**/normalization-fixture.wav", async (route) => {
    downloads++;
    await route.fulfill({ contentType: "audio/wav", body: wave });
  });
  await page.goto("/tests/regression/playback-volume.html");
  await page.waitForFunction(() => (window as any).playbackProbe);

  for (const preview of [false, true]) {
    for (const volume of [100, 50, 100]) {
      const measured = await page.evaluate(
        ({ volume, preview }) =>
          (window as any).playbackProbe.normalizedSoundboardPlayback("/normalization-fixture.wav", volume, preview),
        { volume, preview },
      );
      const expected = -20 + 20 * Math.log10(volume / 100);
      expect(Math.abs(measured.monitor - expected)).toBeLessThan(0.3);
      if (preview) expect(measured.published).toBeNull();
      else {
        expect(Math.abs(measured.published - expected)).toBeLessThan(0.3);
        expect(Math.abs(measured.published - measured.monitor)).toBeLessThan(0.1);
      }
    }
  }
  // Every repeat uses the same guid: decoding and attenuation must stay cached.
  expect(downloads).toBe(1);
});
