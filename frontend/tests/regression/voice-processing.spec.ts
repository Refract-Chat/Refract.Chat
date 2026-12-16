import { test, expect, type Page } from "./test";

// the chains run in a real AudioContext, which headless Chrome otherwise holds
// suspended until a gesture
test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

const base = { gain: 1, denoise: false, threshold: null, pushToTalk: false, releaseDelayMs: 0 };

async function open(page: Page) {
  await page.goto("/tests/regression/voice-processing.html");
  await page.waitForFunction(() => (window as any).voiceProbe);
}

const probe = (page: Page, script: string) =>
  page.evaluate<any>(`(async () => { const p = window.voiceProbe; ${script} })()`);

test("the voice context runs at the rate RNNoise needs, so enhanced suppression is available", async ({ page }) => {
  await open(page);
  expect(await probe(page, "return p.sampleRate();")).toBe(48000);
  expect(await probe(page, "return p.availability();")).toEqual({ available: true });
});

test("the sensitivity gate passes speech-level sound above the threshold and silences it below", async ({ page }) => {
  await open(page);
  const [below, above, meter] = (await probe(
    page,
    `const id = await p.chain(${JSON.stringify({ ...base, threshold: -40 })}, "tone", -30);
     await p.sleep(100);
     const a = await p.measure(id);
     p.configure(id, ${JSON.stringify({ ...base, threshold: -20 })});
     await p.sleep(500);
     const b = await p.measure(id);
     const levels = p.levels(id);
     await p.stop(id);
     return [a, b, levels];`,
  )) as [number, number, { db: number; open: boolean }[]];
  expect(below).toBeGreaterThan(-32);
  expect(above).toBeLessThan(-80);
  // the meter still reports the level the gate is holding back
  expect(meter.at(-1)!.open).toBe(false);
  expect(meter.at(-1)!.db).toBeGreaterThan(-35);
});

test("push to talk sends audio only while held and reports its gate changes", async ({ page }) => {
  await open(page);
  // Release-duration boundaries run against rendered blocks in voiceGate.test.ts.
  // A page thread delayed while attaching a meter must not miss a short audio tail.
  const [idle, held, after, gate] = (await probe(
    page,
    `const id = await p.chain(${JSON.stringify({ ...base, pushToTalk: true })}, "tone", -20);
     const idle = await p.measure(id, 200);
     p.transmit(id, true);
     await p.sleep(50);
     const held = await p.measure(id, 200);
     p.transmit(id, false);
     await p.sleep(300);
     const after = await p.measure(id, 200);
     const gate = p.gate(id);
     await p.stop(id);
     return [idle, held, after, gate];`,
  )) as [number, number, number, boolean[]];
  expect(idle).toBeLessThan(-80);
  expect(held).toBeGreaterThan(-22);
  expect(after).toBeLessThan(-80);
  // the gate reports each change, which is what lights the speaking ring:
  // shut, open while held, then shut
  expect(gate).toEqual([false, true, false]);
});

test("push to mute silences a voice-activity microphone only while held and reports its gate changes", async ({
  page,
}) => {
  await open(page);
  // Rendered-block boundaries, and the buffered tail after release, are in voiceGate.test.ts.
  const [live, held, after, unbound, gate] = (await probe(
    page,
    `const id = await p.chain(${JSON.stringify({ ...base, pushToMute: true })}, "tone", -20);
     const live = await p.measure(id, 200);
     p.silence(id, true);
     await p.sleep(100);
     const held = await p.measure(id, 200);
     p.silence(id, false);
     await p.sleep(100);
     const after = await p.measure(id, 200);
     const gate = p.gate(id);
     // with no key bound any more, the same press is not a mute
     p.configure(id, ${JSON.stringify(base)});
     p.silence(id, true);
     await p.sleep(100);
     const unbound = await p.measure(id, 200);
     await p.stop(id);
     return [live, held, after, unbound, gate];`,
  )) as [number, number, number, number, boolean[]];
  expect(live).toBeGreaterThan(-22);
  expect(held).toBeLessThan(-80);
  expect(after).toBeGreaterThan(-22);
  expect(unbound).toBeGreaterThan(-22);
  // the speaking ring follows: lit, dark while the key is down, lit again
  expect(gate).toEqual([false, true, false, true]);
});

