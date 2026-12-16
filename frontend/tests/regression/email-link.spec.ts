import { expect, test, type Page } from "./test";

const control = (page: Page, run: string) => page.evaluate(`window.emailLinkTest.${run}`);

async function openAndRemount(page: Page, link: string) {
  await page.goto(`/tests/regression/email-link.html?page=${link}`);
  await expect.poll(() => control(page, "requests")).toBe(1);
  await control(page, "remount()");
}

test("a link that succeeds shows it after the page remounts mid-request, and is sent once", async ({ page }) => {
  await openAndRemount(page, "add-email");
  await control(page, "succeed()");
  await expect(page.getByRole("heading", { name: "Email sign-in added" })).toBeVisible();
  expect(await control(page, "requests")).toBe(1);
});

test("a link that fails shows why after the page remounts mid-request", async ({ page }) => {
  await openAndRemount(page, "change-email");
  await control(page, `fail("Link expired")`);
  await expect(page.getByRole("heading", { name: "Email not changed" })).toBeVisible();
  await expect(page.getByText("Link expired")).toBeVisible();
  expect(await control(page, "requests")).toBe(1);
});
