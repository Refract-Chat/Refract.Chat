import { expect, test } from "./test";
import { installPausedClock, observeTimeouts } from "./clock";

test("timeout observation preserves timer arguments and records only the requested deadline", async ({ page }) => {
  await installPausedClock(page);
  const timers = await observeTimeouts(page, 100);
  await page.evaluate(() => {
    const fired: string[] = [];
    (window as any).observedTimerResults = fired;
    setTimeout((value) => fired.push(value), 100, "matching");
    setTimeout((value) => fired.push(value), 200, "other");
  });
  expect(await timers.evaluate((scheduled) => scheduled.length)).toBe(1);
  await page.clock.runFor(99);
  expect(await page.evaluate(() => (window as any).observedTimerResults)).toEqual([]);
  await page.clock.runFor(1);
  expect(await page.evaluate(() => (window as any).observedTimerResults)).toEqual(["matching"]);
  await page.clock.runFor(100);
  expect(await page.evaluate(() => (window as any).observedTimerResults)).toEqual(["matching", "other"]);
});

for (const setupDelay of [0, 120_000]) {
  test(`paused clock controls timers across navigation and reload after ${setupDelay}ms of setup delay`, async ({
    page,
  }) => {
    const install = page.clock.install.bind(page.clock);
    page.clock.install = async (options) => {
      await install(options);
      // Model a slow protocol round trip deterministically, without sleeping.
      await page.clock.fastForward(setupDelay);
    };
    await installPausedClock(page);
    const startTimer = () =>
      page.evaluate(() => {
        (window as any).clockTicks = [];
        setInterval(() => (window as any).clockTicks.push(Date.now()), 100);
      });

    const start = Date.parse("2026-10-01T00:00:00Z");
    await page.goto("/tests/regression/async-hooks.html");
    await page.waitForFunction(() => (window as any).asyncHooks?.snapshot);
    expect(await page.evaluate(() => Date.now())).toBe(start);
    await startTimer();
    expect(await page.evaluate(() => (window as any).clockTicks)).toEqual([]);
    await page.clock.runFor(99);
    expect(await page.evaluate(() => (window as any).clockTicks)).toEqual([]);
    await page.clock.runFor(1);
    expect(await page.evaluate(() => (window as any).clockTicks)).toEqual([start + 100]);

    await page.reload();
    await page.waitForFunction(() => (window as any).asyncHooks?.snapshot);
    expect(await page.evaluate(() => Date.now())).toBe(start + 100);
    await startTimer();
    expect(await page.evaluate(() => (window as any).clockTicks)).toEqual([]);
    await page.clock.runFor(100);
    expect(await page.evaluate(() => (window as any).clockTicks)).toEqual([start + 200]);
  });
}
