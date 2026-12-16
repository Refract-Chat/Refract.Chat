import { test, expect, type Page } from "./test";
import { filterCases } from "./voice-filter-cases";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });
const base = { gain: 1, denoise: false, threshold: null, pushToTalk: false, releaseDelayMs: 0 };
async function open(page: Page) {
  await page.goto("/tests/regression/voice-processing.html");
  await page.waitForFunction(() => (window as any).voiceProbe);
}
const probe = (page: Page, script: string) =>
  page.evaluate<any>(`(async () => { const p = window.voiceProbe; ${script} })()`);

test("sliders raise pitch or add natural texture on the same track; Off removes buffering", async ({ page }) => {
  await open(page);
  const id = await probe(
    page,
    `return p.chain(${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { pitch: 4 } })}, "tone", -20);`,
  );
  expect(await probe(page, `return p.filtering(${id});`)).toBe(true);
  expect(await probe(page, `return p.filterLatency(${id});`)).toBeGreaterThan(0);
  // The speech-quality pass uses a longer analysis window and peak protection.
  expect(await probe(page, `return p.filterLatency(${id});`)).toBeLessThanOrEqual(65);
  const trackId = await probe(page, `return p.trackId(${id});`);
  expect(await probe(page, `return p.frequency(${id});`)).toBeCloseTo(440 * 2 ** (4 / 12), -1);
  await probe(
    page,
    `p.configure(${id}, ${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { breathiness: 67, quaver: 70, warmth: -5 } })}); await p.sleep(300);`,
  );
  // Texture does not force pitch or spectral processing.
  expect(Math.abs((await probe(page, `return p.frequency(${id});`)) - 440)).toBeLessThan(8);
  expect(await probe(page, `return p.trackId(${id});`)).toBe(trackId);
  await probe(page, `p.configure(${id}, ${JSON.stringify(base)}); await p.sleep(200);`);
  expect(await probe(page, `return p.filtering(${id});`)).toBe(false);
  expect(await probe(page, `return p.filterLatency(${id});`)).toBe(0);
  expect(await probe(page, `return p.frequency(${id});`)).toBeCloseTo(440, -1);
  await probe(page, `await p.stop(${id});`);
});

// the extremes of every slider, which bound the settings between them
for (const { label, options } of filterCases.filter((entry) => entry.label.endsWith("limits"))) {
  test(`${label} emits finite speech-level audio and preserves PTT and mute`, async ({ page }) => {
    await open(page);
    const config = { ...base, voiceFilter: "custom", voiceFilterOptions: options, pushToTalk: true };
    const id = await probe(page, `return p.chain(${JSON.stringify(config)}, "tone", -20);`);
    expect(await probe(page, `return p.filtering(${id});`)).toBe(true);
    expect(await probe(page, `return p.measure(${id});`)).toBeLessThan(-100);
    await probe(page, `p.transmit(${id}, true); await p.sleep(200);`);
    const db = await probe(page, `return p.measure(${id});`);
    expect(db).toBeGreaterThan(-40);
    expect(db).toBeLessThan(0);
    await probe(page, `p.mute(${id}, true);`);
    expect(await probe(page, `return p.measure(${id});`)).toBeLessThan(-100);
    await probe(page, `p.mute(${id}, false); await p.sleep(200);`);
    expect(await probe(page, `return p.measure(${id});`)).toBeGreaterThan(-40);
    await probe(page, `p.transmit(${id}, false); await p.sleep(400);`);
    expect(await probe(page, `return p.measure(${id});`)).toBeLessThan(-100);
    await probe(page, `await p.restart(${id});`);
    expect(await probe(page, `return p.filtering(${id});`)).toBe(true);
    expect(await probe(page, `return p.measure(${id});`)).toBeLessThan(-100);
    await probe(page, `await p.stop(${id});`);
    expect(await probe(page, `return p.trackId(${id});`)).toBeUndefined();
  });
}