test("automatic sensitivity learns the background and only transmits what rises above it", async ({ page }) => {
  await open(page);
  const [background, talking, gate, threshold] = (await probe(
    page,
    `const id = await p.chain(${JSON.stringify({ ...base, threshold: "auto" })}, "noise", -60);
     // long enough for the background estimate to settle
     await p.sleep(3500);
     const background = await p.measure(id, 300);
     const threshold = p.levels(id).at(-1).threshold;
     p.setLevel(id, -30);
     await p.sleep(50);
     const talking = await p.measure(id, 300);
     const gate = p.gate(id);
     await p.stop(id);
     return [background, talking, gate, threshold];`,
  )) as [number, number, boolean[], number];
  expect(background).toBeLessThan(-80);
  expect(talking).toBeGreaterThan(-32);
  expect(gate.at(-1)).toBe(true);
  // 12 dB over a -60 dBFS background
  expect(threshold).toBeGreaterThan(-50);
  expect(threshold).toBeLessThan(-45);
});

// RNNoise takes a moment to learn the noise, and passes broadband noise as loud
// as speech (-50 dBFS and up) through, so this is hiss at the level a mic's
// preamp actually produces
test("enhanced noise suppression takes out mic hiss", async ({ page }) => {
  await open(page);
  const [raw, denoised, running] = (await probe(
    page,
    `const plain = await p.chain(${JSON.stringify(base)}, "noise", -60);
     const raw = await p.measure(plain);
     await p.stop(plain);
     const id = await p.chain(${JSON.stringify({ ...base, denoise: true })}, "noise", -60);
     const denoised = await p.measureBelow(id, raw - 15);
     const running = p.denoising(id);
     await p.stop(id);
     return [raw, denoised, running];`,
  )) as [number, number, boolean];
  expect(running).toBe(true);
  expect(raw).toBeGreaterThan(-62);
  expect(raw - denoised).toBeGreaterThan(15);
});

test("Enhanced rejects loud noise during automatic sensitivity and keeps manual mode available", async ({ page }) => {
  await open(page);
  const result = await probe(
    page,
    `
    const config = ${JSON.stringify({ ...base, denoise: true, threshold: "auto" })};
    const id = await p.chain(config, "noise", -25);
    let phase = "automatic sensitivity";
    try {
    const auto = await p.measureBelow(id, -80);
    const running = p.denoising(id);
    const latency = p.denoiseLatency(id);
    const originalTrack = p.trackId(id);
    phase = "manual sensitivity with Enhanced enabled";
    p.configure(id, { ...config, threshold: null });
    await p.measure(id);
    const manual = { open: p.gate(id).at(-1), denoising: p.denoising(id), levels: p.levels(id) };
    // RNNoise can legitimately remove this noise even with the gate open.
    // Bypass only the denoiser to prove the same microphone still sends audio.
    phase = "manual sensitivity with Enhanced disabled";
    p.configure(id, { ...config, threshold: null, denoise: false });
    await p.sleep(100);
    const raw = await p.measure(id);
    const finalTrack = p.trackId(id);
    return { auto, running, latency, manual, raw, originalTrack, finalTrack };
    } catch (error) {
      throw new Error(phase + ": " + String(error) + "; " + JSON.stringify({ denoising: p.denoising(id), gate: p.gate(id), levels: p.levels(id) }));
    } finally {
      await p.stop(id);
    }
  `,
  );
  expect(result.running).toBe(true);
  expect(result.latency).toBe(30);
  expect(result.auto).toBeLessThan(-80);
  expect(result.manual).toMatchObject({ open: true, denoising: true });
  expect(result.manual.levels.length).toBeGreaterThan(0);
  expect(result.manual.levels.at(-1)).toMatchObject({ open: true, threshold: null });
  expect(result.raw).toBeGreaterThan(-27);
  expect(result.raw).toBeLessThan(-23);
  expect(result.finalTrack).toBe(result.originalTrack);
});

test("a runtime denoiser failure restores audio while preserving mute and PTT", async ({ page }) => {
  await open(page);
  const result = await probe(
    page,
    `
    const id = await p.chain(${JSON.stringify({ ...base, denoise: true, pushToTalk: true })}, "tone", -20);
    p.failDenoiser(id);
    const idle = await p.measure(id);
    p.transmit(id, true);
    const held = await p.measure(id);
    p.mute(id, true);
    const muted = await p.measure(id);
    const result = { idle, held, muted, running: p.denoising(id), availability: p.availability() };
    await p.stop(id);
    return result;
  `,
  );
  expect(result.running).toBe(false);
  expect(result.availability).toEqual({ available: false, reason: "failed" });
  expect(result.idle).toBeLessThan(-80);
  expect(result.held).toBeGreaterThan(-25);
  expect(result.muted).toBeLessThan(-80);
});

