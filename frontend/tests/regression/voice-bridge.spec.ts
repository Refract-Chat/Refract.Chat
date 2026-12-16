import { test, expect, type Page } from "./test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

async function open(page: Page) {
  await page.goto("/tests/regression/voice-bridge.html");
  await page.waitForFunction(() => (window as any).voiceBridgeProbe);
}

const probe = (page: Page, script: string) =>
  page.evaluate<any>(`(async () => { const p = window.voiceBridgeProbe; ${script} })()`);

test("input volume clamps old boosts at 100%, attenuates the published microphone and resets without recapture", async ({
  page,
}) => {
  await open(page);
  const original = await probe(page, 'await p.start("off"); return p.published();');
  expect(original).toBeGreaterThan(-31);
  expect(original).toBeLessThan(-28);
  for (const inputVolume of [200, 400]) {
    await probe(page, `p.settings({ inputVolume: ${inputVolume} });`);
    expect(Math.abs((await probe(page, "return p.published();")) - original)).toBeLessThan(0.5);
    expect(await probe(page, "return p.state().processor;")).toBe(false);
  }
  for (const [inputVolume, decibels] of [
    [25, -12.04],
    [50, -6.02],
  ]) {
    await probe(page, `p.settings({ inputVolume: ${inputVolume} });`);
    await expect.poll(() => probe(page, "return p.state().completedAttachments;")).toBe(1);
    // Measure the real LocalAudioTrack used for publication, after the bridge
    // attaches its processor or updates the running one.
    const quieter = await probe(page, "return p.published();");
    expect(quieter - original).toBeGreaterThan(decibels - 0.5);
    expect(quieter - original).toBeLessThan(decibels + 0.5);
  }
  await probe(page, "p.settings({ inputVolume: 100 });");
  await expect.poll(() => probe(page, "return p.state().processor;")).toBe(false);
  expect(Math.abs((await probe(page, "return p.published();")) - original)).toBeLessThan(0.5);
  expect(await probe(page, "return p.state();")).toMatchObject({
    completedAttachments: 1,
    completedRestarts: 0,
    stops: 1,
  });
});

test("slider controls attach to a raw microphone without recapture and Off removes them", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off"); p.filter("custom", { breathiness: 50 });');
  await expect.poll(() => probe(page, "return p.state().filtering;")).toBe(true);
  let state = await probe(page, "return p.state();");
  expect(state.completedAttachments).toBe(1);
  expect(state.completedRestarts).toBe(0);
  await probe(page, 'p.filter("custom", { pitch: 4, resonance: 1, robot: 20 });');
  await expect.poll(() => probe(page, "return p.state().filtering;")).toBe(true);
  state = await probe(page, "return p.state();");
  expect(state.completedAttachments).toBe(1);
  expect(state.completedRestarts).toBe(0);
  await probe(page, 'p.filter("off");');
  await expect.poll(() => probe(page, "return p.state().processor;")).toBe(false);
  state = await probe(page, "return p.state();");
  expect(state.stops).toBe(1);
  expect(state.completedRestarts).toBe(0);
});

