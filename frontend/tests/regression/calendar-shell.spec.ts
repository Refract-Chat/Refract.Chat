import { expect, test, type Page } from "./test";

const primary = (page: Page) => page.getByRole("region", { name: "Main conversation", exact: true });
const secondary = (page: Page) => page.getByRole("region", { name: "Second conversation", exact: true });

async function openServer(page: Page, calendar = true) {
  await page.goto(`/tests/regression/shell.html?voice&review${calendar ? "&calendar" : ""}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await expect(primary(page).getByText("Message 1000", { exact: true })).toBeVisible();
}

test("Events sits above server channels and badges clear only after opening event details", async ({ page }) => {
  await openServer(page);
  const events = page.getByRole("button", { name: "Open server events", exact: true });
  const general = page.locator("#shell-channels button.shell-channel").filter({ hasText: "general" });
  expect((await events.boundingBox())!.y).toBeLessThan((await general.boundingBox())!.y);
  await expect(events.getByLabel("1 new events")).toBeVisible();
  await events.click();
  await expect(primary(page).getByRole("region", { name: "Sound & Signal calendar" })).toBeVisible();
  await expect(events.getByLabel("1 new events")).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.calendarSeen)).toEqual([]);
  await primary(page).locator(".calendar-event").filter({ hasText: "Raid planning" }).click();
  await expect(page.getByRole("dialog", { name: "Raid planning" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.calendarSeen)).toEqual([901]);
  await expect(events.getByLabel("1 new events")).toHaveCount(0);
});

test("a disabled server calendar has no Events entry", async ({ page }) => {
  await openServer(page, false);
  await expect(page.getByRole("button", { name: "Open server events", exact: true })).toHaveCount(0);
});

test("a reminder can reopen the same event after its detail dialog was closed", async ({ page }) => {
  await openServer(page);
  const openReminder = () =>
    page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("refract:open-calendar", { detail: { serverId: 1, eventId: 901 } })),
    );
  await openReminder();
  const dialog = page.getByRole("dialog", { name: "Raid planning" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await openReminder();
  await expect(dialog).toBeVisible();
});

test("calendar and its linked channel replace only the active secondary pane, preserving the main draft", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openServer(page);
  const draft = primary(page).locator('[contenteditable="true"]');
  await draft.fill("Keep this main draft");
  await draft.evaluate((element) => {
    (window as any).calendarOriginalComposer = element;
  });
  await page.getByRole("button", { name: "Split view", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Open in split view" })
    .getByRole("button", { name: /Weekend crew/ })
    .click();
  await expect(secondary(page).getByText("Message 3200", { exact: true })).toBeVisible();
  await secondary(page).locator('[contenteditable="true"]').click();
  await page.getByRole("button", { name: "Open server events", exact: true }).click();
  await expect(secondary(page).getByRole("region", { name: "Sound & Signal calendar" })).toBeVisible();
  await expect(draft).toHaveText("Keep this main draft");
  expect(await draft.evaluate((element) => element === (window as any).calendarOriginalComposer)).toBe(true);
  await secondary(page).locator(".calendar-event").filter({ hasText: "Raid planning" }).click();
  await page
    .getByRole("dialog", { name: "Raid planning" })
    .getByRole("button", { name: "general", exact: true })
    .click();
  await expect(secondary(page).getByText("Message 1000", { exact: true })).toBeVisible();
  await expect(primary(page).getByText("Message 1000", { exact: true })).toBeVisible();
  await expect(draft).toHaveText("Keep this main draft");
  expect(await draft.evaluate((element) => element === (window as any).calendarOriginalComposer)).toBe(true);
  expect(errors).toEqual([]);
});
