import { expect, test, type Page } from "./test";

async function open(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [1, 2] }));
  });
  await page.goto("/tests/regression/shell.html?serverFavourites&voiceSidebar&friendRequests&voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
}

test("pinned server previews cap unique voice users at five, update live and stay scoped to their server", async ({
  page,
}) => {
  await open(page);
  const selectedServer = await page.evaluate(() => (window as any).shellHarness.selectedServerId);
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.replaceVoiceUsers(11, [1, 2, 3, 4]);
    harness.replaceVoiceUsers(12, [4, 5, 6, 7]);
    harness.replaceVoiceUsers(20, [8]);
  });
  const preview = page.getByRole("tooltip");
  const pin = page.locator('[data-top-bar-server="1"]');
  await pin.hover();
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("Sound & Signal");
  await expect(preview).toContainText("7 connected in voice");
  await expect(preview.locator("li > span")).toHaveText(["Owner", "Alice", "Nora", "Bob", "Quinn"]);
  await expect(preview.getByText("... +2 more!", { exact: true })).toBeVisible();
  await expect(preview).not.toContainText("Tess");
  await expect(pin).not.toHaveAttribute("title");

  await page.evaluate(() => (window as any).shellHarness.removeVoiceUser(11, 2));
  await expect(preview).toContainText("6 connected in voice");
  await expect(preview.getByText("... +1 more!", { exact: true })).toBeVisible();
  await expect(preview.locator("li > span")).toHaveText(["Owner", "Nora", "Bob", "Quinn", "Rae"]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedServerId)).toBe(selectedServer);

  // The same preview is available when pins are folded into the narrow-screen menu.
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole("button", { name: "Top bar servers", exact: true }).click();
  const otherServer = page.getByRole("menuitem", { name: /Game On/ });
  await otherServer.hover();
  await expect(preview).toContainText("Game On");
  await expect(preview.locator("li > span")).toHaveText(["Tess"]);
  await expect(preview).not.toContainText("more!");
  await otherServer.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedServerId)).toBe(2);
});

test("the current call's server badge previews users on keyboard focus and reflects empty rooms", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.replaceVoiceUsers(11, [1, 2, 3, 4, 5]);
    harness.replaceVoiceUsers(12, []);
  });
  const badge = page.locator("[data-dock-server]");
  const preview = page.getByRole("tooltip");
  await badge.focus();
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("5 connected in voice");
  await expect(preview.locator("li")).toHaveCount(5);
  await expect(preview).not.toContainText("more!");

  await page.evaluate(() => (window as any).shellHarness.replaceVoiceUsers(12, [6, 7]));
  await expect(preview).toContainText("7 connected in voice");
  await expect(preview.locator("li")).toHaveCount(5);
  await expect(preview.getByText("... +2 more!", { exact: true })).toBeVisible();

  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.finishVoiceRoom(11);
    harness.finishVoiceRoom(12);
  });
  await expect(preview).toHaveCount(0);
  await badge.blur();
  await page.locator('[data-top-bar-server="1"]').hover();
  await expect(preview).toHaveCount(0);
});