test("push to mute gives an open microphone a gate, and silences the call only while its key is held", async ({
  page,
}) => {
  await open(page);
  const original = await probe(page, 'await p.start("off"); return p.published();');
  const live = async () => expect(Math.abs((await probe(page, "return p.published();")) - original)).toBeLessThan(0.5);
  const heldMute = () => probe(page, "return p.heldMute();");
  // nothing bound: the microphone is published as captured, and M is only a key
  expect(await probe(page, "return p.state().processor;")).toBe(false);
  await page.keyboard.down("KeyM");
  expect(await heldMute()).toBe(false);
  await page.keyboard.up("KeyM");

  // a key to hold needs a gate to shut, attached without capturing the microphone again
  await probe(page, 'p.settings({ pushToMuteKey: { kind: "key", code: "KeyM", label: "M" } });');
  await expect.poll(() => probe(page, "return p.state().completedAttachments;")).toBe(1);
  await live();
  await page.keyboard.down("KeyM");
  await expect.poll(heldMute).toBe(true);
  expect(await probe(page, "return p.published();")).toBeLessThan(-80);
  await page.keyboard.up("KeyM");
  await expect.poll(heldMute).toBe(false);
  await live();

  // held in an activity's frame, which passes the key back
  await probe(page, "p.framePushToTalk(true);");
  await expect.poll(heldMute).toBe(true);
  expect(await probe(page, "return p.published();")).toBeLessThan(-80);
  await probe(page, "p.framePushToTalk(false);");
  await expect.poll(heldMute).toBe(false);

  // a browser stops hearing the key when its window loses focus, which ends the mute
  await page.keyboard.down("KeyM");
  await expect.poll(heldMute).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(heldMute).toBe(false);
  await page.keyboard.up("KeyM");

  // push to talk decides by its own key: M no longer mutes, and V still talks
  await probe(
    page,
    'p.settings({ inputMode: "pushToTalk", pushToTalkKey: { kind: "key", code: "KeyV", label: "V" }, pushToTalkSoundEnabled: false });',
  );
  await page.keyboard.down("KeyM");
  expect(await heldMute()).toBe(false);
  await page.keyboard.down("KeyV");
  expect(await probe(page, "return p.published();")).toBeGreaterThan(-32);
  await page.keyboard.up("KeyV");
  await page.keyboard.up("KeyM");

  // the key taken away while it is down lets go, and the gate goes with it
  await probe(page, 'p.settings({ inputMode: "voiceActivity", pushToTalkKey: null });');
  await page.keyboard.down("KeyM");
  await expect.poll(heldMute).toBe(true);
  await probe(page, "p.settings({ pushToMuteKey: null });");
  await expect.poll(() => probe(page, "return p.state().processor;")).toBe(false);
  expect(await heldMute()).toBe(false);
  await page.keyboard.up("KeyM");
  await live();
  expect(await probe(page, "return p.state();")).toMatchObject({ completedAttachments: 1, completedRestarts: 0 });
});

test("the desktop app watches the push to mute key under voice activity, and keeps the mute across blur", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let listener: ((pressed: boolean) => void) | undefined;
    const watched: unknown[] = [];
    (window as any).electronAPI = {
      isElectron: true,
      setPushToTalkBinding: async (binding: unknown) => {
        watched.push(binding);
        return true;
      },
      onPushToTalk: (callback: (pressed: boolean) => void) => {
        listener = callback;
        return () => {
          listener = undefined;
        };
      },
    };
    (window as any).desktopKey = (pressed: boolean) => listener?.(pressed);
    (window as any).desktopWatched = watched;
  });
  await open(page);
  const watched = () => page.evaluate(() => (window as any).desktopWatched);
  const heldMute = () => probe(page, "return p.heldMute();");
  const mute = { kind: "key", code: "KeyM" };
  await probe(page, 'await p.start("off");');
  // nothing held means nothing for the system's input hook to watch
  expect(await watched()).toEqual([]);
  await probe(page, 'p.settings({ pushToMuteKey: { kind: "key", code: "KeyM", label: "M" } });');
  await expect.poll(watched).toEqual([mute]);
  await expect.poll(() => probe(page, "return p.state().completedAttachments;")).toBe(1);

  // pressed in another app: the page never sees the key, and losing focus is not letting go
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.evaluate(() => (window as any).desktopKey(true));
  await expect.poll(heldMute).toBe(true);
  expect(await probe(page, "return p.published();")).toBeLessThan(-80);
  await page.evaluate(() => (window as any).desktopKey(false));
  await expect.poll(heldMute).toBe(false);
  expect(await probe(page, "return p.published();")).toBeGreaterThan(-32);

  // the one key the desktop app watches follows the input mode
  await probe(
    page,
    'p.settings({ inputMode: "pushToTalk", pushToTalkKey: { kind: "key", code: "KeyV", label: "V" } });',
  );
  await expect.poll(watched).toEqual([mute, null, { kind: "key", code: "KeyV" }]);
  await probe(page, 'p.settings({ inputMode: "voiceActivity" });');
  await expect.poll(watched).toEqual([mute, null, { kind: "key", code: "KeyV" }, null, mute]);
  await probe(page, "p.unmount();");
  await expect.poll(watched).toEqual([mute, null, { kind: "key", code: "KeyV" }, null, mute, null]);
});

