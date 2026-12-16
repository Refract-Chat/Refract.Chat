import { expect, test } from "./test";
import { watchBrowserErrors } from "./browser-errors";

// Keep one real-browser integration check; parser/filter/cleanup cases run in
// Node without launching nested Playwright suites or loading app fixtures.
test("the guard retains an unhandled error from a second page across reload", async ({ browser }) => {
  const context = await browser.newContext();
  const guard = watchBrowserErrors(context);
  try {
    const page = await context.newPage();
    await page.evaluate(() => Promise.reject(new Error("handled")).catch(() => {}));
    expect(() => guard.assertClean()).not.toThrow();
    const other = await context.newPage();
    const reported = context.waitForEvent("weberror");
    await other.setContent('<script>Promise.reject(new Error("unhandled regression failure"))</script>');
    await reported;
    await other.reload();
    expect(guard.errors).toHaveLength(1);
    expect(() => guard.assertClean()).toThrow("unhandled regression failure");
  } finally {
    guard.dispose();
    await context.close();
  }
});