// RNNoise ramps this -60 dBFS hiss down to about -98 dBFS, and measureBelow returns
// as soon as it crosses the threshold. Waiting for -80 rather than -75 keeps the
// 15 dB comparison with Off clear of the raw level's ±0.1 dB jitter.
const suppressedDb = -80;

test("a running microphone removes RNNoise for Off and Standard, and restores it for Enhanced", async ({ page }) => {
  await open(page);
  const result = (await probe(
    page,
    `const config = (mode) => p.config({ noiseSuppressionMode: mode, autoSensitivity: false, sensitivityDb: -100 });
     const id = await p.chain(config("enhanced"), "noise", -60);
     const originalTrack = p.trackId(id);
     const enhanced = await p.measureBelow(id, ${suppressedDb});
     const samples = [];
     for (const mode of ["off", "standard", "enhanced", "off"]) {
       p.configure(id, config(mode));
       if (mode !== "enhanced") await p.sleep(250);
       const db = mode === "enhanced" ? await p.measureBelow(id, ${suppressedDb}) : await p.measure(id);
       samples.push({ mode, db, denoising: p.denoising(id), track: p.trackId(id) });
     }
     await p.stop(id);
     return { originalTrack, enhanced, samples };`,
  )) as {
    originalTrack: string;
    enhanced: number;
    samples: { mode: string; db: number; denoising: boolean; track: string }[];
  };
  for (const sample of result.samples) {
    // configure must update the graph LiveKit is already publishing.
    expect(sample.track).toBe(result.originalTrack);
    expect(sample.denoising).toBe(sample.mode === "enhanced");
    if (sample.mode === "enhanced") {
      expect(sample.db).toBeLessThan(suppressedDb);
    } else {
      // This source bypasses browser capture: only RNNoise can attenuate it.
      expect(sample.db).toBeGreaterThan(-62);
      expect(sample.db).toBeLessThan(-58);
      expect(sample.db - result.enhanced).toBeGreaterThan(15);
    }
  }
});

async function holdDenoiserLoad(page: Page) {
  let requested!: () => void;
  const loading = new Promise<void>((resolve) => (requested = resolve));
  await page.exposeFunction("denoiserLoadRequested", () => requested());
  // AudioWorklet fetches are not consistently associated with Page routes.
  // Hold the production addModule promise at its actual boundary instead.
  await page.addInitScript(() => {
    const state = window as any;
    const held = new Promise<void>((resolve) => (state.releaseDenoiserLoad = resolve));
    const addModule = Worklet.prototype.addModule;
    Worklet.prototype.addModule = async function (url, options) {
      if (String(url).includes("voiceDenoiser.worklet")) {
        await state.denoiserLoadRequested();
        await held;
      }
      return addModule.call(this, url, options);
    };
  });
  const release = () => page.evaluate(() => (window as any).releaseDenoiserLoad());
  return { loading, release };
}

test("switching Enhanced off while its model loads leaves unfiltered audio", async ({ page }) => {
  const model = await holdDenoiserLoad(page);
  await open(page);
  const id = (await probe(
    page,
    `return p.beginChain(${JSON.stringify({ ...base, denoise: true })}, "noise", -60);`,
  )) as number;
  await model.loading;
  await probe(page, `p.configure(${id}, ${JSON.stringify(base)});`);
  await model.release();
  await probe(page, `await p.ready(${id});`);
  const result = (await probe(
    page,
    `await p.sleep(500);
     const result = { denoising: p.denoising(${id}), db: await p.measure(${id}) };
     await p.stop(${id});
     return result;`,
  )) as { denoising: boolean; db: number };
  expect(result.denoising).toBe(false);
  expect(result.db).toBeGreaterThan(-62);
  expect(result.db).toBeLessThan(-58);
});