test("filter controls require a processor without changing capture and unknown filters normalize to Off", async ({
  page,
}) => {
  await open(page);
  const settings = { noiseSuppressionMode: "off", autoSensitivity: false, sensitivityDb: -100 };
  const result = await probe(
    page,
    `return {
    off: p.needs(${JSON.stringify(settings)}),
    enabled: p.needs(${JSON.stringify({ ...settings, voiceFilter: "custom" })}),
    ordinary: p.capture(${JSON.stringify(settings)}),
    filtered: p.capture(${JSON.stringify({ ...settings, voiceFilter: "custom", voiceFilterOptions: { pitch: 12, robot: 100 } })}),
    invalid: p.normalize({ voiceFilter: "mystery" }).voiceFilter,
  };`,
  );
  expect(result.off).toBe(false);
  expect(result.enabled).toBe(true);
  expect(result.filtered).toEqual(result.ordinary);
  expect(result.invalid).toBe("off");
  const section = page.getByRole("group", { name: "Voice mods", exact: true });
  await expect(section.getByRole("heading", { name: "Voice Mods", exact: true })).toBeVisible();
  await expect(section.getByRole("radio")).toHaveCount(0);
  await expect(section.getByRole("slider")).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Reset voice mods" })).toHaveCount(0);
  await expect(section.getByText("Adjust your voice with the sliders", { exact: false })).toHaveCount(0);
  await section.getByRole("switch", { name: "Enable voice mods" }).click();
  await expect(section.getByRole("slider")).toHaveCount(6);
  const pitch = section.getByRole("slider", { name: "Pitch", exact: true });
  await pitch.focus();
  for (let i = 0; i < 8; i++) await pitch.press("ArrowRight");
  await expect(pitch).toHaveAttribute("aria-valuenow", "4");
  await expect(pitch).toHaveAttribute("aria-valuetext", "+4 st");
  expect(await page.evaluate(() => (window as any).voiceSettings.voiceFilterOptions.pitch)).toBe(4);
  for (const label of ["Resonance", "Warmth", "Robotic effect", "Breathiness", "Quaver"]) {
    const slider = section.getByRole("slider", { name: label, exact: true });
    await slider.focus();
    await slider.press("End");
    await expect(slider).toHaveAttribute(
      "aria-valuenow",
      label === "Resonance" ? "4" : label === "Warmth" ? "8" : "100",
    );
  }
  expect(await page.evaluate(() => (window as any).voiceSettings.voiceFilterOptions)).toEqual({
    pitch: 4,
    resonance: 4,
    warmth: 8,
    robot: 100,
    breathiness: 100,
    quaver: 100,
  });
  await section.getByRole("switch", { name: "Enable voice mods" }).click();
  await expect(section.getByRole("slider")).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Reset voice mods" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).voiceSettings.voiceFilterOptions.pitch)).toBe(4);
  await section.getByRole("switch", { name: "Enable voice mods" }).click();
  await expect(pitch).toHaveAttribute("aria-valuenow", "4");
  await section.getByRole("button", { name: "Reset voice mods" }).click();
  await expect(pitch).toHaveAttribute("aria-valuenow", "0");
  await expect(section.getByRole("switch", { name: "Enable voice mods" })).toBeChecked();
  const options = await page.evaluate(() => (window as any).voiceSettings.voiceFilterOptions);
  expect(Object.values(options).every((value) => value === 0)).toBe(true);
});

for (const asset of ["SignalsmithStretch", "voiceFilterLimiter.worklet", "voiceCharacterTexture.worklet"]) {
  test(`${asset} load failure falls back to ordinary processed audio and keeps PTT shut`, async ({ page }) => {
    await page.addInitScript((asset) => {
      const addModule = Worklet.prototype.addModule;
      Worklet.prototype.addModule = function (url, options) {
        if (String(url).includes(asset)) return Promise.reject(new Error("fixture load failure"));
        return addModule.call(this, url, options);
      };
    }, asset);
    await open(page);
    const id = await probe(
      page,
      `return p.chain(${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { robot: 80 }, pushToTalk: true })}, "tone", -20);`,
    );
    expect(await probe(page, `return p.filtering(${id});`)).toBe(false);
    expect(await probe(page, `return p.measure(${id});`)).toBeLessThan(-100);
    await expect(page.getByRole("status").filter({ hasText: "Your ordinary voice is used" })).toBeVisible();
    await probe(page, `p.transmit(${id}, true); await p.sleep(100);`);
    expect(await probe(page, `return p.measure(${id});`)).toBeGreaterThan(-25);
    await probe(page, `await p.stop(${id});`);
  });
}

async function cancelPendingFilter(page: Page) {
  await page.addInitScript(() => {
    const state = window as any;
    const addModule = Worklet.prototype.addModule;
    const held = new Promise<void>((resolve) => (state.releaseFilterLoad = resolve));
    Worklet.prototype.addModule = async function (url, options) {
      await addModule.call(this, url, options);
      if (String(url).includes("SignalsmithStretch")) {
        state.filterLoadPending = true;
        await held;
      }
    };
  });
  await open(page);
  const id = await probe(
    page,
    `return p.beginChain(${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { pitch: 4 } })}, "tone", -20);`,
  );
  await page.waitForFunction(() => (window as any).filterLoadPending);
  await probe(page, `p.configure(${id}, ${JSON.stringify(base)});`);
  await page.evaluate(() => (window as any).releaseFilterLoad());
  await probe(page, `await p.ready(${id});`);
  return id;
}

