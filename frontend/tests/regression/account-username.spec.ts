import { expect, test, type Page } from "./test";

// Settings is in the profile menu, not the dock
const openSettings = async (page: Page) => {
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
};

const openAccount = async (page: Page) => {
  await page.goto("/tests/regression/shell.html?ownUsername");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await openSettings(page);
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  return dialog;
};

test("Account saves a trimmed username beside the password controls and refreshes the account", async ({ page }) => {
  const dialog = await openAccount(page);
  const input = dialog.getByRole("textbox", { name: "Username", exact: true });
  const save = dialog.getByRole("button", { name: "Save username", exact: true });
  await expect(dialog.getByRole("button", { name: "change password", exact: true })).toBeVisible();
  await expect(input).toHaveValue("owner");
  await expect(save).toBeDisabled();
  await input.fill("  new-owner  ");
  await save.click();
  await expect(input).toHaveValue("new-owner");
  await expect(dialog.getByText("@new-owner", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  expect(await page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([
    { username: "new-owner" },
  ]);
  expect(await page.evaluate(() => (window as any).shellHarness.ownUsername.refreshes())).toBe(1);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await openSettings(page);
  await expect(dialog.getByRole("textbox", { name: "Username", exact: true })).toHaveValue("new-owner");
});

test("blank or unchanged usernames are blocked and server errors leave the draft available to retry", async ({
  page,
}) => {
  const dialog = await openAccount(page);
  const input = dialog.getByRole("textbox", { name: "Username", exact: true });
  const save = dialog.getByRole("button", { name: "Save username", exact: true });
  await expect(input).toHaveAttribute("maxlength", "255");
  await input.fill("   ");
  await expect(save).toBeDisabled();
  await input.fill(" owner ");
  await expect(save).toBeDisabled();
  expect(await page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([]);
  await input.fill("new-owner");
  await page.evaluate(() =>
    (window as any).shellHarness.ownUsername.failNext("Your username could not be saved. Try again."),
  );
  await save.click();
  await expect(dialog.getByRole("alert")).toHaveText("Your username could not be saved. Try again.");
  await expect(input).toHaveValue("new-owner");
  await expect(dialog.getByText("@owner", { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByText("@new-owner", { exact: true })).toBeVisible();
});