test("restarting capture while Enhanced loads attaches suppression to the replacement graph", async ({ page }) => {
  const model = await holdDenoiserLoad(page);
  await open(page);
  const id = (await probe(
    page,
    `return p.beginChain(${JSON.stringify({ ...base, denoise: true })}, "noise", -60);`,
  )) as number;
  await model.loading;
  await probe(page, `p.beginRestart(${id});`);
  await model.release();
  await probe(page, `await p.ready(${id});`);
  const result = (await probe(
    page,
    `const db = await p.measureBelow(${id}, -75);
     const result = { denoising: p.denoising(${id}), db };
     await p.stop(${id});
     return result;`,
  )) as { denoising: boolean; db: number };
  expect(result.denoising).toBe(true);
  expect(result.db).toBeLessThan(-75);
});

test("stopping while the audio worklet loads cannot resurrect a microphone graph", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as any;
    const addModule = Worklet.prototype.addModule;
    const held = new Promise<void>((resolve) => (state.releaseGateLoad = resolve));
    Worklet.prototype.addModule = async function (url, options) {
      await addModule.call(this, url, options);
      // the built fixture serves it hashed, as /assets/voiceGate.worklet-<hash>.js
      if (/\/voiceGate\.worklet[-.]/.test(String(url))) {
        state.gateLoadPending = true;
        await held;
      }
    };
  });
  await open(page);
  const id = (await probe(page, `return p.beginChain(${JSON.stringify(base)}, "tone", -20);`)) as number;
  await page.waitForFunction(() => (window as any).gateLoadPending);
  await probe(page, `await p.stop(${id});`);
  await page.evaluate(() => (window as any).releaseGateLoad());
  await probe(page, `await p.ready(${id});`);
  expect(await probe(page, `return p.trackId(${id});`)).toBeUndefined();
  expect(await probe(page, `return p.denoising(${id});`)).toBe(false);
});

test("settings become capture constraints and a processing chain only when something needs one", async ({ page }) => {
  await open(page);
  const muteKey = JSON.stringify({ kind: "key", code: "KeyM", label: "M" });
  const result = (await probe(
    page,
    `return {
       enhanced: p.capture({ noiseSuppressionMode: "enhanced" }).noiseSuppression,
       standard: p.capture({ noiseSuppressionMode: "standard" }).noiseSuppression,
       off: p.capture({ noiseSuppressionMode: "off" }).noiseSuppression,
       auto: p.config({ noiseSuppressionMode: "standard" }).threshold,
       openMic: p.needs({ noiseSuppressionMode: "standard", autoSensitivity: false, sensitivityDb: -100 }),
       loud: p.needs({ noiseSuppressionMode: "standard", autoSensitivity: false, sensitivityDb: -100, inputVolume: 150 }),
       quiet: p.needs({ noiseSuppressionMode: "standard", autoSensitivity: false, sensitivityDb: -100, inputVolume: 50 }),
       cappedGain: p.config({ inputVolume: 400 }).gain,
       ptt: p.config({ noiseSuppressionMode: "off", inputMode: "pushToTalk", autoSensitivity: false }),
       manual: p.config({ noiseSuppressionMode: "off", autoSensitivity: false, sensitivityDb: -42 }),
       junk: p.normalize({ noiseSuppressionMode: "loud", inputMode: 3, sensitivityDb: 40, pushToTalkKey: { kind: "key" }, pushToMuteKey: { kind: "mouse", label: "Mouse 4" } }),
       muteKey: p.normalize({ pushToMuteKey: ${muteKey} }).pushToMuteKey,
       openMicWithMuteKey: p.needs({ noiseSuppressionMode: "standard", autoSensitivity: false, sensitivityDb: -100, pushToMuteKey: ${muteKey} }),
       muted: p.config({ noiseSuppressionMode: "off", pushToMuteKey: ${muteKey} }),
       pttWithMuteKey: p.config({ noiseSuppressionMode: "off", inputMode: "pushToTalk", pushToMuteKey: ${muteKey} }),
     };`,
  )) as any;
  // RNNoise replaces the browser's suppression rather than stacking on it
  expect(result.enhanced).toBe(false);
  expect(result.standard).toBe(true);
  expect(result.off).toBe(false);
  // automatic sensitivity is a gate too, so the ring can show when you transmit
  expect(result.auto).toBe("auto");
  // only the slider all the way down is an open mic, published as captured
  expect(result.openMic).toBe(false);
  expect(result.loud).toBe(false);
  expect(result.quiet).toBe(true);
  expect(result.cappedGain).toBe(1);
  // push to talk ignores the sensitivity threshold
  expect(result.ptt).toMatchObject({ pushToTalk: true, pushToMute: false, threshold: null, denoise: false });
  expect(result.manual).toMatchObject({ pushToTalk: false, pushToMute: false, threshold: -42 });
  expect(result.junk).toMatchObject({
    noiseSuppressionMode: "enhanced",
    inputMode: "voiceActivity",
    sensitivityDb: 0,
    pushToTalkKey: null,
    pushToMuteKey: null,
  });
  // a push to mute key is kept, and is a gate of its own: even an open mic then needs the chain
  expect(result.muteKey).toEqual({ kind: "key", code: "KeyM", label: "M" });
  expect(result.openMicWithMuteKey).toBe(true);
  expect(result.muted).toMatchObject({ pushToTalk: false, pushToMute: true });
  // but it is voice activity's: push to talk's own key already decides
  expect(result.pttWithMuteKey).toMatchObject({ pushToTalk: true, pushToMute: false });
});

