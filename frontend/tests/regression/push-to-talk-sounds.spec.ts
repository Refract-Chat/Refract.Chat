import { test, expect, type Page } from "./test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

const probe = (page: Page, script: string) =>
  page.evaluate<any>(`(async () => { const p = window.voiceBridgeProbe; ${script} })()`);
const sounds = (page: Page) => probe(page, "return p.pttSounds();");
const played = (page: Page) =>
  probe(page, 'return p.pttSounds().filter(({ action }) => action === "play").map(({ sound }) => sound);');
const press = "pushToTalkPress";
const release = "pushToTalkRelease";

async function open(page: Page) {
  await page.goto("/tests/regression/voice-bridge.html?pttSounds");
  await page.waitForFunction(() => (window as any).voiceBridgeProbe);
  const preloads = Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/audio/ptt-press.wav")),
    page.waitForResponse((response) => response.url().endsWith("/audio/ptt-release.wav")),
  ]);
  await probe(
    page,
    'await p.start(); p.settings({ inputMode: "pushToTalk", pushToTalkKey: { kind: "key", code: "KeyV", label: "V" } });',
  );
  for (const response of await preloads) expect(response.ok()).toBe(true);
  await expect.poll(() => probe(page, "return p.state().completedAttachments;")).toBe(1);
  expect(await sounds(page)).toEqual([]);
}

test("PTT sounds follow key transitions once, including repeats, frame duplicates and the settings preview", async ({
  page,
}) => {
  await open(page);
  await probe(page, "p.settingsPreview();");
  expect(await sounds(page)).toEqual([]);
  await page.keyboard.down("KeyV");
  await page.keyboard.down("KeyV"); // native autorepeat
  await probe(page, "p.framePushToTalk(true); p.framePushToTalk(true);");
  expect(await played(page)).toEqual([press]);
  await page.keyboard.up("KeyV");
  await probe(page, "p.framePushToTalk(false); p.framePushToTalk(false);");
  expect(await sounds(page)).toEqual([
    { action: "stop", sound: release },
    { action: "play", sound: press, options: { interrupt: true, volume: 1 } },
    { action: "stop", sound: press },
    { action: "play", sound: release, options: { interrupt: true, volume: 1 } },
  ]);
  await probe(page, "p.framePushToTalk(true); p.framePushToTalk(false);");
  expect(await played(page)).toEqual([press, release, press, release]);
});

test("typing, recording a binding, unrelated keys and voice activity do not play PTT cues", async ({ page }) => {
  await open(page);
  await page.keyboard.press("KeyV");
  expect(await played(page)).toEqual([press, release]);
  await probe(page, "p.clearPttSounds();");
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.setAttribute("aria-label", "Message");
    document.body.append(input);
    input.focus();
  });
  await page.keyboard.press("KeyV");
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("v");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await probe(page, "p.recordingBinding(true);");
  await page.keyboard.press("KeyV");
  await probe(page, "p.framePushToTalk(true); p.framePushToTalk(false); p.recordingBinding(false);");
  await page.keyboard.press("KeyX");
  expect(await sounds(page)).toEqual([]);
  await probe(page, 'p.settings({ inputMode: "voiceActivity" });');
  await expect.poll(() => probe(page, "return p.state().processor;")).toBe(false);
  await page.keyboard.press("KeyV");
  expect(await played(page)).toEqual([]);
  // push to mute holds a key the same way, and makes no sound of its own
  await probe(page, 'p.settings({ pushToMuteKey: { kind: "key", code: "KeyV", label: "V" } });');
  await expect.poll(() => probe(page, "return p.state().processor;")).toBe(true);
  await page.keyboard.down("KeyV");
  await expect.poll(() => probe(page, "return p.heldMute();")).toBe(true);
  await page.keyboard.up("KeyV");
  expect(await played(page)).toEqual([]);
});

test("blur and rebinding release a held PTT cue once, while leaving stops cues", async ({ page }) => {
  await open(page);
  await page.keyboard.down("KeyV");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.keyboard.up("KeyV");
  expect(await played(page)).toEqual([press, release]);

  await page.keyboard.down("KeyV");
  await probe(page, 'p.settings({ pushToTalkKey: { kind: "key", code: "F8", label: "F8" } });');
  await expect.poll(() => played(page)).toEqual([press, release, press, release]);
  await page.keyboard.up("KeyV");
  await page.keyboard.down("F8");
  await probe(page, "p.unmount();");
  await page.keyboard.up("F8");
  await page.keyboard.press("F8");
  expect(await played(page)).toEqual([press, release, press, release, press]);
  expect((await sounds(page)).slice(-2)).toEqual([
    { action: "stop", sound: press },
    { action: "stop", sound: release },
  ]);
});

test("mouse PTT uses the same cues while preventing side-button navigation", async ({ page }) => {
  await open(page);
  await probe(page, 'p.settings({ pushToTalkKey: { kind: "mouse", button: 3, label: "Mouse 4" } });');
  const mouse = (type: "mousedown" | "mouseup") =>
    page.evaluate(
      (type) => document.body.dispatchEvent(new MouseEvent(type, { button: 3, bubbles: true, cancelable: true })),
      type,
    );
  expect(await mouse("mousedown")).toBe(false);
  expect(await mouse("mousedown")).toBe(false);
  expect(await mouse("mouseup")).toBe(false);
  expect(await mouse("mouseup")).toBe(false);
  expect(await played(page)).toEqual([press, release]);
});

