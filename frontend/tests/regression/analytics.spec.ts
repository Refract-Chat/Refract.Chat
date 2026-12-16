import { test, expect, type Page } from "./test";

// one of the Time window buttons ("24h", "7d", "Custom")
const windowOption = (page: Page, option: string) =>
  page.getByRole("group", { name: "Time window", exact: true }).getByRole("button", { name: option, exact: true });

const openDashboard = async (page: Page, query = "review") => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/analytics.html?${query}`);
};

test("admins can inspect real chart components, distributions and unavailable server metrics", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openDashboard(page);
  await expect(page.getByRole("heading", { name: "Analytics", exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Community activity" }).locator(".recharts-surface").first(),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Connection regions" })).toContainText("Australia");
  await expect(page.getByRole("region", { name: "Profile icon shapes" })).toContainText("Hexagon");
  const server = page.getByRole("region", { name: "Server details" });
  await expect(server).toContainText("Unavailable");
  // only live processes are listed; the one that stopped reporting is counted, not shown
  await expect(server).toContainText("refract-node-2");
  await expect(server).not.toContainText("refract-node-1");
  await expect(server).toContainText("1 more stopped reporting");
  await expect(server).toContainText("256 MiB");
  expect(errors).toEqual([]);
});

test("widget visibility, chart style, range and auto refresh persist for this admin", async ({ page }) => {
  await openDashboard(page);
  await page.getByText("Customize your dashboard", { exact: true }).click();
  await page.getByRole("switch", { name: "Profile icon shapes", exact: true }).uncheck();
  await expect(page.getByRole("region", { name: "Profile icon shapes" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Chart style", exact: true }).selectOption("line");
  await expect(page.locator(".recharts-area")).toHaveCount(0);
  await expect(page.locator(".recharts-line").first()).toBeVisible();
  await windowOption(page, "7d").click();
  await expect.poll(() => page.evaluate(() => (window as any).analyticsProbe.reads.at(-1))).toBe("7d");
  await page.getByLabel("Auto refresh · 60s", { exact: true }).check();
  await expect(page.getByText("Your dashboard preferences are saved.")).toBeVisible();
  await page.reload();
  await expect(windowOption(page, "7d")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Auto refresh · 60s", { exact: true })).toBeChecked();
  await expect(page.getByRole("region", { name: "Profile icon shapes" })).toHaveCount(0);
  await expect(page.locator(".recharts-line").first()).toBeVisible();
});

test("collection settings are separate from visuals and drafts survive refreshes", async ({ page }) => {
  await openDashboard(page);
  await page.getByText("Instance data collection", { exact: true }).click();
  await page.getByLabel("Coarse connection regions", { exact: false }).uncheck();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByLabel("Coarse connection regions", { exact: false })).not.toBeChecked();
  await page.getByLabel("History retention").selectOption("30");
  await page.getByRole("button", { name: "Save collection settings", exact: true }).click();
  await expect(page.getByText("Instance collection settings are saved.")).toBeVisible();
  expect(await page.evaluate(() => (window as any).analyticsProbe.preferenceSaves)).toEqual([]);
  await expect(page.getByRole("region", { name: "Connection regions" })).toBeVisible();
  await page.reload();
  await page.getByText("Instance data collection", { exact: true }).click();
  await expect(page.getByLabel("History retention")).toHaveValue("30");
  await expect(page.getByLabel("Coarse connection regions", { exact: false })).not.toBeChecked();
});

test("errors can be retried; failed preference saves do not hide widgets", async ({ page }) => {
  await openDashboard(page, "review&error");
  await expect(page.getByRole("alert")).toContainText("Could not refresh analytics");
  await page.evaluate(() => {
    (window as any).analyticsProbe.failRead = false;
  });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("region", { name: "CPU usage" })).toBeVisible();
  await page.evaluate(() => {
    (window as any).analyticsProbe.failSave = true;
  });
  await page.getByText("Customize your dashboard", { exact: true }).click();
  await page.getByRole("switch", { name: "CPU usage", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not save changes");
  await expect(page.getByRole("region", { name: "CPU usage" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "CPU usage", exact: true })).toBeChecked();
});

test("new instances show honest empty history and current inventory on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDashboard(page, "review&empty");
  await expect(page.getByText("Collection paused", { exact: true })).toBeVisible();
  await expect(page.getByText(/Your history starts here/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Community activity" })).toContainText("No samples in this period");
  await expect(page.getByRole("region", { name: "Server details" })).toContainText("No server samples available");
  await expect(page.getByText("240", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("non-admins never request analytics", async ({ page }) => {
  await openDashboard(page, "");
  await expect(page.getByRole("status")).toHaveText("Only instance administrators can view analytics.");
  expect(await page.evaluate(() => (window as any).analyticsProbe.reads)).toEqual([]);
  await expect(page.getByRole("heading", { name: "Analytics", exact: true })).toHaveCount(0);
});

test("a delayed refresh cannot overwrite a newly selected range or saved layout", async ({ page }) => {
  await openDashboard(page);
  await expect(page.getByRole("region", { name: "Community activity" })).toBeVisible();
  await page.evaluate(() => {
    (window as any).analyticsProbe.holdRead = true;
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await windowOption(page, "30d").click();
  await expect.poll(() => page.evaluate(() => (window as any).analyticsProbe.reads.at(-1))).toBe("30d");
  await page.getByText("Customize your dashboard", { exact: true }).click();
  await page.getByRole("switch", { name: "Profile icon shapes", exact: true }).uncheck();
  await page.evaluate(() => (window as any).analyticsProbe.releaseRead());
  await expect(windowOption(page, "30d")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Profile icon shapes" })).toHaveCount(0);
  await expect(page.getByText(/60-minute buckets/)).toBeVisible();
  await expect(page.getByText(/visible charts still show/)).toHaveCount(0);
});

test("a custom window loads on its own and reset returns to the saved preset", async ({ page }) => {
  await openDashboard(page);
  await windowOption(page, "Custom").click();
  await expect(windowOption(page, "Custom")).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("From", { exact: true }).fill("2026-11-10T13:00");
  await page.getByLabel("To", { exact: true }).fill("2026-11-10T13:10");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).analyticsProbe.reads.at(-1)))
    .toEqual({ start: new Date("2026-11-10T13:00").getTime(), end: new Date("2026-11-10T13:10").getTime() });
  // a window of its own is not saved as the admin's preference
  expect(await page.evaluate(() => (window as any).analyticsProbe.preferenceSaves)).toEqual([]);
  await page.getByRole("button", { name: /Reset to last 24 hours/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).analyticsProbe.reads.at(-1))).toBe("24h");
  await expect(windowOption(page, "24h")).toHaveAttribute("aria-pressed", "true");
});

test("dragging across a chart zooms every chart into that stretch", async ({ page }) => {
  await openDashboard(page);
  const chart = page.getByRole("region", { name: "Community activity" }).locator(".recharts-surface").first();
  await chart.scrollIntoViewIfNeeded();
  const box = (await chart.boundingBox())!;
  const y = box.y + box.height / 3;
  await page.mouse.move(box.x + box.width * 0.4, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => typeof (window as any).analyticsProbe.reads.at(-1))).toBe("object");
  const zoomed = await page.evaluate(() => (window as any).analyticsProbe.reads.at(-1));
  expect(zoomed.end).toBeGreaterThan(zoomed.start);
  await expect(windowOption(page, "Custom")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Zoom out", exact: true })).toBeVisible();
});