test("PTT sound settings default for older preferences and normalize invalid values", async ({ page }) => {
  await open(page);
  const values = await probe(
    page,
    `return [
      p.normalize({}),
      p.normalize({ pushToTalkSoundEnabled: false, pushToTalkSoundVolume: 0 }),
      p.normalize({ pushToTalkSoundEnabled: "false", pushToTalkSoundVolume: NaN }),
      p.normalize({ pushToTalkSoundVolume: -5 }),
      p.normalize({ pushToTalkSoundVolume: 150 }),
    ];`,
  );
  expect(values[0]).toMatchObject({ pushToTalkSoundEnabled: true, pushToTalkSoundVolume: 100 });
  expect(values[1]).toMatchObject({ pushToTalkSoundEnabled: false, pushToTalkSoundVolume: 0 });
  expect(values[2]).toMatchObject({ pushToTalkSoundEnabled: true, pushToTalkSoundVolume: 100 });
  expect(values[3].pushToTalkSoundVolume).toBe(0);
  expect(values[4].pushToTalkSoundVolume).toBe(100);
});

test("PTT blip controls adjust previews and retain choices when switching input modes", async ({ page }) => {
  await page.goto("/tests/regression/voice-processing.html?pttSounds");
  await page.getByLabel("Push to Talk", { exact: true }).check();
  await page.keyboard.press("KeyV");
  const controls = page.getByRole("group", { name: "Push to talk sound", exact: true });
  const toggle = controls.getByRole("switch", { name: "PTT blip", exact: true });
  const volume = controls.getByRole("slider", { name: "PTT blip volume" });
  const preview = controls.getByRole("button", { name: "Preview blip" });
  await expect(toggle).toBeChecked();
  await expect(volume).toHaveAttribute("aria-valuenow", "100");
  await volume.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(volume).toHaveAttribute("aria-valuenow", "99");
  await preview.click();
  expect(await probe(page, "return p.previewSounds();")).toEqual([
    { sound: "pushToTalkPress", options: { interrupt: true, volume: 0.99 } },
  ]);
  await expect(page.getByTestId("ptt-held")).toHaveText("released");

  await toggle.click();
  await expect(preview).toBeDisabled();
  // The disabled slider keeps its level, and the sound switch doesn't disable PTT.
  await volume.evaluate((slider) => (slider as HTMLElement).focus());
  await page.keyboard.press("ArrowRight");
  await expect(volume).toHaveAttribute("aria-valuenow", "99");
  await page.keyboard.down("KeyV");
  await expect(page.getByTestId("ptt-held")).toHaveText("held");
  await page.keyboard.up("KeyV");
  await page.getByLabel("Voice Activity", { exact: true }).check();
  await expect(controls).toBeHidden();
  await page.getByLabel("Push to Talk", { exact: true }).check();
  await expect(toggle).not.toBeChecked();
  await expect(volume).toHaveAttribute("aria-valuenow", "99");
  await toggle.click();
  await volume.focus();
  await page.keyboard.press("Home");
  await expect(volume).toHaveAttribute("aria-valuenow", "0");
  await expect(preview).toBeDisabled();
});

