import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

async function open(page: Page) {
  await page.goto("/tests/regression/voice-preview.html");
  await page.waitForFunction(() => (window as any).previewProbe);
}

const state = (page: Page) => page.evaluate(() => (window as any).previewProbe.state());

test("Mic Check uses sidetone volume and releases playback ownership on stop", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const p = (window as any).previewProbe;
    p.settings({ voiceFilter: "custom", voiceFilterSidetone: true, voiceFilterSidetoneVolume: 25 });
    p.playback(true);
  });
  await page.evaluate(() => void (window as any).previewProbe.start());
  await expect.poll(async () => (await state(page)).playbackOwner).toBe(true);
  expect((await state(page)).players).toEqual([{ volume: 0.25, connected: true }]);
  await page.evaluate(() => (window as any).previewProbe.settings({ voiceFilterSidetoneVolume: 60 }));
  await expect.poll(async () => (await state(page)).players[0].volume).toBe(0.6);
  expect((await state(page)).captures).toHaveLength(1);
  await page.evaluate(() => (window as any).previewProbe.playback(false));
  await expect.poll(async () => (await state(page)).playbackOwner).toBe(false);
  expect((await state(page)).players[0].connected).toBe(false);
  await page.evaluate(() => (window as any).previewProbe.playback(true));
  await expect.poll(async () => (await state(page)).playbackOwner).toBe(true);
  await page.evaluate(() => (window as any).previewProbe.stop());
  await expect.poll(async () => (await state(page)).playbackOwner).toBe(false);
  expect((await state(page)).players.every((player: { connected: boolean }) => !player.connected)).toBe(true);
});

test("failed Mic Check playback releases its claim so call sidetone can resume", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.reject(new Error("fixture playback failure"));
  });
  await open(page);
  await page.evaluate(() => (window as any).previewProbe.playback(true));
  await page.evaluate(() => void (window as any).previewProbe.start());
  await expect.poll(async () => (await state(page)).error).toContain("Unable to play microphone audio");
  expect((await state(page)).playbackOwner).toBe(false);
  expect((await state(page)).players[0].connected).toBe(false);
});

test("preview applies slider changes without recapturing the microphone", async ({ page }) => {
  await open(page);
  await page.evaluate(() => void (window as any).previewProbe.start());
  await expect.poll(async () => (await state(page)).testing).toBe(true);
  const originalTrack = (await state(page)).processedTrackId;
  expect(originalTrack).toEqual(expect.any(String));
  await page.evaluate(() =>
    (window as any).previewProbe.settings({
      voiceFilter: "custom",
      voiceFilterOptions: { breathiness: 50, quaver: 50 },
    }),
  );
  await expect.poll(async () => (await state(page)).filtering).toBe(true);
  await expect
    .poll(async () => (await state(page)).configuration)
    .toMatchObject({
      voiceFilter: "custom",
      voiceFilterOptions: { breathiness: 50, quaver: 50 },
    });
  await page.evaluate(() => (window as any).previewProbe.settings({ voiceFilterOptions: { pitch: 4, resonance: 1 } }));
  await expect
    .poll(async () => (await state(page)).configuration)
    .toMatchObject({
      voiceFilter: "custom",
      voiceFilterOptions: { pitch: 4, resonance: 1, breathiness: 0, quaver: 0 },
    });
  expect((await state(page)).processedTrackId).toBe(originalTrack);
  await page.evaluate(() => (window as any).previewProbe.settings({ voiceFilter: "off" }));
  await expect.poll(async () => (await state(page)).filtering).toBe(false);
  expect((await state(page)).processedTrackId).toBe(originalTrack);
  expect((await state(page)).captures).toHaveLength(1);
  await page.evaluate(() => (window as any).previewProbe.stop());
  expect((await state(page)).captures[0].state).toBe("ended");
});

