import { expect, test, type Page } from "./test";

test.use({ viewport: { width: 1280, height: 600 }, timezoneId: "Australia/Perth" });

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
});

async function open(page: Page, range: "Day" | "Week" = "Week") {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await expect(page.getByRole("region", { name: "Calendar Club calendar" })).toBeVisible();
  await page.getByRole("button", { name: range, exact: true }).click();
  await expect(page.locator(".calendar-scroll")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("calendar-time-grid")).toBeVisible();
}

async function expectAlignedColumns(page: Page, days: number) {
  await expect(page.locator(".calendar-time-header > strong")).toHaveCount(days);
  await expect(page.locator(".calendar-all-day > div")).toHaveCount(days);
  await expect(page.locator(".calendar-time-day")).toHaveCount(days);
  const errors = await page.getByTestId("calendar-time-grid").evaluate((element) => {
    const bounds = (selector: string) =>
      Array.from(element.querySelectorAll(selector), (column) => column.getBoundingClientRect());
    const headers = bounds(".calendar-time-header > strong");
    const allDay = bounds(".calendar-all-day > div");
    return bounds(".calendar-time-day").flatMap((column, index) => [
      Math.abs(column.left - headers[index].left),
      Math.abs(column.right - headers[index].right),
      Math.abs(column.left - allDay[index].left),
      Math.abs(column.right - allDay[index].right),
    ]);
  });
  expect(Math.max(...errors)).toBeLessThanOrEqual(1);
}

async function overflowingCalendars(page: Page, axis: "x" | "y") {
  return page.locator(".server-calendar").evaluate((element, axis) => {
    const nodes = [element, ...element.querySelectorAll("*")];
    return nodes
      .filter((node) => {
        const style = getComputedStyle(node);
        return axis === "y"
          ? /^(auto|scroll)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1
          : /^(auto|scroll)$/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
      })
      .map((node) => node.className);
  }, axis);
}

async function expectContained(page: Page) {
  const overflow = await page.locator("main, .calendar-scroll").evaluateAll((elements) =>
    elements.map((element) => ({
      x: element.scrollWidth - element.clientWidth,
      y: element.scrollHeight - element.clientHeight,
    })),
  );
  for (const size of overflow) {
    expect(size.x).toBeLessThanOrEqual(1);
    expect(size.y).toBeLessThanOrEqual(1);
  }
  const documentOverflow = await page.evaluate(() => ({
    x: document.documentElement.scrollWidth - innerWidth,
    y: document.documentElement.scrollHeight - innerHeight,
  }));
  expect(documentOverflow.x).toBeLessThanOrEqual(1);
  expect(documentOverflow.y).toBeLessThanOrEqual(1);
}

for (const range of ["Day", "Week"] as const) {
  test(`${range.toLowerCase()} columns align across a native scrollbar and use one vertical viewport`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await open(page, range);
    // Reserve a real native gutter even in headless runs. This catches widths
    // that align with overlay scrollbars but drift on desktop Windows/Linux.
    await page.addStyleTag({ content: ".calendar-time-scroll { scrollbar-gutter: stable; }" });
    const scroll = page.locator(".calendar-time-scroll");
    expect(
      await scroll.evaluate((element) => element.getBoundingClientRect().width - element.clientWidth),
    ).toBeGreaterThan(0);
    expect(await overflowingCalendars(page, "y")).toEqual(["calendar-time-scroll"]);
    expect(await overflowingCalendars(page, "x")).toEqual([]);
    await expectContained(page);
    await expectAlignedColumns(page, range === "Week" ? 7 : 1);
    if (range === "Week") await page.screenshot({ path: "test-results/calendar-week-layout.png" });
    const headerTop = (await page.locator(".calendar-time-header").boundingBox())!.y;
    await scroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect((await page.locator(".calendar-time-header").boundingBox())!.y).toBeCloseTo(headerTop, 0);
    await expectAlignedColumns(page, range === "Week" ? 7 : 1);
    await expect(page.locator(".calendar-time-day").first().locator(".calendar-time-slot").last()).toBeInViewport();
    await expect(page.locator(".calendar-grid-hint")).toBeInViewport();
  });
}

test("a narrow week scrolls horizontally as one aligned calendar without page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 650 });
  await open(page);
  expect(await overflowingCalendars(page, "x")).toEqual(["calendar-time-scroll"]);
  expect(await overflowingCalendars(page, "y")).toEqual(["calendar-time-scroll"]);
  await expectContained(page);
  await expectAlignedColumns(page, 7);
  const firstHeaderLeft = (await page.locator(".calendar-time-header > strong").first().boundingBox())!.x;
  await page.locator(".calendar-time-scroll").evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    element.scrollTop = 600;
  });
  expect((await page.locator(".calendar-time-header > strong").first().boundingBox())!.x).toBeLessThan(firstHeaderLeft);
  await expectAlignedColumns(page, 7);
  await expect(page.locator(".calendar-time-header > strong").last()).toBeInViewport();
  await expectContained(page);
});

