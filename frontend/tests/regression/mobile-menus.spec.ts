import { expect, test, type Locator, type Page } from "./test";

test.use({ viewport: { width: 320, height: 480 }, isMobile: true, hasTouch: true });

async function expectInset(menu: Locator, page: Page) {
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => {
      const box = (await menu.boundingBox())!;
      const viewport = page.viewportSize()!;
      return Math.min(box.x, box.y, viewport.width - box.x - box.width, viewport.height - box.y - box.height);
    })
    .toBeGreaterThanOrEqual(11);
  const bounds = await menu.evaluate((element) => ({
    overflow: element.scrollWidth - element.clientWidth,
    radius: parseFloat(getComputedStyle(element).borderBottomRightRadius),
  }));
  expect(bounds.overflow).toBeLessThanOrEqual(1);
  expect(bounds.radius).toBeGreaterThanOrEqual(12);
}

test("a held user menu shows overflow immediately, keeps rounded edges, and reaches its last submenu", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  const trigger = page.getByRole("button", { name: "Peer menu", exact: true, includeHidden: true });
  const bounds = (await trigger.boundingBox())!;
  const touch = { pointerType: "touch", pointerId: 1, clientX: bounds.x + 12, clientY: bounds.y + 12 };
  await trigger.dispatchEvent("pointerdown", touch);
  const menu = page.locator('[data-slot="context-menu-content"]');
  await expect(menu).toBeVisible();
  await trigger.dispatchEvent("pointerup", touch);
  await expectInset(menu, page);
  const cue = menu.locator('[data-slot="menu-scroll-cue"]');
  await expect(cue).toBeVisible();
  await expect(cue).toBeInViewport();

  await menu.evaluate((element) => (element.scrollTop = element.scrollHeight));
  await expect(cue).toBeHidden();
  await menu.getByRole("menuitem", { name: "Copy", exact: true }).tap();
  const submenu = page.locator('[data-slot="context-menu-sub-content"]');
  await expectInset(submenu, page);
  await expect(submenu.getByRole("menuitem", { name: "User ID", exact: true })).toBeInViewport();
  await submenu.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(menu).toBeVisible();
  await menu.evaluate((element) => (element.scrollTop = 0));
  await expect(cue).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(cue).toBeHidden();
});

test("the account dropdown and its status submenu fit a narrow phone", async ({ page }) => {
  await page.goto("/tests/regression/shell.html?voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "User profile", exact: true }).tap();
  const menu = page.locator('[data-slot="dropdown-menu-content"]');
  await expectInset(menu, page);
  await menu.getByRole("menuitem", { name: /^Set status/ }).tap();
  const submenu = page.locator('[data-slot="dropdown-menu-sub-content"]');
  await expectInset(submenu, page);
  await submenu.getByRole("menuitemradio", { name: /^Invisible/ }).tap();
  await expect
    .poll(async () => (await page.evaluate(() => (window as any).shellHarness.statusCalls)).at(-1)?.activeStatus)
    .toBe("offline");
});
