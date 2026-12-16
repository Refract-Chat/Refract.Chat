import { expect, test, type Page } from "./test";

const open = async (page: Page, query = "") => {
  await page.goto(`/tests/regression/account-methods.html${query}`);
  await expect.poll(() => page.evaluate(() => (window as any).accountMethodsHarness?.ready)).toBe(true);
  await expect(page.getByRole("heading", { name: "Authentication Methods", exact: true })).toBeVisible();
};

const calls = (page: Page) => page.evaluate(() => (window as any).accountMethodsHarness.calls());

test("changing the email asks for the new address and the password, and the address stays until its link is opened", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "change email", exact: true }).click();
  await page.getByLabel("New email address", { exact: true }).fill("next@example.test");
  await page.getByLabel("Current password", { exact: true }).fill("password");
  await page.getByRole("button", { name: "Send confirmation link", exact: true }).click();

  const sent = page.getByRole("status").filter({ hasText: "We sent a confirmation link" });
  await expect(sent).toContainText("We sent a confirmation link to next@example.test");
  await expect(sent).toContainText("Your address stays owner@example.test until you open it");
  expect(await calls(page)).toEqual([{ name: "requestEmailChange", args: ["next@example.test", "password"] }]);
  expect(await page.evaluate(() => (window as any).accountMethodsHarness.methods()[0].methodIdent)).toBe(
    "owner@example.test",
  );
});

test("removing a method asks for the password, keeps sessions, then offers to end the others", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "remove", exact: true }).nth(1).click();
  await page.getByLabel("Current password", { exact: true }).fill("password");
  await page.getByRole("button", { name: "Remove", exact: true }).click();

  await expect(page.getByText("Test-provider removed from your account.")).toBeVisible();
  expect(await calls(page)).toEqual([{ name: "removeAuthMethod", args: [2, "password"] }]);
  expect(await page.evaluate(() => (window as any).accountMethodsHarness.signIns())).toEqual([
    "current-guid",
    "other-guid",
  ]);

  const offer = page.getByRole("status").filter({ hasText: "Removing a sign-in method leaves" });
  await expect(offer).toContainText("Removing a sign-in method leaves your other sessions active");
  await offer.getByRole("button", { name: "Sign out other sessions", exact: true }).click();
  await expect(page.getByText("1 other session was signed out.")).toBeVisible();
  expect((await calls(page)).map((call: { name: string }) => call.name)).toEqual([
    "removeAuthMethod",
    "revokeOtherSignIns",
  ]);
});

test("the only remaining sign-in method cannot be removed", async ({ page }) => {
  await open(page, "?single");
  await expect(page.getByRole("button", { name: "remove", exact: true })).toBeDisabled();
});

test("the sessions list marks this device and ends another sign-in, but not this one", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
  const current = page.getByRole("listitem").filter({ hasText: "This device" });
  await expect(current).toContainText("Chrome on Linux");
  await expect(current).toContainText("from 198.51.100.4");
  await expect(current.getByRole("button")).toHaveCount(0);

  const mobile = page.getByRole("listitem").filter({ hasText: "Mobile app" });
  await mobile.getByRole("button", { name: "Sign out", exact: true }).click();
  await mobile.getByRole("button", { name: "Sign it out", exact: true }).click();

  await expect(page.getByRole("listitem").filter({ hasText: "Mobile app" })).toHaveCount(0);
  expect(await calls(page)).toEqual([{ name: "revokeSignIn", args: ["other-guid"] }]);
});

test("signing out every other session from the list keeps this device", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Sign out all other sessions", exact: true }).click();
  await page.getByRole("button", { name: "Sign out the other session", exact: true }).click();

  await expect(page.locator("li").filter({ hasText: "Signed in" })).toHaveCount(1);
  await expect(page.locator("li").filter({ hasText: "Signed in" })).toContainText("This device");
  expect(await calls(page)).toEqual([{ name: "revokeOtherSignIns", args: [] }]);
});