test("a tall calendar shows every hour without scrollbars and adapts when its pane shrinks", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1800 });
  await open(page);
  expect(await overflowingCalendars(page, "x")).toEqual([]);
  expect(await overflowingCalendars(page, "y")).toEqual([]);
  await expectContained(page);
  await expectAlignedColumns(page, 7);
  const slots = page.locator(".calendar-time-day").first().locator(".calendar-time-slot");
  await expect(slots.first()).toBeInViewport();
  await expect(slots.last()).toBeInViewport();
  // A pane can be short even on a tall screen, for example in split view.
  await page.locator("main").evaluate((element) => {
    element.style.height = "450px";
    element.style.alignSelf = "flex-start";
  });
  expect(await overflowingCalendars(page, "y")).toEqual(["calendar-time-scroll"]);
  expect(await overflowingCalendars(page, "x")).toEqual([]);
  await expectContained(page);
  await expectAlignedColumns(page, 7);
});

test("date navigation and changing calendar ranges keep the day headings aligned", async ({ page }) => {
  await open(page);
  const initialHeading = await page.locator(".calendar-time-header > strong").first().textContent();
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await expect(page.locator(".calendar-scroll")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".calendar-time-header > strong").first()).not.toHaveText(initialHeading!);
  await expectAlignedColumns(page, 7);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator(".calendar-time-header > strong").first()).toHaveText(initialHeading!);
  await page.getByRole("button", { name: "Day", exact: true }).click();
  await expectAlignedColumns(page, 1);
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page.locator(".calendar-grid-month")).toBeVisible();
  await expect(page.locator(".calendar-time-scroll")).toHaveCount(0);
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.locator(".calendar-scroll")).toHaveAttribute("aria-busy", "false");
  await expectAlignedColumns(page, 7);
  expect(await overflowingCalendars(page, "y")).toEqual(["calendar-time-scroll"]);
  await expectContained(page);
});

test("keyboard navigation brings an earlier time slot below the pinned heading", async ({ page }) => {
  await open(page, "Day");
  // Keep enough room for the pinned heading and three half-hour slots. The
  // browser's ordinary focus centering would otherwise hide the focused slot.
  await page.locator("main").evaluate((element) => {
    const viewport = element.querySelector(".calendar-time-scroll")!;
    const heading = element.querySelector(".calendar-time-heading")!;
    element.style.height = `${element.getBoundingClientRect().height - viewport.clientHeight + heading.getBoundingClientRect().height + 72}px`;
    element.style.alignSelf = "flex-start";
  });
  const heading = page.locator(".calendar-time-heading");
  await expect(heading).toHaveCSS("position", "sticky");
  const scroll = page.locator(".calendar-time-scroll");
  const slots = page.locator(".calendar-time-day .calendar-time-slot");
  const earlierSlot = slots.nth(8);
  const before = (await earlierSlot.boundingBox())!;
  expect(before.y + before.height).toBeLessThan((await scroll.boundingBox())!.y);
  await slots.nth(9).evaluate((element) => element.focus({ preventScroll: true }));
  await page.keyboard.press("Shift+Tab");
  await expect(earlierSlot).toBeFocused();
  const focused = (await earlierSlot.boundingBox())!;
  const pinned = (await heading.boundingBox())!;
  const viewport = (await scroll.boundingBox())!;
  expect(focused.y).toBeGreaterThanOrEqual(pinned.y + pinned.height - 1);
  expect(focused.y + focused.height).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
  await expectContained(page);
});

test("crowded all-day events scroll away so the time grid remains reachable", async ({ page }) => {
  await open(page, "Day");
  await page.evaluate(() => {
    const fixture = (window as any).calendarFixture;
    const events = fixture.events();
    const today = new Date(events[0].startsAt);
    const startsAt = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
    const endsAt = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString();
    for (let index = 0; index < 20; index++) {
      events.push({
        ...events[0],
        id: 1000 + index,
        name: `All-day item ${index + 1}`,
        allDay: true,
        startsAt,
        endsAt,
      });
    }
    fixture.deliver("server:calendar:updated", { serverId: 1, eventId: 1000, change: "created" });
  });
  const allDay = page.locator(".calendar-all-day .calendar-event");
  await expect(allDay).toHaveCount(20);
  await expect(page.locator(".calendar-scroll")).toHaveAttribute("aria-busy", "false");
  const scroll = page.locator(".calendar-time-scroll");
  const heading = page.locator(".calendar-time-heading");
  expect((await heading.boundingBox())!.height).toBeGreaterThan((await scroll.boundingBox())!.height);
  await scroll.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(allDay.first()).toBeInViewport();
  await allDay.last().scrollIntoViewIfNeeded();
  await expect(allDay.last()).toBeInViewport();
  await scroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const finalSlot = page.locator(".calendar-time-day .calendar-time-slot").last();
  await expect(finalSlot).toBeInViewport();
  const headerBounds = (await heading.boundingBox())!;
  expect(headerBounds.y + headerBounds.height).toBeLessThanOrEqual((await scroll.boundingBox())!.y + 1);
  expect(await overflowingCalendars(page, "y")).toEqual(["calendar-time-scroll"]);
  expect(await overflowingCalendars(page, "x")).toEqual([]);
  await expectAlignedColumns(page, 1);
  await expectContained(page);
  await finalSlot.click();
  await expect(page.getByRole("dialog").getByLabel(/Start time/)).toHaveValue("23:30");
});