test("adopting a microphone captured under Standard applies the current Off setting", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off", "standard");');
  await expect.poll(() => probe(page, "return p.state().capturedNoiseSuppression;")).toBe(false);
  const state = await probe(page, "return p.state();");
  expect(state.declaredNoiseSuppression).toBe(false);
  expect(state.completedRestarts).toBe(1);
  expect(state.processor).toBe(false);
});

test("the latest Off selection wins while a Standard microphone capture is still pending", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off");');
  await probe(page, 'p.holdCapture(); p.mode("standard");');
  await expect.poll(() => probe(page, "return p.state().pendingCaptures;")).toBe(1);
  await probe(page, 'p.mode("off");');
  await probe(page, "p.releaseCapture();");
  await expect.poll(() => probe(page, "return p.state().completedRestarts;")).toBe(2);
  const state = await probe(page, "return p.state();");
  expect(state.captures.map((capture: MediaTrackConstraints) => capture.noiseSuppression)).toEqual([true, false]);
  expect(state.capturedNoiseSuppression).toBe(false);
  expect(state.declaredNoiseSuppression).toBe(false);
  expect(state.processor).toBe(false);
});

test("Enhanced can attach to a call that started with a raw Off microphone", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off");');
  await probe(page, 'p.mode("enhanced");');
  await expect.poll(() => probe(page, "return p.state().denoising;")).toBe(true);
  const state = await probe(page, "return p.state();");
  expect(state.completedAttachments).toBe(1);
  expect(state.capturedNoiseSuppression).toBe(false);
});

test("switching back to raw Off removes a processor whose attachment was still pending", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off");');
  await probe(page, 'p.holdAttachment(); p.mode("enhanced");');
  await expect.poll(() => probe(page, "return p.state().pendingAttachments;")).toBe(1);
  await probe(page, 'p.mode("off");');
  await probe(page, "p.releaseAttachment();");
  await expect.poll(() => probe(page, "return p.state().stops;")).toBe(1);
  const state = await probe(page, "return p.state();");
  expect(state.completedAttachments).toBe(1);
  expect(state.processor).toBe(false);
  expect(state.denoising).toBe(false);
  expect(state.capturedNoiseSuppression).toBe(false);
});

test("a remounted bridge removes an old pending processor when the latest mode is Off", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off");');
  await probe(page, 'p.holdAttachment(); p.mode("enhanced");');
  await expect.poll(() => probe(page, "return p.state().pendingAttachments;")).toBe(1);
  await probe(page, 'p.remount("off");');
  await probe(page, "p.releaseAttachment();");
  await expect.poll(() => probe(page, "return p.state().stops;")).toBe(1);
  const state = await probe(page, "return p.state();");
  expect(state.completedAttachments).toBe(1);
  expect(state.processor).toBe(false);
  expect(state.capturedNoiseSuppression).toBe(false);
});

test("a pending suppression restart preserves a concurrent microphone device selection", async ({ page }) => {
  await open(page);
  await probe(page, 'await p.start("off");');
  await probe(page, 'p.holdCapture(); p.mode("standard");');
  await expect.poll(() => probe(page, "return p.state().pendingCaptures;")).toBe(1);
  await probe(page, 'p.switchDevice("second-microphone");');
  await probe(page, "p.releaseCapture();");
  await expect.poll(() => probe(page, "return p.state().completedDeviceSwitches;")).toBe(1);
  await expect.poll(() => probe(page, "return p.state().capturedDeviceId;")).toBe("second-microphone");
  const state = await probe(page, "return p.state();");
  expect(state.declaredDeviceId).toBe("second-microphone");
  expect(state.capturedNoiseSuppression).toBe(true);
  expect(state.declaredNoiseSuppression).toBe(true);
  expect(state.processor).toBe(false);
});