test("muted or deafened PTT presses stay quiet and never create an orphan release cue", async ({ page }) => {
  await open(page);
  await probe(page, "await p.mute(true);");
  await page.keyboard.press("KeyV");
  expect(await sounds(page)).toEqual([]);

  await probe(page, "await p.mute(false); p.deafen(true);");
  await page.keyboard.press("KeyV");
  expect(await played(page)).toEqual([]);
  await probe(page, "p.deafen(false);");
  await page.keyboard.down("KeyV");
  await probe(page, "await p.mute(true);");
  await page.keyboard.up("KeyV");
  expect(await played(page)).toEqual([press, release]);

  await probe(page, "await p.mute(false); p.clearPttSounds();");
  await page.keyboard.down("KeyV");
  await probe(page, "p.deafen(true);");
  await page.keyboard.up("KeyV");
  expect(await played(page)).toEqual([press]);
  await probe(page, "p.deafen(false);");
  await page.keyboard.up("KeyV");
  expect(await played(page)).toEqual([press]);
  await page.keyboard.press("KeyV");
  expect(await played(page)).toEqual([press, press, release]);
});

test("desktop global PTT stays held across blur and deduplicates local and frame events", async ({ page }) => {
  await page.addInitScript(() => {
    let listener: ((pressed: boolean) => void) | undefined;
    (window as any).electronAPI = {
      isElectron: true,
      setPushToTalkBinding: async () => true,
      onPushToTalk: (callback: (pressed: boolean) => void) => {
        listener = callback;
        return () => {
          listener = undefined;
        };
      },
    };
    (window as any).desktopPtt = (pressed: boolean) => listener?.(pressed);
  });
  await open(page);
  await page.keyboard.down("KeyV");
  await page.evaluate(() => (window as any).desktopPtt(true));
  await probe(page, "p.framePushToTalk(true);");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await played(page)).toEqual([press]);
  await page.evaluate(() => (window as any).desktopPtt(false));
  await page.keyboard.up("KeyV");
  await probe(page, "p.framePushToTalk(false);");
  expect(await played(page)).toEqual([press, release]);
  await page.evaluate(() => {
    (window as any).desktopPtt(true);
    (window as any).desktopPtt(false);
  });
  expect(await played(page)).toEqual([press, release, press, release]);
});

test("PTT volume applies to both cues and updates without recapturing the microphone", async ({ page }) => {
  await open(page);
  for (const volume of [20, 75, 100]) {
    await probe(page, `p.settings({ pushToTalkSoundVolume: ${volume} }); p.clearPttSounds();`);
    await page.keyboard.press("KeyV");
    expect(await probe(page, 'return p.pttSounds().filter(({ action }) => action === "play");')).toEqual([
      { action: "play", sound: press, options: { interrupt: true, volume: volume / 100 } },
      { action: "play", sound: release, options: { interrupt: true, volume: volume / 100 } },
    ]);
  }
  expect(await probe(page, "return p.state();")).toMatchObject({ completedAttachments: 1, completedRestarts: 0 });
});

for (const [description, disabled] of [
  ["disabled", { pushToTalkSoundEnabled: false }],
  ["at zero volume", { pushToTalkSoundVolume: 0 }],
] as const) {
  test(`PTT cues ${description} stay silent while the microphone still follows the key`, async ({ page }) => {
    await open(page);
    await page.keyboard.down("KeyV");
    await probe(page, `p.settings(${JSON.stringify(disabled)});`);
    expect(await played(page)).toEqual([press]);
    expect((await sounds(page)).slice(-2)).toEqual([
      { action: "stop", sound: press },
      { action: "stop", sound: release },
    ]);
    // Disabling cues while held leaves the transmitted audio alone. Restoring
    // cues before release must not resurrect the cancelled sound pair.
    expect(await probe(page, "return p.published();")).toBeGreaterThan(-32);
    await probe(page, "p.settings({ pushToTalkSoundEnabled: true, pushToTalkSoundVolume: 50 });");
    await page.keyboard.up("KeyV");
    expect(await played(page)).toEqual([press]);
    expect(await probe(page, "return p.published();")).toBeLessThan(-80);

    await probe(page, `p.settings(${JSON.stringify(disabled)}); p.clearPttSounds();`);
    await page.keyboard.down("KeyV");
    expect(await probe(page, "return p.published();")).toBeGreaterThan(-32);
    await page.keyboard.up("KeyV");
    expect(await played(page)).toEqual([]);
    expect(await probe(page, "return p.published();")).toBeLessThan(-80);

    await probe(page, "p.settings({ pushToTalkSoundEnabled: true, pushToTalkSoundVolume: 50 });");
    await page.keyboard.press("KeyV");
    expect(await played(page)).toEqual([press, release]);
    expect(await probe(page, "return p.state();")).toMatchObject({ completedAttachments: 1, completedRestarts: 0 });
  });
}
