import { expect, type Page } from "./test";
import { clockTest as test, observeTimeouts } from "./clock";

const state = (page: Page) =>
  page.evaluate(() => {
    const p = (window as any).outgoingCallProbe;
    return { outgoing: p.outgoing, sounds: p.sounds };
  });

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/quiet-preferences.html?cssPreferences&outgoingCall");
  await expect(page.getByTestId("ready")).toHaveText("true");
});

test("caller ringback stops on a remote answer from the data context and joining an existing call stays quiet", async ({
  page,
}) => {
  await page.evaluate(() => {
    void (window as any).outgoingCallProbe.start(42);
  });
  await expect.poll(() => state(page)).toMatchObject({ outgoing: 42, sounds: [{ action: "play", sound: "ringback" }] });
  await page.evaluate(() => (window as any).outgoingCallProbe.answer(42));
  await expect
    .poll(() => state(page))
    .toMatchObject({
      outgoing: null,
      sounds: [
        { action: "play", sound: "ringback" },
        { action: "stop", sound: "ringback" },
      ],
    });
  // Another call with an already present peer joins quietly.
  await page.evaluate(() => {
    void (window as any).outgoingCallProbe.start(42);
  });
  expect((await state(page)).sounds).toHaveLength(2);
});

test("the caller's own join does not count as an answer, and ringback expires after 45 seconds", async ({ page }) => {
  const timeouts = await observeTimeouts(page, 45_000);
  await page.evaluate(() => {
    void (window as any).outgoingCallProbe.start(42);
  });
  await expect.poll(() => timeouts.evaluate((scheduled) => scheduled.length)).toBe(1);
  await page.evaluate(() => (window as any).outgoingCallProbe.answer(42, 1));
  await expect.poll(() => page.evaluate(() => (window as any).outgoingCallProbe.liveUserIds)).toEqual([1]);
  await expect.poll(() => state(page)).toMatchObject({ outgoing: 42 });
  await page.clock.fastForward(44_999);
  expect((await state(page)).outgoing).toBe(42);
  await page.clock.fastForward(1);
  await expect
    .poll(() => state(page))
    .toMatchObject({
      outgoing: null,
      sounds: [
        { action: "play", sound: "ringback" },
        { action: "stop", sound: "ringback" },
      ],
    });
});

test("failed and cancelled joins stop ringback, while accepting or rejoining stays quiet", async ({ page }) => {
  await page.evaluate(() => {
    void (window as any).outgoingCallProbe.start(42);
  });
  await expect.poll(() => state(page)).toMatchObject({ outgoing: 42 });
  await page.evaluate(() => (window as any).outgoingCallProbe.fail());
  await expect.poll(() => state(page)).toMatchObject({ outgoing: null });
  await page.evaluate(() => {
    void (window as any).outgoingCallProbe.start(43);
  });
  await expect.poll(() => state(page)).toMatchObject({ outgoing: 43 });
  await page.evaluate(() => (window as any).outgoingCallProbe.leave());
  await expect.poll(() => state(page)).toMatchObject({ outgoing: null });
  const played = (await state(page)).sounds;
  await page.evaluate(() => {
    void (window as any).outgoingCallProbe.join(44);
  });
  expect((await state(page)).sounds).toEqual(played);
});
