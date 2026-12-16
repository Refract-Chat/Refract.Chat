import { expect, openEarlyInTheDay, test } from "./test";

test.use({ viewport: { width: 1280, height: 900 }, timezoneId: "Australia/Perth" });
test.beforeEach(async ({ page }) => {
  await openEarlyInTheDay(page);
  await page.route("**/api/**", (route) => route.abort());
  await page.route(/https:\/\/(?:[abc]\.)?tile\.openstreetmap\.org\//, (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNRsAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
});

test("a typical event with banner, location and attendees fits without a detail scrollbar", async ({ page }) => {
  await page.goto("/tests/regression/calendar.html?cssPreferences&richEvent");
  await page.getByRole("button", { name: /Morning gaming/ }).click();
  const dialog = page.getByTestId("calendar-event-details");
  const body = page.getByTestId("calendar-detail-body");
  await expect(dialog.getByAltText("Event banner", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("application", { name: /Map showing a pin/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Edit event", exact: true })).toBeVisible();
  await expect(dialog.getByLabel("owner: Accepted", { exact: true })).toHaveAttribute("data-response", "accepted");
  await expect(dialog.getByLabel("friend: Not responded", { exact: true })).toHaveAttribute("data-response", "pending");
  await expect(dialog.getByLabel("outsider: Not attending", { exact: true })).toHaveAttribute(
    "data-response",
    "declined",
  );
  await expect(dialog.getByLabel("teammate: Tentative", { exact: true })).toHaveAttribute("data-response", "tentative");
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
  expect(await body.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  expect((await dialog.getByAltText("Event banner", { exact: true }).boundingBox())!.height).toBeLessThanOrEqual(156);
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
  await page.screenshot({ path: "test-results/calendar-details-desktop.png" });
});

test("hovering an attendee says who they are, and someone from another instance is marked with the globe", async ({
  page,
}) => {
  await page.goto("/tests/regression/calendar.html?cssPreferences&richEvent&federatedTeammate");
  await page.getByRole("button", { name: /Morning gaming/ }).click();
  const dialog = page.getByTestId("calendar-event-details");
  // shown by the name they chose; the hover text and the accessible name carry their address
  const federated = dialog.getByLabel("Teammate (teammate@remote.example): Tentative", { exact: true });
  await expect(federated).toHaveText("@Teammate");
  await expect(federated).toHaveAttribute("title", "Teammate (teammate@remote.example): Tentative");
  await expect(federated.locator("svg")).toHaveCount(1);
  // one of ours: their handle on hover, no globe, and the accessible name as it was
  const local = dialog.getByLabel("owner: Accepted", { exact: true });
  await expect(local).toHaveAttribute("title", "owner (@owner): Accepted");
  await expect(local.locator("svg")).toHaveCount(0);
});

test("long event details scroll on a small screen while editing actions remain visible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto("/tests/regression/calendar.html?cssPreferences&longEvent");
  await page.getByRole("button", { name: /Morning gaming/ }).click();
  const dialog = page.getByTestId("calendar-event-details");
  const body = page.getByTestId("calendar-detail-body");
  await expect(dialog.getByRole("button", { name: "Edit event", exact: true })).toBeVisible();
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
  expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(dialog.getByRole("application", { name: /Map showing a pin/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Edit event", exact: true })).toBeVisible();
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(640);
  await page.screenshot({ path: "test-results/calendar-details-mobile.png" });
});

for (const membershipOnly of [false, true]) {
  test(`member removal via ${membershipOnly ? "membership event only" : "calendar update"} refreshes details while preserving other attendees and events`, async ({
    page,
  }) => {
    await page.goto("/tests/regression/calendar.html?cssPreferences&richEvent");
    await page.getByRole("button", { name: /Morning gaming/ }).click();
    const dialog = page.getByTestId("calendar-event-details");
    await expect(dialog.getByLabel("friend: Not responded", { exact: true })).toBeVisible();
    const listLoads = await page.evaluate(
      () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "list").length,
    );

    await page.evaluate(
      (membershipOnly) => (window as any).calendarFixture.removeMemberFromEvents(2, membershipOnly),
      membershipOnly,
    );

    await expect(dialog.getByLabel("owner: Accepted", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("outsider: Not attending", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("teammate: Tentative", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("friend: Not responded", { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("heading", { name: "Morning gaming", exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "list").length),
      )
      .toBeGreaterThan(listLoads);

    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("button", { name: /Morning gaming/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Afternoon catch-up/ })).toBeVisible();
    await page.getByRole("button", { name: /Morning gaming/ }).click();
    await expect(dialog.getByLabel("owner: Accepted", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("friend: Not responded", { exact: true })).toHaveCount(0);
    await expect(dialog.locator("[data-response]")).toHaveCount(3);
  });
}

test("own membership departure clears its calendar badge and ignores an earlier unread response", async ({ page }) => {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await expect(page.getByLabel("2 new events", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).calendarFixture.holdUnreadSnapshot());
  await expect.poll(() => page.evaluate(() => (window as any).calendarFixture.pendingUnreadSnapshots())).toBe(1);
  await page.evaluate(() => (window as any).calendarFixture.removeMemberFromEvents(1, true));
  await expect(page.getByLabel("2 new events", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).calendarFixture.releaseUnreadSnapshot());
  await expect(page.getByLabel("2 new events", { exact: true })).toHaveCount(0);
  const state = await page.evaluate(() => (window as any).calendarFixture.calendarState());
  expect(state.count).toBe(0);
  expect(state.eventIds).toEqual([]);
  expect(state.loaded).toBe(false);
});
