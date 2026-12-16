import { expect, openEarlyInTheDay, test, type Page } from "./test";

test.use({ viewport: { width: 1280, height: 960 }, timezoneId: "Australia/Perth" });
test.beforeEach(async ({ page }) => {
  await openEarlyInTheDay(page);
  await page.route("**/api/**", (route) => route.abort());
});

async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/calendar.html?cssPreferences&${query}`);
  await expect(page.getByRole("region", { name: "Calendar Club calendar" })).toBeVisible();
  await expect(page.getByLabel("2 new events", { exact: true })).toBeVisible();
  await expect(page.getByText("Loading events…", { exact: true })).toHaveCount(0);
}

async function day(page: Page) {
  await page.getByRole("button", { name: "Day", exact: true }).click();
  await expect(page.getByTestId("calendar-time-grid")).toBeVisible();
  await expect(page.getByText("Loading events…", { exact: true })).toHaveCount(0);
}

test("calendar opens without consuming badges; opening details consumes only that event", async ({ page }) => {
  await open(page);
  await page.screenshot({ path: "test-results/calendar-month.png" });
  await page.getByRole("button", { name: "Open server events" }).click();
  await expect(page.getByLabel("2 new events", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Morning gaming/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Bring your favourite game.");
  await expect(page.getByLabel("1 new events", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => [...(window as any).calendarFixture.seen])).toEqual([41]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Afternoon catch-up/ }).click();
  await expect(page.getByLabel("1 new events", { exact: true })).toHaveCount(0);
});

test("dragging a time range preselects start and end, then saves the event", async ({ page }) => {
  await open(page);
  await day(page);
  const slot = page.getByRole("button", { name: /Create event .* at 8:00 am/i });
  await slot.scrollIntoViewIfNeeded();
  const box = (await slot.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 3 * 24 + 8, { steps: 5 });
  await expect(page.getByTestId("calendar-drag-preview")).toBeVisible();
  await page.mouse.up();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel(/Start time/)).toHaveValue("08:00");
  await expect(dialog.getByLabel(/End time/)).toHaveValue("10:00");
  await dialog.getByLabel(/^Name/).fill("Drag-created session");
  await dialog.getByRole("button", { name: "Create event", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "create").length),
    )
    .toBe(1);
  const saved = await page.evaluate(
    () => (window as any).calendarFixture.calls.find((call: any) => call.method === "create").args[0],
  );
  expect(Date.parse(saved.endsAt) - Date.parse(saved.startsAt)).toBe(2 * 3600000);
  expect(saved.name).toBe("Drag-created session");
});

test("dragging an event end resizes it and dragging its body moves it", async ({ page }) => {
  await open(page);
  await day(page);
  const handle = page.getByTestId("calendar-resize-41");
  await handle.scrollIntoViewIfNeeded();
  const end = (await handle.boundingBox())!;
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2 + 48, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "update").length),
    )
    .toBe(1);
  let event = await page.evaluate(() => (window as any).calendarFixture.events()[0]);
  expect(Date.parse(event.endsAt) - Date.parse(event.startsAt)).toBe(2 * 3600000);
  const startBefore = Date.parse(event.startsAt);
  const body = page.getByTestId("calendar-time-event-41").getByRole("button", { name: /^Morning gaming,/ });
  const start = (await body.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + 10);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2, start.y + 58, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "update").length),
    )
    .toBe(2);
  event = await page.evaluate(() => (window as any).calendarFixture.events()[0]);
  expect(Date.parse(event.startsAt) - startBefore).toBe(3600000);
  expect(Date.parse(event.endsAt) - Date.parse(event.startsAt)).toBe(2 * 3600000);
  await page.screenshot({ path: "test-results/calendar-day.png" });
});

test("a failed resize preserves the saved duration and shows the error", async ({ page }) => {
  await open(page);
  await day(page);
  await page.evaluate(() => (window as any).calendarFixture.setFailure(true));
  const handle = page.getByTestId("calendar-resize-41");
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 48, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByText("Event update refused", { exact: true })).toBeVisible();
  const event = await page.evaluate(() => (window as any).calendarFixture.events()[0]);
  expect(Date.parse(event.endsAt) - Date.parse(event.startsAt)).toBe(3600000);
  await expect(page.getByTestId("calendar-drag-preview")).toHaveCount(0);
});

test("reconnecting restores pending reminders without replaying their notification", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).calendarFixture.setSocketConnected(false);
    (window as any).calendarFixture.remind("initial", true);
  });
  await expect(page.getByLabel("Calendar reminder", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).calendarFixture.setSocketConnected(true));
  await expect(page.getByLabel("Calendar reminder", { exact: true })).toBeVisible();
  const before = await page.evaluate(
    () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "pending").length,
  );
  await page.evaluate(() => (window as any).calendarFixture.setSocketConnected(false));
  await page.evaluate(() => (window as any).calendarFixture.setSocketConnected(true));
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "pending").length,
      ),
    )
    .toBeGreaterThan(before);
  expect(await page.evaluate(() => (window as any).calendarFixture.sounds.length)).toBe(1);
});

test("all-day events require a date and name without time fields", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Create event", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Name/).fill("All-day tournament");
  await dialog.getByLabel("All day", { exact: true }).check();
  await expect(dialog.getByLabel(/Start time/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Create event", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "create").length),
    )
    .toBe(1);
  const saved = await page.evaluate(
    () => (window as any).calendarFixture.calls.find((call: any) => call.method === "create").args[0],
  );
  expect(saved.allDay).toBe(true);
  expect(Date.parse(saved.endsAt) - Date.parse(saved.startsAt)).toBe(86400000);
  expect(saved.startsAt).toMatch(/T00:00:00.000Z$/);
});

test("view-only members can read events but cannot create, move, resize or delete", async ({ page }) => {
  await open(page, "readOnly");
  await expect(page.getByRole("button", { name: "Create event", exact: true })).toHaveCount(0);
  await day(page);
  await expect(page.getByTestId("calendar-resize-41")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Create event .* at 8:00 am/i })).toBeDisabled();
  await page.getByTestId("calendar-time-event-41").getByRole("button").click();
  await expect(page.getByRole("dialog")).toContainText("Morning gaming");
  await expect(page.getByRole("button", { name: "Edit event", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete event", exact: true })).toHaveCount(0);
});

test("an event that has started can be opened and deleted, but not edited, moved or resized", async ({ page }) => {
  await open(page, "startedEvent");
  await day(page);
  // the one still to come keeps its handle; the one under way has none
  await expect(page.getByTestId("calendar-resize-42")).toBeVisible();
  await expect(page.getByTestId("calendar-resize-41")).toHaveCount(0);
  const body = page.getByTestId("calendar-time-event-41").getByRole("button", { name: /^Morning gaming,/ });
  await body.scrollIntoViewIfNeeded();
  const box = (await body.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 58, { steps: 4 });
  await expect(page.getByTestId("calendar-drag-preview")).toHaveCount(0);
  // nothing was dragged, so letting go opens it like a click
  await page.mouse.up();
  const dialog = page.getByTestId("calendar-event-details");
  await expect(dialog).toContainText("Morning gaming");
  await expect(dialog.getByRole("button", { name: "Edit event", exact: true })).toHaveCount(0);
  await expect(dialog).toContainText("This event has already started, so it can only be deleted, not changed.");
  await dialog.getByRole("button", { name: "Delete event", exact: true }).click();
  await dialog.getByRole("button", { name: "Confirm delete", exact: true }).click();
  await expect(page.getByTestId("calendar-time-event-41")).toHaveCount(0);
  const calls = await page.evaluate(() => (window as any).calendarFixture.calls.map((call: any) => call.method));
  expect(calls).toContain("remove");
  expect(calls).not.toContain("update");
  // an event still to come is edited as before
  await page
    .getByTestId("calendar-time-event-42")
    .getByRole("button", { name: /^Afternoon catch-up,/ })
    .click();
  await expect(dialog.getByRole("button", { name: "Edit event", exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("can only be deleted");
});

test("private reminders snooze, return once at five minutes and dismiss across devices", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).calendarFixture.remind());
  const card = page.getByLabel("Calendar reminder", { exact: true });
  await expect(card).toContainText("@owner");
  await expect(card).toContainText("15 minutes");
  await card.getByRole("button", { name: "Snooze until 5 min before" }).click();
  await expect(card).toHaveCount(0);
  await page.evaluate(() => (window as any).calendarFixture.remind("snoozed"));
  await expect(card).toContainText("5 minutes");
  await expect(card.getByRole("button", { name: "Snooze until 5 min before" })).toHaveCount(0);
  await page.evaluate(() => (window as any).calendarFixture.clearReminders());
  await expect(card).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).calendarFixture.sounds.length)).toBe(2);
});

test("a new invitation alerts only on the server's word: a popup here, a desktop notification in the background", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const shown: unknown[] = [];
    class FakeNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: (() => void) | null = null;
      closed = false;
      constructor(
        public title: string,
        public options: { body?: string; tag?: string },
      ) {
        shown.push(this);
      }
      close() {
        this.closed = true;
      }
      addEventListener() {}
    }
    (window as any).Notification = FakeNotification;
    (window as any).shownNotifications = shown;
  });
  await page.goto("/tests/regression/calendar.html?cssPreferences&desktopNotifications");
  await expect(page.getByRole("region", { name: "Calendar Club calendar" })).toBeVisible();
  const sounds = () => page.evaluate(() => (window as any).calendarFixture.sounds.length);
  const notifications = () =>
    page.evaluate(() =>
      (window as any).shownNotifications.map((shown: any) => [shown.title, shown.options.body, shown.closed]),
    );
  const popup = page.getByText("friend invited you to Morning gaming", { exact: true });

  // Do Not Disturb, a muted server or a muted inviter: the server sends it without the word, and it only joins the inbox
  await page.evaluate(() => (window as any).calendarFixture.invite(false));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  await expect(popup).toHaveCount(0);
  expect(await sounds()).toBe(0);
  expect(await notifications()).toEqual([]);

  await page.evaluate(() => (window as any).calendarFixture.invite());
  await expect(popup).toBeVisible();
  expect(await sounds()).toBe(1);
  // the window has focus, so the popup is enough
  expect(await notifications()).toEqual([]);
  await page.getByRole("button", { name: "View event", exact: true }).click();
  await expect(page.getByTestId("calendar-event-details")).toContainText("Bring your favourite game.");
  expect(
    await page.evaluate(() =>
      (window as any).calendarFixture.calls
        .filter((call: any) => call.method === "invitationRead")
        .map((call: any) => call.args[0]),
    ),
  ).toEqual([801]);
  await page.keyboard.press("Escape");

  // in the background it is a desktop notification instead, taken down once answered on another device
  await page.evaluate(() => {
    document.hasFocus = () => false;
    (window as any).calendarFixture.invite(true, 802);
  });
  await expect.poll(notifications).toHaveLength(1);
  const [[title, body, closed]] = await notifications();
  expect(title).toBe("Calendar Club · Event invitation");
  expect(body).toMatch(/^friend invited you to Morning gaming · /);
  expect(closed).toBe(false);
  expect(await sounds()).toBe(2);
  await page.evaluate(() => (window as any).calendarFixture.answerElsewhere(802));
  await expect.poll(async () => (await notifications())[0][2]).toBe(true);
  expect(await sounds()).toBe(2);
});

test("reminder preferences persist and disabling calendars removes their entry", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Notification settings", exact: true }).click();
  await page.getByLabel("Remind me", { exact: true }).fill("30");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).calendarFixture.calls.filter((call: any) => call.method === "preferences").at(-1)?.args[0]
            .calendarReminderMinutes,
      ),
    )
    .toBe(30);
  await page.getByRole("switch", { name: "Calendar reminders", exact: true }).uncheck();
  await page.evaluate(() => (window as any).calendarFixture.remind());
  await expect(page.getByLabel("Calendar reminder", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Disable calendar" }).click();
  await expect(page.getByRole("button", { name: "Open server events" })).toHaveCount(0);
});

test("an old reminder response cannot unlock a newer action after reminders are toggled", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Notification settings", exact: true }).click();
  await page.evaluate(() => {
    (window as any).calendarFixture.holdActions();
    (window as any).calendarFixture.remind();
  });
  const card = page.getByLabel("Calendar reminder", { exact: true });
  await card.getByRole("button", { name: "Snooze until 5 min before" }).click();
  const enabled = page.getByRole("switch", { name: "Calendar reminders", exact: true });
  await enabled.uncheck();
  await expect(card).toHaveCount(0);
  await enabled.check();
  await page.evaluate(() => (window as any).calendarFixture.remind("initial", false, 10));
  await card.getByRole("button", { name: "Dismiss reminder" }).click();
  await expect(card.getByRole("button", { name: "Dismiss reminder" })).toBeDisabled();
  await page.evaluate(() => (window as any).calendarFixture.releaseAction("snooze"));
  await expect(card.getByRole("button", { name: "Dismiss reminder" })).toBeDisabled();
  await page.evaluate(() => (window as any).calendarFixture.releaseAction("dismiss"));
  await expect(card).toHaveCount(0);
});
