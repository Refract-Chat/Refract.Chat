import { expect, type Locator, type Page } from "./test";
import { clockTest as test } from "./clock";

const openAccount = async (page: Page, query: string) => {
  await page.goto(`/tests/regression/shell.html?${query}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  return dialog;
};

const startHolding = async (page: Page, button: Locator) => {
  // Finish the dialog's deferred autofocus before pressing, since a focus
  // change cancels an active hold. Hover also scrolls the button into view.
  await page.clock.runFor(100);
  await expect(button).toBeEnabled();
  await button.hover();
  await page.mouse.down();
};

// Check both sides of the five-second boundary, using the component's actual
// animation frames. A slow runner must not turn a short hold into a full one.
const holdToConfirm = async (page: Page, button: Locator) => {
  const before = (await deleteCalls(page)).length;
  await startHolding(page, button);
  await page.clock.runFor(4999);
  expect(await deleteCalls(page)).toHaveLength(before);
  await expect(page.getByText("Keep holding... 1", { exact: true })).toBeVisible();
  await page.clock.runFor(17);
  await expect.poll(() => deleteCalls(page)).toHaveLength(before + 1);
  await page.mouse.up();
};

const deleteCalls = (page: Page) => page.evaluate(() => (window as any).shellHarness.deleteAccount.calls);

test("the account can't be deleted while the user still owns servers", async ({ page }) => {
  const dialog = await openAccount(page, "ownUsername");
  await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("You own 2 servers.");
  await expect(dialog.getByRole("button", { name: "Hold to delete account", exact: true })).toBeDisabled();
  expect(await deleteCalls(page)).toEqual([]);
});

test("an email sign-in confirms deletion with its password, and a refused password keeps the account", async ({
  page,
}) => {
  const dialog = await openAccount(page, "ownUsername&otherOwner");
  await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
  const hold = dialog.getByRole("button", { name: "Hold to delete account", exact: true });
  await expect(hold).toBeDisabled();
  await dialog.getByLabel("Current password", { exact: true }).fill("wrong-password");
  await expect(hold).toBeEnabled();

  await page.evaluate(() => (window as any).shellHarness.deleteAccount.failNext("Your current password is incorrect."));
  await holdToConfirm(page, hold);
  await expect(dialog.getByRole("alert")).toHaveText("Your current password is incorrect.");
  await expect(dialog.getByRole("button", { name: "Hold to delete account", exact: true })).toBeEnabled();
  expect(await deleteCalls(page)).toEqual([{ currentPassword: "wrong-password" }]);

  await dialog.getByRole("button", { name: "Keep account", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Delete account", exact: true })).toBeVisible();
});

test("an OAuth-only account deletes without a password", async ({ page }) => {
  const dialog = await openAccount(page, "oauthOnly&otherOwner");
  await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
  await expect(dialog.getByLabel("Current password", { exact: true })).toHaveCount(0);
  const hold = dialog.getByRole("button", { name: "Hold to delete account", exact: true });
  await expect(hold).toBeEnabled();

  await holdToConfirm(page, hold);
  await expect.poll(() => deleteCalls(page)).toEqual([{ currentPassword: null }]);
});

test("releasing an account-deletion hold early cancels it and the next hold starts over", async ({ page }) => {
  const dialog = await openAccount(page, "oauthOnly&otherOwner");
  await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
  const hold = dialog.getByRole("button", { name: "Hold to delete account", exact: true });
  await startHolding(page, hold);
  await page.clock.runFor(2500);
  await expect(page.getByText("Keep holding... 3", { exact: true })).toBeVisible();
  await page.mouse.up();
  await page.clock.runFor(6000);
  expect(await deleteCalls(page)).toEqual([]);
  await expect(hold).toBeEnabled();

  await holdToConfirm(page, hold);
  expect(await deleteCalls(page)).toEqual([{ currentPassword: null }]);
});