test("echo and automatic volume controls update capture without stacking noise suppression", async ({ page }) => {
  await open(page);
  await page.getByRole("switch", { name: "Echo cancellation", exact: true }).click();
  await page.getByRole("switch", { name: "Automatic microphone volume", exact: true }).click();
  const capture = await probe(page, "return p.capture(window.voiceSettings);");
  expect(capture.echoCancellation).toBe(true);
  expect(capture.autoGainControl).toBe(true);
  expect(capture.noiseSuppression).toBe(false);
  await page.getByRole("switch", { name: "Automatic microphone volume", exact: true }).click();
  expect(await probe(page, "return p.capture(window.voiceSettings).autoGainControl;")).toBe(false);
});

test("choosing push to talk asks for a key, and the key only talks outside text boxes", async ({ page }) => {
  await open(page);
  await page.getByLabel("Push to Talk", { exact: true }).check();
  const recorder = page.getByRole("button", { name: "Press a key or mouse button" });
  await expect(recorder).toBeVisible();
  await page.keyboard.press("KeyV");
  await expect(page.getByRole("button", { name: "Change push to talk key" })).toHaveText("V");

  const held = page.getByTestId("ptt-held");
  await page.keyboard.down("KeyV");
  await expect(held).toHaveText("held");
  await expect(page.getByText("Transmitting", { exact: true })).toBeVisible();
  await page.keyboard.up("KeyV");
  await expect(held).toHaveText("released");

  // typing a V in a message is not talking
  await page.getByLabel("Message").focus();
  await page.keyboard.down("KeyV");
  await expect(held).toHaveText("released");
  await page.keyboard.up("KeyV");
  await expect(page.getByLabel("Message")).toHaveValue("v");
});

