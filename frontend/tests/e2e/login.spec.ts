import { expect } from "@playwright/test";
import { test, loginAsAdmin, openLogin, waitForAuthenticatedApp } from "./helpers";

test.describe("Login Page", () => {
  test("should show validation error on empty submit", async ({ page }) => {
    await openLogin(page);
    await page.getByRole("button", { name: "login", exact: true }).click();

    await expect(page.getByRole("alert")).toHaveText("please enter both email and password");
  });

  test("should login successfully with valid credentials", async ({ page }) => {
    await loginAsAdmin(page);
    await page.getByRole("button", { name: "User profile", exact: true }).click();
    await expect(page.getByRole("menu").getByText("admin", { exact: true })).toBeVisible();
    await expect(page.getByRole("menu").getByText("@admin", { exact: true })).toBeVisible();
    await expect(page.getByLabel("email", { exact: true })).toHaveCount(0);
    await page.reload();
    await waitForAuthenticatedApp(page);
    await expect(page.getByLabel("email", { exact: true })).toHaveCount(0);
  });

  test("rejects a wrong password without opening an authenticated session", async ({ page }) => {
    await openLogin(page);
    await page.getByLabel("email", { exact: true }).fill("admin@localhost");
    await page.getByLabel("password", { exact: true }).fill("wrong-password");
    const response = page.waitForResponse((res) => res.url().endsWith("/api/v1/auth/email/login"));
    await page.getByRole("button", { name: "login", exact: true }).click();
    expect((await response).status()).toBe(401);
    await expect(page.getByRole("alert")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("email", { exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main navigation", exact: true })).toHaveCount(0);
  });
});
