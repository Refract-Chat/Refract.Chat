import { expect, test, type Page } from "./test";

const state = (page: Page) => page.evaluate(() => (window as any).voiceRoom.state());
async function open(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/voice-state-room.html");
  await page.waitForFunction(() => (window as any).voiceRoom);
  await page.evaluate(() => (window as any).voiceRoom.join());
  await page.evaluate(() => (window as any).voiceRoom.connect());
  await expect
    .poll(async () => (await state(page)).requests.at(-1))
    .toMatchObject({
      isMuted: false,
      isDeaf: false,
      participantSid: "PA_connected",
    });
}

test("a SID assigned in place on connection and reconnect starts voice state publication", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect
    .poll(async () => (await state(page)).requests.at(-1))
    .toMatchObject({
      isMuted: true,
      isDeaf: true,
      participantSid: "PA_connected",
    });
  await page.evaluate(() => (window as any).voiceRoom.reconnect());
  await page.evaluate(() => (window as any).voiceRoom.connect("PA_reconnected"));
  await expect
    .poll(async () => (await state(page)).requests.at(-1))
    .toMatchObject({
      isMuted: true,
      isDeaf: true,
      participantSid: "PA_reconnected",
    });
});

test("deafen mutes the microphone and undeafen restores its prior preference", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: true });
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: true, deafened: false });
  await page.evaluate(() => (window as any).voiceRoom.mute());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: false });
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: true });
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: false });
});

test("an explicit unmute while deafened also restores listening", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: true });
  await page.evaluate(() => (window as any).voiceRoom.mute());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: true, deafened: false });
});

for (const microphoneEnabled of [true, false]) {
  test(`deafen while joining preserves the initial ${microphoneEnabled ? "unmuted" : "muted"} preference`, async ({
    page,
  }) => {
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/voice-state-room.html?connectingMuted");
    await page.waitForFunction(() => (window as any).voiceRoom);
    await page.evaluate((enabled) => (window as any).voiceRoom.join(enabled), microphoneEnabled);
    await expect.poll(() => state(page)).toMatchObject({ initialMicrophoneEnabled: microphoneEnabled, sid: null });
    await page.evaluate(() => (window as any).voiceRoom.deafen());
    await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: true });
    await page.evaluate(() => (window as any).voiceRoom.connect());
    await expect.poll(async () => (await state(page)).requests.at(-1)).toMatchObject({ isMuted: true, isDeaf: true });
    await page.evaluate(() => (window as any).voiceRoom.deafen());
    await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled, deafened: false });
    await expect
      .poll(async () => (await state(page)).requests.at(-1))
      .toMatchObject({ isMuted: !microphoneEnabled, isDeaf: false });
  });
}

test("deafen wins over an in-flight microphone enable", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).voiceRoom.mute());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false });
  await page.evaluate(() => {
    const r = (window as any).voiceRoom;
    r.hold();
    r.mute();
  });
  await expect.poll(() => state(page)).toMatchObject({ waiting: true });
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await page.evaluate(() => (window as any).voiceRoom.release());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: false, deafened: true, waiting: false });
  await expect.poll(async () => (await state(page)).requests.at(-1)).toMatchObject({ isMuted: true, isDeaf: true });
  await page.evaluate(() => (window as any).voiceRoom.deafen());
  await expect.poll(() => state(page)).toMatchObject({ microphoneEnabled: true, deafened: false });
});