test("turning a filter Off during module loading cannot install a stale graph", async ({ page }) => {
  const id = await cancelPendingFilter(page);
  expect(await probe(page, `return p.filtering(${id});`)).toBe(false);
  expect(await probe(page, `return p.filterLatency(${id});`)).toBe(0);
  expect(await probe(page, `return p.trackId(${id});`)).toEqual(expect.any(String));
  await probe(page, `await p.stop(${id});`);
  expect(await probe(page, `return p.trackId(${id});`)).toBeUndefined();
});

test("a filter cancelled during module loading leaves the original tone unchanged", async ({ page }) => {
  const id = await cancelPendingFilter(page);
  expect(await probe(page, `return p.frequency(${id});`)).toBeCloseTo(440, -1);
  await probe(page, `await p.stop(${id});`);
});

test("changing filter settings, to Off and back, reuses the track and keeps mute closed", async ({ page }) => {
  await open(page);
  const id = await probe(
    page,
    `return p.chain(${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { robot: 80 } })}, "tone", -15);`,
  );
  const trackId = await probe(page, `return p.trackId(${id});`);
  // one filter to another, then to Off, then back on from Off
  for (const options of [filterCases.at(-1)!.options, null, { robot: 80 }]) {
    const voiceFilter = options === null ? "off" : "custom";
    await probe(
      page,
      `p.configure(${id}, ${JSON.stringify({ ...base, voiceFilter, voiceFilterOptions: options ?? {} })});`,
    );
    // Enabling from Off builds the filter asynchronously before audio can settle.
    await expect.poll(() => probe(page, `return p.filtering(${id});`)).toBe(voiceFilter !== "off");
    await probe(page, `await p.sleep(200);`);
    expect(await probe(page, `return p.trackId(${id});`)).toBe(trackId);
    const db = await probe(page, `return p.measure(${id});`);
    expect(Number.isFinite(db)).toBe(true);
    expect(db).toBeGreaterThan(-40);
    expect(db).toBeLessThan(0);
    await probe(page, `p.mute(${id}, true);`);
    expect(await probe(page, `return p.measure(${id});`)).toBeLessThan(-100);
    await probe(page, `p.mute(${id}, false);`);
  }
  await probe(page, `await p.stop(${id});`);
});

test("rapid slider updates settle on the latest pitch without replacing the track", async ({ page }) => {
  await open(page);
  const id = await probe(page, `return p.chain(${JSON.stringify({ ...base, voiceFilter: "custom" })}, "tone", -20);`);
  const trackId = await probe(page, `return p.trackId(${id});`);
  await probe(
    page,
    `for (const pitch of [12, -12, 8, -4, 0, 6]) p.configure(${id}, { ...${JSON.stringify(base)}, voiceFilter: "custom", voiceFilterOptions: { pitch } }); await p.sleep(300);`,
  );
  expect(Math.abs((await probe(page, `return p.frequency(${id});`)) - 440 * 2 ** (6 / 12))).toBeLessThan(8);
  expect(await probe(page, `return p.trackId(${id});`)).toBe(trackId);
  await probe(page, `await p.stop(${id});`);
});

test("slider changes during initial loading apply the latest sound", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as any;
    const addModule = Worklet.prototype.addModule;
    const held = new Promise<void>((resolve) => (state.releaseFilterLoad = resolve));
    Worklet.prototype.addModule = async function (url, options) {
      await addModule.call(this, url, options);
      if (String(url).includes("SignalsmithStretch")) {
        state.filterLoadPending = true;
        await held;
      }
    };
  });
  await open(page);
  const id = await probe(
    page,
    `return p.beginChain(${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { pitch: -6 } })}, "tone", -20);`,
  );
  await page.waitForFunction(() => (window as any).filterLoadPending);
  await probe(
    page,
    `p.configure(${id}, ${JSON.stringify({ ...base, voiceFilter: "custom", voiceFilterOptions: { pitch: 4 } })});`,
  );
  await page.evaluate(() => (window as any).releaseFilterLoad());
  await probe(page, `await p.ready(${id});`);
  expect(await probe(page, `return p.frequency(${id});`)).toBeCloseTo(440 * 2 ** (4 / 12), -1);
  await probe(page, `await p.stop(${id});`);
});
