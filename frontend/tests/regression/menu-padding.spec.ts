import { expect, test } from "./test";

for (const width of [320, 1280]) {
  test(`a short composer menu has even padding at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/index.html?composer");
    await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
    await page.evaluate(() => {
      const data = (window as any).regression.data;
      data.selectServer(null);
      data.selectChannel(30);
    });
    await page.getByRole("button", { name: "add to message", exact: true }).click();
    const menu = page.locator('[data-slot="dropdown-menu-content"]');
    const lastItem = menu.getByRole("menuitem", { name: "Share location" });
    await expect(lastItem).toBeVisible();
    await lastItem.hover();
    await expect(lastItem).toBeFocused();
    await expect(menu).toHaveCSS("opacity", "1");

    const padding = await menu.evaluate((element) => {
      const menu = element.getBoundingClientRect();
      const items = element.querySelectorAll('[role="menuitem"]');
      const first = items[0].getBoundingClientRect();
      const last = items[items.length - 1].getBoundingClientRect();
      return {
        left: last.left - menu.left,
        right: menu.right - last.right,
        top: first.top - menu.top,
        bottom: menu.bottom - last.bottom,
        overflow: element.scrollHeight - element.clientHeight,
      };
    });
    expect(padding.overflow).toBeLessThanOrEqual(1);
    expect(Math.abs(padding.left - padding.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(padding.top - padding.bottom)).toBeLessThanOrEqual(1);
    expect(padding.left).toBeGreaterThanOrEqual(4);
    expect(padding.bottom).toBeGreaterThanOrEqual(4);
  });
}
