import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "./account";
import { openCreateServer, waitForAuthenticatedApp } from "./helpers";

test.describe("Create Server Flow", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await waitForAuthenticatedApp(page);
  });

  test("validates the name and clears a cancelled draft", async ({ page }) => {
    let dialog = await openCreateServer(page);
    await expect(dialog.getByRole("heading", { name: "Create Server", exact: true })).toBeVisible();
    await expect(dialog.getByPlaceholder("my-awesome-server")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Create Server", exact: true })).toBeDisabled();
    await dialog.getByPlaceholder("my-awesome-server").fill("   ");
    await expect(dialog.getByRole("button", { name: "Create Server", exact: true })).toBeDisabled();
    await dialog.getByPlaceholder("my-awesome-server").fill("Cancelled draft");
    await expect(dialog.getByRole("button", { name: "Create Server", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    dialog = await openCreateServer(page);
    await expect(dialog.getByPlaceholder("my-awesome-server")).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "Create Server", exact: true })).toBeDisabled();
  });

  test("should create server successfully and persist it in the server directory", async ({ page }) => {
    const serverName = `E2E Server ${randomUUID().slice(0, 8)}`;
    const dialog = await openCreateServer(page);
    await dialog.getByPlaceholder("my-awesome-server").fill(serverName);
    const response = page.waitForResponse(
      (response) => response.url().endsWith("/api/v1/server") && response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Create Server", exact: true }).click();
    expect((await response).ok()).toBe(true);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: `${serverName} server actions`, exact: true })).toBeVisible();
    const channels = page.getByRole("complementary", { name: "Channels", exact: true });
    await expect(channels.getByText("general", { exact: true })).toBeVisible();
    await expect(channels.getByText("General Voice", { exact: true })).toBeVisible();
    // A real reload proves the server was stored, rather than only drawn locally.
    await page.reload();
    await waitForAuthenticatedApp(page);
    await page.getByRole("button", { name: "Refract home", exact: true }).click();
    const server = page.getByRole("article").filter({ has: page.getByText(serverName, { exact: true }) });
    await expect(server).toBeVisible();
    await server
      .getByRole("button", { name: new RegExp(serverName) })
      .first()
      .click();
    await expect(page.getByRole("button", { name: `${serverName} server actions`, exact: true })).toBeVisible();
  });

  test("should show an error and keep the draft on API failure", async ({ page }) => {
    await page.route("**/api/v1/server", (route) =>
      route.request().method() === "POST" ? route.abort("failed") : route.continue(),
    );
    const dialog = await openCreateServer(page);
    await dialog.getByPlaceholder("my-awesome-server").fill("Server needing retry");
    await dialog.getByRole("button", { name: "Create Server", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText(/error|failed/i);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByPlaceholder("my-awesome-server")).toHaveValue("Server needing retry");
    await expect(dialog.getByRole("button", { name: "Create Server", exact: true })).toBeEnabled();
    await page.unroute("**/api/v1/server");
    await dialog.getByRole("button", { name: "Create Server", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Server needing retry server actions", exact: true })).toBeVisible();
  });
});