test("a suppression change during capture replaces stale browser constraints", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const probe = (window as any).previewProbe;
    probe.holdCapture(true);
    void probe.start();
  });
  await expect.poll(async () => (await state(page)).captures.length).toBe(1);
  await page.evaluate(() => (window as any).previewProbe.settings({ noiseSuppressionMode: "off" }));
  await page.evaluate(() => {
    const probe = (window as any).previewProbe;
    probe.holdCapture(false);
    probe.releaseCapture(0);
  });
  await expect.poll(async () => (await state(page)).captures.length).toBe(2);
  await expect.poll(async () => (await state(page)).testing).toBe(true);
  const result = await state(page);
  expect(result.captures[0].constraints.audio.noiseSuppression).toBe(true);
  expect(result.captures[0].state).toBe("ended");
  expect(result.captures[1].constraints.audio.noiseSuppression).toBe(false);
  expect(result.maxPendingCaptures).toBe(1);
});

test("turning Enhanced off while worklets load does not leave the preview denoising", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).previewProbe.settings({ noiseSuppressionMode: "enhanced" }));
  await page.evaluate(() => {
    const probe = (window as any).previewProbe;
    probe.holdWorklet();
    void probe.start();
  });
  await expect.poll(async () => (await state(page)).workletPending).toBe(true);
  await page.evaluate(() => (window as any).previewProbe.settings({ noiseSuppressionMode: "off" }));
  await page.evaluate(() => (window as any).previewProbe.releaseWorklet());
  await expect.poll(async () => (await state(page)).testing).toBe(true);
  await expect.poll(async () => (await state(page)).denoising).toBe(false);
  expect((await state(page)).captures).toHaveLength(1);
});

test("an Enhanced load failure recaptures the preview with Standard suppression", async ({ page }) => {
  await page.addInitScript(() => {
    const addModule = Worklet.prototype.addModule;
    Worklet.prototype.addModule = function (url, options) {
      if (String(url).includes("voiceDenoiser.worklet"))
        return Promise.reject(new Error("fixture module load failure"));
      return addModule.call(this, url, options);
    };
  });
  await open(page);
  await page.evaluate(() => (window as any).previewProbe.settings({ noiseSuppressionMode: "enhanced" }));
  await page.evaluate(() => void (window as any).previewProbe.start());
  await expect.poll(async () => (await state(page)).captures.length).toBe(2);
  await expect.poll(async () => (await state(page)).testing).toBe(true);
  const result = await state(page);
  expect(result.captures[0].constraints.audio.noiseSuppression).toBe(false);
  expect(result.captures[0].state).toBe("ended");
  expect(result.captures[1].constraints.audio.noiseSuppression).toBe(true);
  expect(result.denoising).toBe(false);
  expect(result.error).toBe(null);
});

clockTest("an Enhanced processor that never becomes ready times out to Standard", async ({ page }) => {
  await page.addInitScript(() => {
    const Original = AudioWorkletNode;
    (window as any).AudioWorkletNode = class extends Original {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        // This real worklet renders but never sends a denoiser ready message.
        super(context, name === "refract-voice-denoiser" ? "refract-voice-gate" : name, options);
        if (name === "refract-voice-denoiser") (window as any).denoiserWaiting = true;
      }
    };
  });
  await open(page);
  await page.evaluate(() => (window as any).previewProbe.settings({ noiseSuppressionMode: "enhanced" }));
  await page.evaluate(() => void (window as any).previewProbe.start());
  await page.waitForFunction(() => (window as any).denoiserWaiting);
  await page.clock.runFor(8100);
  await expect.poll(async () => (await state(page)).captures.length).toBe(2);
  await expect.poll(async () => (await state(page)).testing).toBe(true);
  const result = await state(page);
  expect(result.captures[1].constraints.audio.noiseSuppression).toBe(true);
  expect(result.denoising).toBe(false);
});

test("repeated starts wait for cancelled microphone capture to finish", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const probe = (window as any).previewProbe;
    probe.holdCapture(true);
    void probe.start();
  });
  await expect.poll(async () => (await state(page)).captures.length).toBe(1);
  await page.evaluate(() => {
    const probe = (window as any).previewProbe;
    void probe.start();
    void probe.start();
  });
  expect((await state(page)).captures).toHaveLength(1);
  await page.evaluate(() => {
    const probe = (window as any).previewProbe;
    probe.holdCapture(false);
    probe.releaseCapture(0);
  });
  await expect.poll(async () => (await state(page)).testing).toBe(true);
  const result = await state(page);
  expect(result.captures).toHaveLength(2);
  expect(result.captures[0].state).toBe("ended");
  expect(result.maxPendingCaptures).toBe(1);
});
