import { test, expect, type Page } from "./test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });
const probe = (page: Page, script: string) =>
  page.evaluate<any>(`(async () => { const p = window.voiceBridgeProbe; ${script} })()`);
async function start(page: Page) {
  await page.goto("/tests/regression/voice-bridge.html");
  await page.waitForFunction(() => (window as any).voiceBridgeProbe);
  await probe(page, 'await p.start(); p.filter("custom", { pitch: 4 });');
  await expect.poll(() => probe(page, "return p.state().filtering;")).toBe(true);
}

test("sidetone plays the filtered signal with independent volume without recapture", async ({ page }) => {
  await start(page);
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.settings({ voiceFilterSidetone: true, voiceFilterSidetoneVolume: 25 });");
  const published = await probe(page, "return p.published();");
  const quiet = await probe(page, "return p.monitor();");
  expect(quiet - published).toBeCloseTo(20 * Math.log10(0.25), 0);
  expect(await probe(page, "return p.monitorFrequency();")).toBeCloseTo(440 * 2 ** (4 / 12), -1);
  await probe(page, "p.settings({ voiceFilterSidetoneVolume: 50 });");
  expect((await probe(page, "return p.monitor();")) - quiet).toBeCloseTo(20 * Math.log10(2), 0);
  expect(await probe(page, "return p.published();")).toBeCloseTo(published, 0);
  await probe(page, "p.settings({ voiceFilterSidetoneVolume: 0 });");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.settings({ voiceFilterSidetoneVolume: 100 });");
  expect(await probe(page, "return p.monitor();")).toBeCloseTo(published, 0);
  await probe(page, "p.settings({ voiceFilterSidetone: false });");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  const state = await probe(page, "return p.state();");
  expect(state.completedAttachments).toBe(1);
  expect(state.completedRestarts).toBe(0);
  expect(state.captures).toHaveLength(0);
});

test("sidetone follows mute, PTT, sensitivity, deafen and preview ownership", async ({ page }) => {
  await start(page);
  await probe(
    page,
    "p.settings({ voiceFilterSidetone: true, voiceFilterSidetoneVolume: 50, inputMode: 'pushToTalk' });",
  );
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.transmit(true);");
  expect(await probe(page, "return p.monitor();")).toBeGreaterThan(-50);
  await probe(page, "await p.mute(true);");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "await p.mute(false);");
  expect(await probe(page, "return p.monitor();")).toBeGreaterThan(-50);
  await probe(page, "p.transmit(false);");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.settings({ inputMode: 'voiceActivity', sensitivityDb: -10 });");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.settings({ sensitivityDb: -100 }); p.deafen(true);");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.deafen(false); p.preview(true);");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  expect(await probe(page, "return p.published();")).toBeGreaterThan(-50);
  await probe(page, "p.preview(false);");
  expect(await probe(page, "return p.monitor();")).toBeGreaterThan(-50);
});

test("sidetone survives a device restart and stops on Off or bridge cleanup", async ({ page }) => {
  await start(page);
  await probe(page, "p.settings({ voiceFilterSidetone: true, voiceFilterSidetoneVolume: 50 });");
  expect(await probe(page, "return p.monitor();")).toBeGreaterThan(-50);
  await probe(page, "await p.restart();");
  expect(await probe(page, "return p.monitor();")).toBeGreaterThan(-50);
  const connections = await probe(page, "return p.state().monitorConnections;");
  await probe(page, "p.settings({ voiceFilter: 'off' });");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  await probe(page, "p.settings({ voiceFilter: 'custom' });");
  await expect.poll(() => probe(page, "return p.state().filtering;")).toBe(true);
  expect(await probe(page, "return p.monitor();")).toBeGreaterThan(-50);
  expect(await probe(page, "return p.state().monitorConnections;")).toBe(connections + 1);
  await probe(page, "p.unmount();");
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
});

