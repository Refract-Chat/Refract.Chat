import { expect, test, type Locator, type Page } from "./test";

async function open(page: Page, mentions = false) {
  await page.addInitScript(() => {
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [1, 2] }));
    localStorage.setItem("refract:fusion-dock", JSON.stringify({ pinned: true, edge: "top", side: "left" }));
  });
  await page.goto(
    `/tests/regression/shell.html?serverFavourites&serverIcon&voice&review&approvals&alertBadges${mentions ? "&mentionBadges" : ""}`,
  );
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
}

async function expectCorner(button: Locator, content: string) {
  const badge = button.locator('[data-unread-badge="corner"]');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText(content);
  await expect(async () => {
    const parent = (await button.boundingBox())!;
    const alert = (await badge.boundingBox())!;
    expect(alert.height).toBeGreaterThanOrEqual(20);
    expect(alert.width).toBeGreaterThanOrEqual(20);
    expect(alert.y).toBeLessThanOrEqual(parent.y);
    expect(alert.x + alert.width).toBeGreaterThanOrEqual(parent.x + parent.width);
    expect(alert.y).toBeGreaterThanOrEqual(0);
  }).toPass();
  expect(
    await badge.evaluate((element) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
      return red > 200 && green < 110 && blue < 110;
    }),
  ).toBe(true);
}

test("mention alerts keep their count accessible and clear when their channel is read", async ({ page }) => {
  await open(page, true);
  const pin = page.locator('[data-top-bar-server="2"]');
  await expectCorner(pin, "@ 1");
  await expect(pin.getByLabel("1 unread, 1 mention", { exact: true })).toBeVisible();
  await pin.click();
  await page.locator('.shell-channel[data-channel-id="20"]').click();
  await expect(pin.locator('[data-unread-badge="corner"]')).toHaveCount(0);
});
