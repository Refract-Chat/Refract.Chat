import { expect, openEarlyInTheDay, test, type Page } from "./test";

test.use({ viewport: { width: 1280, height: 960 }, timezoneId: "Australia/Perth" });
test.beforeEach(async ({ page }) => {
  await openEarlyInTheDay(page);
  await page.route("**/api/**", (route) => route.abort());
});

async function open(page: Page) {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await expect(page.getByRole("region", { name: "Calendar Club calendar" })).toBeVisible();
  await page.getByRole("button", { name: "Create event", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create event", exact: true });
  await dialog.getByLabel(/^Name/).fill("Channel attendees");
  await dialog.getByLabel("All day", { exact: true }).check();
  return dialog;
}

test("attendees appear after choosing a channel and searchable options include only its human members", async ({
  page,
}) => {
  const dialog = await open(page);
  await expect(dialog.getByRole("combobox", { name: "Attendees", exact: true })).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "Channel", exact: true }).selectOption("10");
  const lookup = dialog.getByRole("combobox", { name: "Attendees", exact: true });
  await expect(lookup).toBeEnabled();
  await lookup.click();
  await expect(dialog.getByRole("option", { name: "@owner", exact: true })).toBeVisible();
  await expect(dialog.getByRole("option", { name: "@friend", exact: true })).toBeVisible();
  await expect(dialog.getByRole("option", { name: "@outsider", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("option", { name: "@teammate", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("option", { name: "@helperbot", exact: true })).toHaveCount(0);
  await expect(dialog.locator('input[type="checkbox"]')).toHaveCount(1); // All day only, never a member checklist.
  await lookup.fill("fri");
  await expect(dialog.getByRole("option", { name: "@owner", exact: true })).toHaveCount(0);
  await dialog.getByRole("option", { name: "@friend", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Remove friend", exact: true })).toBeVisible();
  await lookup.fill("own");
  await lookup.press("ArrowDown");
  await lookup.press("Enter");
  await expect(dialog.getByRole("button", { name: "Remove owner", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Create event", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "create").length),
    )
    .toBe(1);
  const saved = await page.evaluate(
    () => (window as any).calendarFixture.calls.find((call: any) => call.method === "create").args[0],
  );
  expect(saved.channelId).toBe(10);
  expect([...saved.attendeeIds].sort()).toEqual([1, 2]);
});

test("switching channels prunes unavailable attendees and clearing the channel hides and clears the selection", async ({
  page,
}) => {
  const dialog = await open(page);
  const channel = dialog.getByRole("combobox", { name: "Channel", exact: true });
  await channel.selectOption("10");
  const lookup = dialog.getByRole("combobox", { name: "Attendees", exact: true });
  await lookup.fill("friend");
  await dialog.getByRole("option", { name: "@friend", exact: true }).click();
  await lookup.fill("owner");
  await dialog.getByRole("option", { name: "@owner", exact: true }).click();
  await channel.selectOption("20");
  await expect(lookup).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "Remove friend", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Remove owner", exact: true })).toBeVisible();
  await lookup.fill("team");
  await dialog.getByRole("option", { name: "@teammate", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Remove teammate", exact: true })).toBeVisible();
  await channel.selectOption("");
  await expect(lookup).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Remove (friend|owner|teammate)/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Create event", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "create").length),
    )
    .toBe(1);
  const saved = await page.evaluate(
    () => (window as any).calendarFixture.calls.find((call: any) => call.method === "create").args[0],
  );
  expect(saved.channelId).toBeNull();
  expect(saved.attendeeIds).toEqual([]);
});

test("a delayed member response from the previous channel cannot replace the current options or choices", async ({
  page,
}) => {
  const dialog = await open(page);
  await page.evaluate(() => (window as any).calendarFixture.holdMembers(10));
  const channel = dialog.getByRole("combobox", { name: "Channel", exact: true });
  const lookup = dialog.getByRole("combobox", { name: "Attendees", exact: true });
  await channel.selectOption("10");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).calendarFixture.calls.filter(
            (call: any) => call.method === "channelMembers" && call.args[0] === 10,
          ).length,
      ),
    )
    .toBe(1);
  await expect(dialog.getByRole("button", { name: "Create event", exact: true })).toBeDisabled();
  await channel.selectOption("20");
  await expect(lookup).toBeEnabled();
  await lookup.fill("team");
  await dialog.getByRole("option", { name: "@teammate", exact: true }).click();
  await page.evaluate(() => (window as any).calendarFixture.releaseMembers(10));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).calendarFixture.calls.filter(
            (call: any) => call.method === "channelMembersResolved" && call.args[0] === 10,
          ).length,
      ),
    )
    .toBe(1);
  await expect(dialog.getByRole("button", { name: "Remove teammate", exact: true })).toBeVisible();
  await lookup.fill("friend");
  await expect(dialog.getByRole("option", { name: "@friend", exact: true })).toHaveCount(0);
  await lookup.fill("owner");
  await expect(dialog.getByRole("option", { name: "@owner", exact: true })).toBeVisible();
});

test("a failed channel lookup blocks saving until a successful retry", async ({ page }) => {
  const dialog = await open(page);
  await page.evaluate(() => (window as any).calendarFixture.failMembers(10, true));
  await dialog.getByRole("combobox", { name: "Channel", exact: true }).selectOption("10");
  await expect(dialog.getByRole("button", { name: "Retry members", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Create event", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("combobox", { name: "Attendees", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).calendarFixture.failMembers(10, false));
  await dialog.getByRole("button", { name: "Retry members", exact: true }).click();
  const lookup = dialog.getByRole("combobox", { name: "Attendees", exact: true });
  await expect(lookup).toBeEnabled();
  await lookup.fill("friend");
  await dialog.getByRole("option", { name: "@friend", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Create event", exact: true })).toBeEnabled();
});

test("editing an event with a hidden channel preserves its existing attendees when the channel is untouched", async ({
  page,
}) => {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await page.getByRole("button", { name: /Morning gaming/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Edit event", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit event", exact: true });
  await expect(dialog.getByRole("combobox", { name: "Attendees", exact: true })).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "Description", exact: true }).fill("Updated description only");
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "update").length),
    )
    .toBe(1);
  const saved = await page.evaluate(
    () => (window as any).calendarFixture.calls.find((call: any) => call.method === "update").args[1],
  );
  expect(saved.channelId).toBeUndefined();
  expect(saved.attendeeIds).toBeUndefined();
  expect((await page.evaluate(() => (window as any).calendarFixture.events()[0])).attendeeIds).toEqual([1, 2]);
});
