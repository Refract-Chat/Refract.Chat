import { test as base, type Page } from "./test";

/** Install on the blank page, before application code creates any timers. */
export async function installPausedClock(page: Page, time = new Date("2026-10-01T00:00:00Z")) {
  // The clock runs between protocol calls. Start a day before the target so
  // even a busy runner cannot overtake it within the test's deadline. Pausing
  // before navigation also avoids firing application timers during this jump.
  await page.clock.install({ time: new Date(time.getTime() - 24 * 60 * 60_000) });
  await page.clock.pauseAt(time);
}

/** Observe scheduling, so a paused clock never advances ahead of an async effect. */
export async function observeTimeouts(page: Page, delayMs: number) {
  return page.evaluateHandle((delay) => {
    const scheduledAt: number[] = [];
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === delay) scheduledAt.push(Date.now());
      return schedule(handler, timeout, ...args);
    }) as typeof window.setTimeout;
    return scheduledAt;
  }, delayMs);
}

// Overriding page installs the clock before beforeEach hooks navigate, too.
export const clockTest = base.extend({
  page: async ({ page }, use) => {
    await installPausedClock(page);
    await use(page);
  },
});
