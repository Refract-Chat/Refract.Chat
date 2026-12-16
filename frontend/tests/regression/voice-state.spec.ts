import { expect, test, type Page } from "./test";
import { installPausedClock } from "./clock";

const requests = (page: Page) => page.evaluate(() => (window as any).regression.voiceStateRequests);
const state = (isMuted: boolean, isDeaf: boolean, participantSid = "PA_self") => ({
  channelId: 11,
  isMuted,
  isDeaf,
  participantSid,
});

async function openCall(page: Page, failFirst = false) {
  await page.route("**/api/**", (route) => route.abort());
  await installPausedClock(page);
  await page.goto("/tests/regression/index.html?voice&voiceState");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate((failFirst) => {
    const r = (window as any).regression;
    if (failFirst) r.failVoiceState();
    r.selfInCall();
  }, failFirst);
  await expect.poll(() => requests(page)).toEqual([state(false, false)]);
}

test("mute and deafen publish from the connected call while viewing another channel", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await page.evaluate(() => (window as any).regression.setSelfAudio(true, false));
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual(state(true, false));
  await page.evaluate(() => (window as any).regression.setSelfAudio(true, true));
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual(state(true, true));
  await page.evaluate(() => (window as any).regression.setSelfAudio(false, false));
  await expect
    .poll(() => requests(page))
    .toEqual([state(false, false), state(true, false), state(true, true), state(false, false)]);
});

test("voice state retries a join race and restores unchanged status after reconnects", async ({ page }) => {
  await openCall(page, true);
  await page.clock.fastForward(5_000);
  await expect.poll(() => requests(page)).toEqual([state(false, false), state(false, false)]);
  await page.evaluate(() => (window as any).regression.setSelfAudio(true, true));
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual(state(true, true));
  await page.evaluate(() => (window as any).regression.setSocketConnected(false));
  await page.evaluate(() => (window as any).regression.setSocketConnected(true));
  await expect.poll(() => requests(page)).toHaveLength(4);
  await page.evaluate(() => (window as any).regression.setVoiceConnected(false));
  await page.evaluate(() => (window as any).regression.setVoiceConnected(true, "PA_rejoined"));
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual(state(true, true, "PA_rejoined"));
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.failVoiceState();
    r.setSelfAudio(false, false);
  });
  await expect.poll(() => requests(page)).toHaveLength(6);
  await page.evaluate(() => (window as any).regression.setVoiceConnected(false));
  await page.clock.fastForward(60_000);
  expect(await requests(page)).toHaveLength(6);
});

test("an idle call refreshes voice status and stops refreshing after leaving", async ({ page }) => {
  await openCall(page);
  await page.clock.fastForward(30_000);
  await expect.poll(() => requests(page)).toEqual([state(false, false), state(false, false)]);
  await page.evaluate(() => (window as any).regression.setVoiceConnected(false));
  await page.clock.fastForward(60_000);
  expect(await requests(page)).toHaveLength(2);
});

for (const connected of [false, true]) {
  test(`clients ${connected ? "in" : "outside"} a call receive both voice icons and clear them on live updates`, async ({
    page,
  }) => {
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/index.html?voice");
    await page.waitForFunction(
      () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
    );
    if (connected) await page.evaluate(() => (window as any).regression.selfInCall());
    const publish = (isMuted: boolean, isDeaf: boolean) =>
      page.evaluate(
        ({ isMuted, isDeaf }) => {
          (window as any).regression.deliver("channel:live:updated", {
            channelId: 11,
            channelLive: {
              channelId: 11,
              serverId: 1,
              users: [{ id: 2, guid: "peer", username: "peer", isMuted, isDeaf, streams: [] }],
            },
          });
        },
        { isMuted, isDeaf },
      );
    const person = page.locator('[data-voice-user-id="2"]');
    await publish(true, true);
    await expect(person.locator('[data-voice-status="muted"]')).toBeVisible();
    await expect(person.locator('[data-voice-status="deafened"]')).toBeVisible();
    await expect(person.locator(".shell-voice-person")).toHaveAttribute("aria-label", /Muted and deafened/);
    await publish(true, false);
    await expect(person.locator('[data-voice-status="deafened"]')).toHaveCount(0);
    await expect(person.locator('[data-voice-status="muted"]')).toBeVisible();
    await publish(false, false);
    await expect(person.locator("[data-voice-status]")).toHaveCount(0);
  });
}
