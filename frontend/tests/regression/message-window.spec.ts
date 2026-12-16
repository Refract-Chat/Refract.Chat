import { expect, test, type Page } from "./test";

const rows = (page: Page) => page.locator("[data-message-id]");
const viewport = (page: Page) => page.locator(".overflow-y-auto").filter({ has: rows(page) });

async function frames(page: Page) {
  await page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
  });
}

async function openChat(page: Page, count = 80) {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?chat&scroll");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate((count) => {
    const control = (window as any).regression;
    control.scrollHistory(count);
    control.data.selectChannel(30, { refreshHistory: true });
  }, count);
  await expect(page.locator(`[data-message-id="${6000 + count - 1}"]`)).toBeInViewport();
  await frames(page);
}

async function arrive(page: Page, start: number, count: number) {
  await page.evaluate(
    ({ start, count }) => {
      const control = (window as any).regression;
      for (let index = 0; index < count; index++) control.emit(start + index, 30);
    },
    { start, count },
  );
  await frames(page);
}

test("idle live traffic retains at most 300 message rows and keeps the newest in view", async ({ page }) => {
  await openChat(page);
  const draft = page.locator('[contenteditable="true"]');
  await draft.fill("My unsent draft survives the rolling window.");
  await arrive(page, 7000, 1000);
  await expect(rows(page)).toHaveCount(300);
  await expect(page.locator('[data-message-id="7999"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="6079"]')).toHaveCount(0);
  await expect(draft).toHaveText("My unsent draft survives the rolling window.");
  expect(await page.evaluate(() => (window as any).regression.data.sortedMessages.length)).toBe(300);
});

test("a full detached window preserves its visible anchor while traffic continues, then fetches the gap", async ({
  page,
}) => {
  await openChat(page);
  await arrive(page, 7000, 300);
  const container = viewport(page);
  await container.evaluate((element) => {
    element.scrollTop -= 400;
  });
  await frames(page);
  const anchor = await container.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (item) => item.getBoundingClientRect().top >= top,
    )!;
    return { id: row.dataset.messageId, offset: row.getBoundingClientRect().top - top };
  });
  await arrive(page, 7300, 1000);
  await expect(rows(page)).toHaveCount(300);
  await expect(page.locator('[data-message-id="8299"]')).toHaveCount(0);
  const offset = await page
    .locator(`[data-message-id="${anchor.id}"]`)
    .evaluate(
      (element) =>
        element.getBoundingClientRect().top - element.closest(".overflow-y-auto")!.getBoundingClientRect().top,
    );
  expect(Math.abs(offset - anchor.offset)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: /Jump to latest/ }).click();
  await expect(page.locator('[data-message-id="8299"]')).toBeInViewport();
  expect(await rows(page).count()).toBeLessThanOrEqual(300);
});

test("history remains pageable through a bounded window and can return to the latest page", async ({ page }) => {
  await openChat(page, 650);
  for (let index = 0; index < 2; index++) {
    await page.evaluate(() => (window as any).regression.data.loadOlderMessages());
  }
  await expect(rows(page)).toHaveCount(300);
  const oldestBefore = await page.evaluate(() =>
    Math.min(...(window as any).regression.data.sortedMessages.map((item: any) => item.id)),
  );
  const anchor = await viewport(page).evaluate((element) => {
    element.scrollTop = 120;
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (item) => item.getBoundingClientRect().top >= top,
    )!;
    return { id: row.dataset.messageId, offset: row.getBoundingClientRect().top - top };
  });
  await expect
    .poll(() =>
      page.evaluate(() => Math.min(...(window as any).regression.data.sortedMessages.map((item: any) => item.id))),
    )
    .toBeLessThan(oldestBefore);
  await frames(page);
  const offset = await page
    .locator(`[data-message-id="${anchor.id}"]`)
    .evaluate(
      (element) =>
        element.getBoundingClientRect().top - element.closest(".overflow-y-auto")!.getBoundingClientRect().top,
    );
  expect(Math.abs(offset - anchor.offset)).toBeLessThanOrEqual(1);
  await expect(rows(page)).toHaveCount(300);
  for (let index = 0; index < 8; index++) {
    await page.evaluate(() => (window as any).regression.data.loadOlderMessages());
    expect(await rows(page).count()).toBeLessThanOrEqual(300);
  }
  await expect(page.locator('[data-message-id="6000"]')).toBeAttached();
  expect(await page.evaluate(() => (window as any).regression.data.hasMoreOlderMessages)).toBe(false);
  expect(await page.evaluate(() => (window as any).regression.data.hasMoreNewerMessages)).toBe(true);
  await page.getByRole("button", { name: /Jump to latest/ }).click();
  await expect(page.locator('[data-message-id="6649"]')).toBeInViewport();
});

