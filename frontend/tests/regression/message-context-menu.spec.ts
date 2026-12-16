import { expect, test, type Locator, type Page } from "./test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
});

async function rightClickAt(page: Page, target: Locator, offsetX: number) {
  const box = (await target.boundingBox())!;
  const point = { x: box.x + offsetX, y: box.y + box.height / 2 };
  // Use real pointer input: forcing a locator click would hide a modal menu
  // blocking the newly clicked message from receiving the event.
  await page.mouse.click(point.x, point.y, { button: "right" });
  return point;
}

async function expectMenuAt(page: Page, point: { x: number; y: number }) {
  const menu = page.getByRole("menu");
  await expect(menu).toHaveCount(1);
  await expect(menu).toBeVisible();
  // There is ample room to its right; vertical placement may flip near the
  // bottom of the pane, so check the horizontal anchor after its animation.
  await expect.poll(async () => Math.abs((await menu.boundingBox())!.x - point.x - 2)).toBeLessThan(3);
  return menu;
}

test("right-clicking elsewhere on the same message moves its open menu", async ({ page }) => {
  const row = page.locator('[data-message-id="1000"]');
  await expectMenuAt(page, await rightClickAt(page, row, 200));
  await expectMenuAt(page, await rightClickAt(page, row, 600));
  await expect(page.getByRole("menuitem", { name: "Reply", exact: true })).toBeVisible();
});

test("right-clicking a second message moves the menu and its actions target that message", async ({ page }) => {
  await expectMenuAt(page, await rightClickAt(page, page.locator('[data-message-id="1000"]'), 200));
  const menu = await expectMenuAt(page, await rightClickAt(page, page.locator('[data-message-id="1001"]'), 600));
  await menu.getByRole("menuitem", { name: "Reply", exact: true }).click();
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("reply to the second message");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages))
    .toEqual([
      {
        channelId: 10,
        content: "reply to the second message",
        replyToMessageId: 1001,
        nonce: expect.any(String),
        queueIfUnreachable: true,
      },
    ]);
});

test("right-clicking empty message-pane space dismisses the previous message menu", async ({ page }) => {
  await expectMenuAt(page, await rightClickAt(page, page.locator('[data-message-id="1000"]'), 200));
  const pane = page.locator("div.custom-scrollbar").filter({ has: page.locator('[data-message-id="1000"]') });
  const box = (await pane.boundingBox())!;
  await page.mouse.click(box.x + 30, box.y + box.height / 2, { button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("repeated right-clicks reposition the composer menu and leave its actions usable", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("hello from the composer");
  await expectMenuAt(page, await rightClickAt(page, input, 50));
  const menu = await expectMenuAt(page, await rightClickAt(page, input, 450));
  await menu.getByRole("menuitem", { name: "Select all" }).click();
  await expect(input).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello from the composer");
});

test("right-clicking a url in the composer or a sent message offers Copy link", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("see https://example.com/a_b.");

  // only over the url itself
  await rightClickAt(page, input, 2);
  await expect(page.getByRole("menuitem", { name: "Mark as spoiler" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy link" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  const url = await input.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode()!;
    while (!text.textContent!.includes("https://")) text = walker.nextNode()!;
    const range = document.createRange();
    const start = text.textContent!.indexOf("https://") + 10;
    range.setStart(text, start);
    range.setEnd(text, start + 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.click(url.x, url.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(clipboard).toBe("https://example.com/a_b");
  await expect(input).toBeFocused();

  await input.press("Enter");
  const sent = page.locator('[data-message-id="90000"]');
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await sent.getByRole("link", { name: "https://example.com/a_b" }).click({ button: "right" });
  await expect(page.getByRole("menuitem").first()).toHaveText("Copy link");
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(clipboard).toBe("https://example.com/a_b");

  // the rest of the message keeps its ordinary menu
  await rightClickAt(page, sent, 600);
  await expect(page.getByRole("menuitem", { name: "Reply", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy link" })).toHaveCount(0);
});