test("sidetone stays silent if the filter fails", async ({ page }) => {
  await page.addInitScript(() => {
    const addModule = Worklet.prototype.addModule;
    Worklet.prototype.addModule = function (url, options) {
      return String(url).includes("SignalsmithStretch")
        ? Promise.reject(new Error("fixture load failure"))
        : addModule.call(this, url, options);
    };
  });
  await page.goto("/tests/regression/voice-bridge.html");
  await page.waitForFunction(() => (window as any).voiceBridgeProbe);
  await probe(page, 'await p.start(); p.settings({ voiceFilter: "custom", voiceFilterSidetone: true });');
  await expect.poll(() => probe(page, "return p.state().completedAttachments;")).toBe(1);
  expect(await probe(page, "return p.state().filtering;")).toBe(false);
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
  expect(await probe(page, "return p.published();")).toBeGreaterThan(-50);
});

async function leaveDuringAttachment(page: Page) {
  await page.goto("/tests/regression/voice-bridge.html");
  await page.waitForFunction(() => (window as any).voiceBridgeProbe);
  await probe(
    page,
    'await p.start(); p.holdAttachment(); p.settings({ voiceFilter: "custom", voiceFilterSidetone: true, voiceFilterSidetoneVolume: 100 });',
  );
  await expect.poll(() => probe(page, "return p.state().pendingAttachments;")).toBe(1);
  await probe(page, "p.unmount(); p.releaseAttachment();");
  await expect.poll(() => probe(page, "return p.state().completedAttachments;")).toBe(1);
}

test("leaving while processor attachment is pending cannot start stale sidetone", async ({ page }) => {
  await leaveDuringAttachment(page);
  expect(await probe(page, "return p.state().filtering;")).toBe(true);
  expect(await probe(page, "return p.state().monitorConnections;")).toBe(0);
});

test("a sidetone attachment completed after leaving stays silent", async ({ page }) => {
  await leaveDuringAttachment(page);
  expect(await probe(page, "return p.monitor();")).toBeLessThan(-100);
});

test("sidetone controls retain preferences and normalize malformed saved values", async ({ page }) => {
  await page.goto("/tests/regression/voice-processing.html");
  const section = page.getByRole("group", { name: "Sidetone", exact: true });
  const mods = page.getByRole("group", { name: "Voice mods", exact: true });
  const toggle = section.getByRole("switch", { name: "Enable sidetone" });
  const volume = section.getByRole("slider", { name: "Sidetone volume" });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeDisabled();
  await expect(volume).toHaveCount(0);
  await expect(section.getByText("Enable Voice Mods to use sidetone.")).toBeVisible();
  await mods.getByRole("switch", { name: "Enable voice mods" }).click();
  await expect(toggle).toBeEnabled();
  await expect(volume).toHaveCount(0);
  await toggle.click();
  await expect(volume).toHaveAttribute("aria-valuenow", "25");
  await volume.focus();
  await volume.press("End");
  await expect(volume).toHaveAttribute("aria-valuenow", "100");
  await mods.getByRole("switch", { name: "Enable voice mods" }).click();
  await expect(volume).toHaveCount(0);
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeDisabled();
  await mods.getByRole("switch", { name: "Enable voice mods" }).click();
  await expect(toggle).toBeChecked();
  await expect(volume).toHaveAttribute("aria-valuenow", "100");
  const values = await page.evaluate(() => {
    const normalize = (window as any).voiceProbe.normalize;
    return [
      normalize({}),
      normalize({ voiceFilterSidetone: "true", voiceFilterSidetoneVolume: NaN }),
      normalize({ voiceFilterSidetoneVolume: 1000 }),
      normalize({ voiceFilterSidetoneVolume: -10 }),
    ];
  });
  expect(values.map((value) => value.voiceFilterSidetoneVolume)).toEqual([25, 25, 100, 0]);
  expect(values[0].voiceFilterSidetone).toBe(false);
  expect(values[1].voiceFilterSidetone).toBe(false);
});
