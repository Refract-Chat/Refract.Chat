import { test as base, type Page } from "@playwright/test";
import { watchBrowserErrors } from "./browser-errors";

export * from "@playwright/test";

/**
 * The calendar fixture's events are later today, and an event can only be
 * changed until it starts. Open its page at seven that morning (Perth, the
 * calendar specs' timezone) so they are still to come whenever the suite runs.
 * Time keeps flowing from there. Call before the page is opened.
 */
export async function openEarlyInTheDay(page: Page) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());
  await page.clock.install({ time: new Date(`${today}T07:00:00+08:00`) });
}

// Override the lazy context fixture so even beforeEach navigation and popups
// are covered, without launching a browser for the pure controller tests.
export const test = base.extend({
  context: async ({ context, baseURL }, use, testInfo) => {
    const guard = watchBrowserErrors(context, baseURL);
    try {
      await use(context);
    } finally {
      guard.dispose();
      if (guard.errors.length > 0) {
        await testInfo.attach("browser-errors", {
          body: JSON.stringify(guard.errors, null, 2),
          contentType: "application/json",
        });
      }
      guard.assertClean();
    }
  },
});
