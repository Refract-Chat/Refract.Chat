import { expect, test, type Page } from "./test";

const fixture = "/tests/regression/update-restart.html";
const state = (page: Page) => page.evaluate(() => (window as any).updateRestartProbe.state());
const open = async (page: Page, query = "") => {
  await page.goto(fixture + query);
  await page.waitForFunction(() => (window as any).updateRestartProbe);
};

for (const button of ["Restart", "Restart to update"]) {
  test(`${button} rejoins the audio channel after reload with mute and deafen preserved`, async ({ page }) => {
    await open(page);
    await page.evaluate(() => (window as any).updateRestartProbe.connect(true, true));
    await expect.poll(async () => (await state(page)).deafened).toBe(true);
    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: button, exact: true }).click()]);
    await page.waitForFunction(() => (window as any).updateRestartProbe);
    await expect.poll(async () => (await state(page)).joins).toEqual([42]);
    await expect.poll(async () => (await state(page)).token).toBe("fresh-token");
    expect(await state(page)).toMatchObject({ channelId: 42, microphoneEnabled: false, deafened: true });
    expect(await page.evaluate(() => localStorage.getItem("update_voice_resume"))).toBeNull();
    await page.reload();
    await page.waitForFunction(() => (window as any).updateRestartProbe);
    expect((await state(page)).joins).toEqual([]);
    expect((await state(page)).channelId).toBeNull();
  });
}

test("restart after leaving voice does not reconnect", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).updateRestartProbe.connect());
  await expect.poll(async () => (await state(page)).channelId).toBe(42);
  await page.evaluate(() => (window as any).updateRestartProbe.leave());
  await expect.poll(async () => (await state(page)).channelId).toBeNull();
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("button", { name: "Restart to update", exact: true }).click(),
  ]);
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  expect((await state(page)).joins).toEqual([]);
});

test("an unmuted call rejoins with the microphone enabled", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).updateRestartProbe.connect());
  await expect.poll(async () => (await state(page)).channelId).toBe(42);
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("button", { name: "Restart to update", exact: true }).click(),
  ]);
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  await expect.poll(async () => (await state(page)).token).toBe("fresh-token");
  expect(await state(page)).toMatchObject({ joins: [42], microphoneEnabled: true, deafened: false });
});

test("an ordinary reload while connected does not create an update reconnect", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).updateRestartProbe.connect());
  await expect.poll(async () => (await state(page)).channelId).toBe(42);
  await page.reload();
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  expect(await state(page)).toMatchObject({ joins: [], channelId: null });
});

async function seed(page: Page, overrides: Record<string, unknown> = {}) {
  await page.evaluate((overrides) => {
    localStorage.setItem(
      "update_voice_resume",
      JSON.stringify({
        channelId: 42,
        userId: 7,
        serverUrl: localStorage.getItem("server_url"),
        savedAt: Date.now(),
        microphoneEnabled: false,
        deafened: true,
        ...overrides,
      }),
    );
  }, overrides);
}

test("rejoin waits for authentication and preferences and runs once under Strict Mode", async ({ page }) => {
  await open(page);
  await seed(page);
  await open(page, "?waitForAuth");
  expect((await state(page)).joins).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("update_voice_resume"))).not.toBeNull();
  await page.evaluate(() => (window as any).updateRestartProbe.finishBootstrap());
  await expect.poll(async () => (await state(page)).token).toBe("fresh-token");
  expect((await state(page)).joins).toEqual([42]);
});

for (const [name, overrides] of Object.entries({
  "different account": { userId: 8 },
  "different server": { serverUrl: "https://different.test" },
  "expired request": { savedAt: 1 },
  "invalid channel": { channelId: "42" },
})) {
  test(`${name} discards the reconnect request`, async ({ page }) => {
    await open(page);
    await seed(page, overrides);
    await page.reload();
    await page.waitForFunction(() => (window as any).updateRestartProbe);
    expect((await state(page)).joins).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("update_voice_resume"))).toBeNull();
  });
}

test("failed rejoin reports an error and does not retry on the next launch", async ({ page }) => {
  await open(page);
  await seed(page);
  await open(page, "?rejectJoin");
  await expect.poll(async () => (await state(page)).error).toBeTruthy();
  expect((await state(page)).joins).toEqual([42]);
  await page.reload();
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  expect((await state(page)).joins).toEqual([]);
});

// what VoiceRejoinBridge keeps of the call, for user 7 on the page's own instance
const lastCall = (page: Page) => page.evaluate(() => localStorage.getItem("refract:last-call::7"));
const offer = (page: Page) => page.getByText("Reconnect to General in Lounge?");

test("a call the app went away from mid-call is offered back, and rejoined only when asked", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).updateRestartProbe.connect());
  await expect.poll(async () => (await state(page)).channelId).toBe(42);
  await expect.poll(() => lastCall(page)).not.toBeNull();
  await page.reload();
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  await expect(offer(page)).toBeVisible();
  await expect(page.getByText("You were in this call moments ago.")).toBeVisible();
  expect((await state(page)).joins).toEqual([]);
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect.poll(async () => (await state(page)).joins).toEqual([42]);
  // offered once: the next start has nothing to offer
  expect(await lastCall(page)).toBeNull();
});

test("a call left with the app open is not offered at the next start", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).updateRestartProbe.connect());
  await expect.poll(() => lastCall(page)).not.toBeNull();
  await page.evaluate(() => (window as any).updateRestartProbe.leave());
  await expect.poll(async () => (await state(page)).channelId).toBeNull();
  expect(await lastCall(page)).toBeNull();
  await page.reload();
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  await expect(offer(page)).toHaveCount(0);
  expect((await state(page)).joins).toEqual([]);
});

test("a call the app went away from too long ago is not offered", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    localStorage.setItem(
      "refract:last-call::7",
      JSON.stringify({ channelId: 42, serverId: 3, name: "General in Lounge", at: Date.now() - 11 * 60_000 }),
    ),
  );
  await page.reload();
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  // read, and dropped, without an offer
  await expect.poll(() => lastCall(page)).toBeNull();
  await expect(offer(page)).toHaveCount(0);
  expect((await state(page)).joins).toEqual([]);
});

test("restarting to update rejoins by itself, without offering it as well", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).updateRestartProbe.connect());
  await expect.poll(() => lastCall(page)).not.toBeNull();
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("button", { name: "Restart to update", exact: true }).click(),
  ]);
  await page.waitForFunction(() => (window as any).updateRestartProbe);
  await expect.poll(async () => (await state(page)).joins).toEqual([42]);
  await expect.poll(() => lastCall(page)).toBeNull();
  await expect(offer(page)).toHaveCount(0);
});
