import { expect, test, type Page } from "./test";

const warning = (page: Page) => page.getByRole("region", { name: "18+ channel warning" });
const accept = (page: Page) => warning(page).getByRole("button", { name: /I'm 18 or older/ });

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/nsfw-channel.html?nsfwChannels");
  await expect(page.getByTestId("ready")).toHaveText("true");
});

test("18+ channels fetch and mark messages read only after acceptance, and ask on every visit", async ({ page }) => {
  await expect(warning(page)).toBeVisible();
  await expect(page.getByText("Content of mature", { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const r = (window as any).nsfwRegression;
      return [r.historyCalls, r.readStateCalls, r.readCalls];
    }),
  ).toEqual([[], [], []]);
  await accept(page).click();
  await expect(page.getByText("Content of mature", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).nsfwRegression.readCalls)).toContainEqual([10, 1000]);
  await page.getByRole("button", { name: "Open mature", exact: true }).click();
  await expect(warning(page)).toBeVisible();
  await expect(page.getByText("Content of mature", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).nsfwRegression.writes)).toEqual([]);
  await warning(page).getByRole("button", { name: "Go back" }).click();
  await expect(warning(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Open public", exact: true }).click();
  await expect(page.getByText("Content of public", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open mature", exact: true }).click();
  await expect(warning(page)).toBeVisible();
  await accept(page).click();
  await expect(page.getByText("Content of mature", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open second mature", exact: true }).click();
  await expect(warning(page)).toBeVisible();
  expect(await page.evaluate(() => (window as any).nsfwRegression.historyCalls)).not.toContain(30);
});

test("Always show is saved by the real preference provider, survives reload, and can be switched off", async ({
  page,
}) => {
  await warning(page).getByRole("checkbox", { name: "Always show 18+ channels" }).check();
  await accept(page).click();
  await expect(page.getByText("Content of mature", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).nsfwRegression.writes.map((prefs: any) => prefs.alwaysShowNsfwChannels)),
    )
    .toEqual([true]);
  await page.getByRole("button", { name: "Open second mature", exact: true }).click();
  await expect(page.getByText("Content of second-mature", { exact: true })).toBeVisible();
  await expect(warning(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.getByText("Content of second-mature", { exact: true })).toBeVisible();
  await expect(warning(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Appearance settings", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Always show 18+ channels" });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(warning(page)).toBeVisible();
  await page.getByRole("button", { name: "Open mature", exact: true }).click();
  await expect(warning(page)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).nsfwRegression.writes.map((prefs: any) => prefs.alwaysShowNsfwChannels)),
    )
    .toEqual([false]);
});

test("a live NSFW flag change hides an open channel and requires acceptance", async ({ page }) => {
  await page.getByRole("button", { name: "Open public", exact: true }).click();
  await expect(page.getByText("Content of public", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).nsfwRegression.markNsfw(20, true));
  await expect(warning(page)).toBeVisible();
  await expect(page.getByText("Content of public", { exact: true })).toHaveCount(0);
  await accept(page).click();
  await expect(page.getByText("Content of public", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).nsfwRegression.markNsfw(20, false));
  await expect(warning(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Open public", exact: true }).click();
  await expect(page.getByText("Content of public", { exact: true })).toBeVisible();
});

test("opening an 18+ channel in split view requires its own consent before loading history", async ({ page }) => {
  await page.getByRole("button", { name: "Open public", exact: true }).click();
  await expect(page.getByText("Content of public", { exact: true })).toBeVisible();
  await page.locator('.shell-channel[data-channel-id="10"]').click({ modifiers: ["Shift"] });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(secondary.getByRole("region", { name: "18+ channel warning" })).toBeVisible();
  await expect(secondary.getByText("Content of mature", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).nsfwRegression.historyCalls)).not.toContain(10);
  await secondary.getByRole("button", { name: /I'm 18 or older/ }).click();
  await expect(secondary.getByText("Content of mature", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Main conversation", exact: true })
      .getByText("Content of public", { exact: true }),
  ).toBeVisible();
});
