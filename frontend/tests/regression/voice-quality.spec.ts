import { test, expect } from "./test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

test("44.1 kHz metallic settings keep consonants and finite output at the device's native rate", async ({ page }) => {
  await page.goto("/tests/regression/voice-quality.html");
  await page.waitForFunction(() => (window as any).voiceQuality);
  const result = await page.evaluate(() =>
    (window as any).voiceQuality.probe({ pitch: -6, resonance: -1.5, robot: 80 }, 110, 1, 44100),
  );
  expect(result.nonfinite).toBe(0);
  expect(result.peak).toBeLessThanOrEqual(0.890001);
  expect(result.levels.consonant).toBeGreaterThan(-45);
  expect(result.levels.silence).toBeLessThan(-80);
  expect(result.latencyMs).toBeLessThanOrEqual(65);
});