test("a jumped-to window pages forward through a bounded window and rejoins the latest", async ({ page }) => {
  await openChat(page, 650);
  await page.evaluate(() => (window as any).regression.data.jumpToMessage(6100));
  await expect(page.locator('[data-message-id="6100"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="6649"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.data.isMessageContextWindow)).toBe(true);

  // reaching the bottom of the window asks for the page after it
  await viewport(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.locator('[data-message-id="6220"]')).toBeAttached();
  await expect(page.locator('[data-message-id="6221"]')).toHaveCount(0);
  // a page landing below is history, not new messages for the jump button to count
  await expect(page.getByRole("button", { name: /new message/i })).toHaveCount(0);

  for (let index = 0; index < 8; index++) {
    if (!(await page.evaluate(() => (window as any).regression.data.hasMoreNewerMessages))) break;
    await page.evaluate(() => (window as any).regression.data.loadNewerMessages());
    expect(await rows(page).count()).toBeLessThanOrEqual(300);
  }
  await expect(page.locator('[data-message-id="6649"]')).toBeAttached();
  expect(await page.evaluate(() => (window as any).regression.data.hasMoreNewerMessages)).toBe(false);
  expect(await page.evaluate(() => (window as any).regression.data.isMessageContextWindow)).toBe(false);
  // trimmed from the oldest end on the way, which says there is more that way
  expect(await page.evaluate(() => (window as any).regression.data.hasMoreOlderMessages)).toBe(true);

  // rejoined, it follows live messages again
  await viewport(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await frames(page);
  await arrive(page, 7000, 1);
  await expect(page.locator('[data-message-id="7000"]')).toBeInViewport();
});

test("a split conversation also bounds idle arrivals without replacing the main reader", async ({ page }) => {
  await page.goto("/tests/regression/shell.html?voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open Weekend crew in split view", exact: true }).click();
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const now = Date.now();
    for (let index = 0; index < 600; index++) {
      (window as any).shellHarness.emit("channel:message:added", {
        message: {
          id: 40_000 + index,
          channelId: 32,
          createdBy: 2,
          content: `Split arrival ${index}`,
          createdAt: now + index,
          updatedAt: now + index,
          author: { id: 2, username: "alice" },
        },
      });
    }
  });
  await expect(secondary.locator("[data-message-id]")).toHaveCount(300);
  await expect(secondary.getByText("Split arrival 599", { exact: true })).toBeInViewport();
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
});

test("a background arrival preserves badges and notifications but invalidates the cached history", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(31));
  await expect(page.locator('[data-message-id="3101"]')).toBeAttached();
  const before = await page.evaluate(
    () => (window as any).regression.historyCalls.filter((id: number) => id === 30).length,
  );
  await page.evaluate(() => (window as any).regression.emit(7000, 30));
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.unreadByChannel[30])).toBe(1);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.locator('[data-message-id="7000"]')).toBeAttached();
  expect(
    await page.evaluate(() => (window as any).regression.historyCalls.filter((id: number) => id === 30).length),
  ).toBeGreaterThan(before);
});
