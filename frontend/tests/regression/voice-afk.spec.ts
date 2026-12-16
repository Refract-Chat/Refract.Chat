import { expect, test, type Page } from "./test";
import { installPausedClock } from "./clock";

async function openCall(page: Page, timeout = 60) {
  await page.route("**/api/**", (route) => route.abort());
  await installPausedClock(page);
  await page.goto("/tests/regression/index.html?voice&afk");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate((timeout) => {
    const r = (window as any).regression;
    r.setAfkTimeout(timeout);
    r.selfInCall();
  }, timeout);
  await expect.poll(() => requests(page)).toEqual([{ channelId: 11, isAfk: false }]);
}

const requests = (page: Page) => page.evaluate(() => (window as any).regression.afkRequests);

test("voice inactivity marks AFK in the connected call and keyboard activity clears it", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await page.clock.fastForward(59_000);
  expect(await requests(page)).toEqual([{ channelId: 11, isAfk: false }]);
  await page.clock.fastForward(2_000);
  await expect
    .poll(() => requests(page))
    .toEqual([
      { channelId: 11, isAfk: false },
      { channelId: 11, isAfk: true },
    ]);
  await page.keyboard.press("Shift");
  await expect
    .poll(() => requests(page))
    .toEqual([
      { channelId: 11, isAfk: false },
      { channelId: 11, isAfk: true },
      { channelId: 11, isAfk: false },
    ]);
});

test("speaking prevents AFK and a live server timer change clears existing AFK", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => (window as any).regression.setSelfSpeaking(true));
  await page.clock.fastForward(120_000);
  expect(await requests(page)).toEqual([{ channelId: 11, isAfk: false }]);
  await page.evaluate(() => (window as any).regression.setSelfSpeaking(false));
  await page.clock.fastForward(61_000);
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual({ channelId: 11, isAfk: true });
  await page.evaluate(() => (window as any).regression.setAfkTimeout(0));
  await page.clock.fastForward(1_000);
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual({ channelId: 11, isAfk: false });
  await page.clock.fastForward(600_000);
  expect(await requests(page)).toHaveLength(3);
});

test("socket reconnection republishes AFK without resetting inactivity", async ({ page }) => {
  await openCall(page);
  await page.clock.fastForward(61_000);
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual({ channelId: 11, isAfk: true });
  await page.evaluate(() => (window as any).regression.setSocketConnected(false));
  await page.clock.fastForward(120_000);
  expect(await requests(page)).toHaveLength(2);
  await page.evaluate(() => (window as any).regression.setSocketConnected(true));
  await expect
    .poll(() => requests(page))
    .toEqual([
      { channelId: 11, isAfk: false },
      { channelId: 11, isAfk: true },
      { channelId: 11, isAfk: true },
    ]);
  await page.clock.fastForward(59_000);
  expect(await requests(page)).toHaveLength(3);
});

test("a short speech burst resets the idle timer and immediately clears AFK", async ({ page }) => {
  await openCall(page);
  await page.clock.fastForward(59_000);
  await page.evaluate(() => (window as any).regression.setSelfSpeaking(true));
  await page.clock.runFor(100);
  await page.evaluate(() => (window as any).regression.setSelfSpeaking(false));
  await page.clock.fastForward(2_000);
  expect(await requests(page)).toEqual([{ channelId: 11, isAfk: false }]);
  await page.clock.fastForward(59_000);
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual({ channelId: 11, isAfk: true });
  await page.evaluate(() => (window as any).regression.setSelfSpeaking(true));
  await expect.poll(async () => (await requests(page)).at(-1)).toEqual({ channelId: 11, isAfk: false });
});

test("remote voice members show AFK beside mute and deafen, and clear it on activity", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?voice");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  const publish = (afk: boolean) =>
    page.evaluate((afk) => {
      (window as any).regression.deliver("channel:live:updated", {
        channelId: 11,
        channelLive: {
          channelId: 11,
          serverId: 1,
          users: [{ id: 2, username: "peer", isMuted: true, isDeaf: true, isAfk: afk, streams: [] }],
        },
      });
    }, afk);
  await publish(true);
  const person = page.locator('[data-voice-user-id="2"]');
  await expect(person.locator('[data-voice-status="afk"]')).toBeVisible();
  await expect(person.locator(".shell-voice-person")).toHaveAttribute("title", /AFK/);
  await publish(false);
  await expect(person.locator('[data-voice-status="afk"]')).toHaveCount(0);
  await expect(person.locator(".shell-voice-person")).not.toHaveAttribute("title", /AFK/);
});

test("server owners save and retain the AFK timer in server settings", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?server");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Server settings" }).click();
  const dialog = page.getByRole("dialog");
  const timer = dialog.getByLabel("Voice AFK timer");
  await expect(timer).toHaveValue("300");
  await timer.selectOption("60");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse((window as any).regression.data.servers[0].config).afkTimeoutSeconds))
    .toBe(60);
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  await expect(timer).toHaveValue("60");
  await timer.selectOption("0");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse((window as any).regression.data.servers[0].config).afkTimeoutSeconds))
    .toBe(0);
});