test("push to talk lets go when the window loses focus, and Escape cancels choosing a key", async ({ page }) => {
  await open(page);
  await page.getByLabel("Push to Talk", { exact: true }).check();
  await page.keyboard.press("F8");
  await page.keyboard.down("F8");
  await expect(page.getByTestId("ptt-held")).toHaveText("held");
  // the keyup will never arrive once another window has focus
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.getByTestId("ptt-held")).toHaveText("released");
  await page.keyboard.up("F8");

  await page.getByRole("button", { name: "Change push to talk key" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Change push to talk key" })).toHaveText("F8");
  expect(await page.evaluate(() => (window as any).voiceSettings.pushToTalkKey)).toEqual({
    kind: "key",
    code: "F8",
    label: "F8",
  });
});

test("a mouse side button can be push to talk, and its presses are kept from navigating back", async ({ page }) => {
  await open(page);
  await page.getByLabel("Push to Talk", { exact: true }).check();
  // Playwright can only press the main three buttons, so the side button is dispatched
  const press = (type: string) =>
    page.evaluate(
      (type) => document.body.dispatchEvent(new MouseEvent(type, { button: 3, bubbles: true, cancelable: true })),
      type,
    );
  // false: something called preventDefault
  expect(await press("mousedown")).toBe(false);
  expect(await press("mouseup")).toBe(false);
  await expect(page.getByRole("button", { name: "Change push to talk key" })).toHaveText("Mouse 4");

  expect(await press("mousedown")).toBe(false);
  await expect(page.getByTestId("ptt-held")).toHaveText("held");
  expect(await press("mouseup")).toBe(false);
  await expect(page.getByTestId("ptt-held")).toHaveText("released");
});

test("voice activity offers a push to mute key, which mutes while held outside text boxes", async ({ page }) => {
  await open(page);
  const group = page.getByRole("group", { name: "Push to mute", exact: true });
  const key = group.getByRole("button", { name: "Change push to mute key", exact: true });
  const held = page.getByTestId("mute-held");
  const saved = () => page.evaluate(() => (window as any).voiceSettings.pushToMuteKey);
  // nothing is bound, and nothing said about being muted, until a key is chosen
  await expect(key).toHaveText("Click to set a key");
  await expect(group.getByText("Not muted", { exact: true })).toHaveCount(0);
  await key.click();
  await expect(group.getByRole("button", { name: "Press a key or mouse button" })).toBeVisible();
  // Escape gives up without choosing anything
  await page.keyboard.press("Escape");
  await expect(key).toHaveText("Click to set a key");
  await key.click();
  await page.keyboard.press("KeyM");
  await expect(key).toHaveText("M");
  expect(await saved()).toEqual({ kind: "key", code: "KeyM", label: "M" });
  expect(await page.evaluate(() => (window as any).voiceSettings.inputMode)).toBe("voiceActivity");
  // the press that chose the key was not a mute
  await expect(held).toHaveText("released");
  await expect(group.getByText("Not muted", { exact: true })).toBeVisible();

  await page.keyboard.down("KeyM");
  await expect(held).toHaveText("held");
  await expect(group.getByText("Muted", { exact: true })).toBeVisible();
  // it is not push to talk's key that is being listened for
  await expect(page.getByTestId("ptt-held")).toHaveText("released");
  await page.keyboard.up("KeyM");
  await expect(held).toHaveText("released");
  await expect(group.getByText("Not muted", { exact: true })).toBeVisible();

  // typing an M in a message is not muting, which the setting says
  await expect(group.getByText(/It doesn't trigger while you're typing in a text box\.$/)).toBeVisible();
  await page.getByLabel("Message").focus();
  await page.keyboard.down("KeyM");
  await expect(held).toHaveText("released");
  await page.keyboard.up("KeyM");
  await expect(page.getByLabel("Message")).toHaveValue("m");
  await page.getByLabel("Message").blur();

  // a browser stops hearing the key once another window has focus, which ends the mute
  await expect(group.getByText(/^Push to mute works while this tab is focused\./)).toBeVisible();
  await page.keyboard.down("KeyM");
  await expect(held).toHaveText("held");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(held).toHaveText("released");
  await page.keyboard.up("KeyM");

  // it is voice activity's: push to talk hides it and stops listening for it, and keeps it for later
  await page.getByLabel("Push to Talk", { exact: true }).check();
  await page.keyboard.press("KeyV");
  await expect(group).toHaveCount(0);
  await page.keyboard.down("KeyM");
  await expect(held).toHaveText("released");
  await page.keyboard.up("KeyM");
  await page.getByLabel("Voice Activity", { exact: true }).check();
  await expect(key).toHaveText("M");
  await group.getByRole("button", { name: "Clear push to mute key", exact: true }).click();
  await expect(key).toHaveText("Click to set a key");
  expect(await saved()).toBeNull();
  await page.keyboard.down("KeyM");
  await expect(held).toHaveText("released");
  await page.keyboard.up("KeyM");
});

test("a mouse side button can be push to mute, and its presses are kept from navigating back", async ({ page }) => {
  await open(page);
  const group = page.getByRole("group", { name: "Push to mute", exact: true });
  await group.getByRole("button", { name: "Change push to mute key", exact: true }).click();
  // Playwright can only press the main three buttons, so the side button is dispatched
  const press = (type: string) =>
    page.evaluate(
      (type) => document.body.dispatchEvent(new MouseEvent(type, { button: 4, bubbles: true, cancelable: true })),
      type,
    );
  // false: something called preventDefault
  expect(await press("mousedown")).toBe(false);
  expect(await press("mouseup")).toBe(false);
  await expect(group.getByRole("button", { name: "Change push to mute key", exact: true })).toHaveText("Mouse 5");
  // a button types nothing, so there is nothing to say about text boxes
  await expect(group.getByText(/typing in a text box/)).toHaveCount(0);

  expect(await press("mousedown")).toBe(false);
  await expect(page.getByTestId("mute-held")).toHaveText("held");
  expect(await press("mouseup")).toBe(false);
  await expect(page.getByTestId("mute-held")).toHaveText("released");
});

test("input sensitivity is a choice between automatic and a manual threshold", async ({ page }) => {
  await open(page);
  const automatic = page.getByRole("radio", { name: "Automatic" });
  const manual = page.getByRole("radio", { name: "Manual" });
  // automatic by default, with the meter but no slider
  await expect(automatic).toBeChecked();
  await expect(page.getByRole("meter", { name: "Microphone level" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Input sensitivity threshold" })).toHaveCount(0);

  await manual.check();
  await expect(page.getByRole("slider", { name: "Input sensitivity threshold" })).toBeVisible();
  await expect(page.getByText("-50 dB")).toBeVisible();
  expect(await page.evaluate(() => (window as any).voiceSettings.autoSensitivity)).toBe(false);

  await automatic.check();
  await expect(page.getByRole("slider", { name: "Input sensitivity threshold" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).voiceSettings.autoSensitivity)).toBe(true);
});
