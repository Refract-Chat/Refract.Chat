import { expect, test, type Locator, type Page } from "./test";

const PIXEL_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
const ATTACHMENT_URL = "/api/v1/media/message_attachment/media:delayed-scroll-image";
const GIF = "<gif:klipy/ii/test/scroll.gif:356x200>";

function viewport(page: Page) {
  return page.locator("div.overflow-y-auto").filter({ has: page.locator("[data-message-id]") });
}

async function frames(page: Page, count = 3) {
  await page.evaluate(async (count) => {
    for (let frame = 0; frame < count; frame++) await new Promise(requestAnimationFrame);
  }, count);
}

async function distanceFromBottom(element: Locator) {
  return element.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
}

async function expectLatest(page: Page) {
  await expect.poll(() => distanceFromBottom(viewport(page))).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: "Jump to latest", exact: false })).toHaveCount(0);
}

async function openChat(page: Page, count = 80) {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://static.klipy.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/gif", body: PIXEL_GIF }),
  );
  await page.goto("/tests/regression/index.html?chat&scroll");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(async (count) => {
    const control = (window as any).regression;
    control.scrollHistory(count);
    await control.data.selectChannel(30, { refreshHistory: true });
  }, count);
  await expect(page.locator(`[data-message-id="${6000 + count - 1}"]`)).toBeVisible();
  await expectLatest(page);
  await frames(page);
  expect(await viewport(page).evaluate((node) => node.scrollHeight)).toBeGreaterThan(1000);
}

async function scrollUp(page: Page, amount: number) {
  const container = viewport(page);
  const before = await container.evaluate((node) => node.scrollTop);
  await container.hover();
  await page.mouse.wheel(0, -amount);
  await expect.poll(() => container.evaluate((node) => node.scrollTop)).toBeLessThan(before - amount + 2);
  await frames(page);
  return container.evaluate((node) => node.scrollTop);
}

/** The real channel view and its send path, over `count` messages in channel 10 (ids from 2000). */
async function openComposer(page: Page, count = 80, query = "") {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://static.klipy.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/gif", body: PIXEL_GIF }),
  );
  await page.goto(`/tests/regression/index.html?composer&scroll${query}`);
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(async (count) => {
    const control = (window as any).regression;
    control.scrollHistory(count, 10);
    await control.data.selectChannel(10, { refreshHistory: true });
  }, count);
  await expect(page.locator(`[data-message-id="${2000 + count - 1}"]`)).toBeVisible();
  await expectLatest(page);
  return page.getByRole("textbox", { name: "message #channel-10", exact: true });
}

async function appendGif(page: Page, id = 7000, channelId = 30) {
  await page.evaluate(
    ({ id, channelId, content }) => (window as any).regression.emit(id, channelId, 2, undefined, { content }),
    { id, channelId, content: GIF },
  );
  const image = page.locator(`[data-message-id="${id}"]`).getByAltText("GIF", { exact: true });
  await expect(image).toBeAttached();
  expect(await image.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(120);
  await frames(page);
}

async function appendDelayedImage(page: Page) {
  await page.evaluate((url) => {
    const control = (window as any).regression;
    control.delayAttachments();
    control.emit(7000, 30, 2, undefined, {
      content: "Image still downloading",
      media: [{ id: 100, filename: "delayed image", extension: "png", size: 100, url }],
    });
  }, ATTACHMENT_URL);
  await expect
    .poll(() => page.evaluate((url) => (window as any).regression.delayedAttachments.has(url), ATTACHMENT_URL))
    .toBe(true);
  await expectLatest(page);
}

async function releaseImage(page: Page) {
  await page.evaluate((url) => (window as any).regression.releaseAttachment(url), ATTACHMENT_URL);
  const image = page.getByAltText("delayed image", { exact: true });
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalHeight)).toBe(240);
  await frames(page);
}

test("a tall GIF appended at the bottom stays fully in view", async ({ page }) => {
  await openChat(page);
  const oldHeight = await viewport(page).evaluate((node) => node.scrollHeight);
  await appendGif(page);
  expect(await viewport(page).evaluate((node) => node.scrollHeight)).toBeGreaterThan(oldHeight + 120);
  await expectLatest(page);
  const image = await page.locator('[data-message-id="7000"]').getByAltText("GIF", { exact: true }).boundingBox();
  const container = await viewport(page).boundingBox();
  expect(image!.y + image!.height).toBeLessThanOrEqual(container!.y + container!.height);
});

for (const amount of [60, 400]) {
  test(`a manual ${amount}px upward scroll is preserved when a GIF arrives`, async ({ page }) => {
    await openChat(page);
    const top = await scrollUp(page, amount);
    if (amount < 120) await expect(page.getByRole("button", { name: /Jump to latest/ })).toHaveCount(0);
    await appendGif(page);
    expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
    await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
  });
}

test("scrolling up immediately after a GIF arrives is not undone by a queued animation", async ({ page }) => {
  await openChat(page);
  await appendGif(page);
  const top = await scrollUp(page, 60);
  await frames(page, 12);
  expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
  await appendGif(page, 7001);
  expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
});

for (const detached of [false, true]) {
  test(`a delayed image load ${detached ? "preserves the reader's position" : "keeps following the bottom"}`, async ({
    page,
  }) => {
    await openChat(page);
    await appendDelayedImage(page);
    const oldHeight = await viewport(page).evaluate((node) => node.scrollHeight);
    const top = detached ? await scrollUp(page, 60) : null;
    await releaseImage(page);
    expect(await viewport(page).evaluate((node) => node.scrollHeight)).toBeGreaterThan(oldHeight + 120);
    if (top === null) await expectLatest(page);
    else expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
  });
}

for (const detached of [false, true]) {
  test(`composer and viewport resizing ${detached ? "preserve an older reading position" : "keep the latest message visible"}`, async ({
    page,
  }) => {
    await openChat(page);
    const input = page.locator('[contenteditable="true"]');
    await input.fill("draft");
    const originalHeight = await viewport(page).evaluate((node) => node.clientHeight);
    const top = detached ? await scrollUp(page, 400) : null;
    // Update the draft through the real composer so its content sizing changes.
    await input.fill(Array.from({ length: 8 }, (_, index) => `draft line ${index}`).join("\n"));
    await expect.poll(() => viewport(page).evaluate((node) => node.clientHeight)).toBeLessThan(originalHeight - 30);
    await frames(page);
    if (top === null) await expectLatest(page);
    else expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 900, height: 650 });
    await frames(page);
    if (top === null) await expectLatest(page);
    else expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
    await input.fill("");
    await page.setViewportSize({ width: 900, height: 800 });
    await frames(page);
    if (top === null) await expectLatest(page);
    else expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
  });
}

test("an explicit jump to a loaded historical message pauses following until jump to latest", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => (window as any).regression.data.jumpToMessage(6035));
  const target = page.locator('[data-message-id="6035"]');
  await expect(target).toBeInViewport();
  await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
  await page.waitForFunction(() => (window as any).regression.data.pendingJumpMessageId === null);
  await frames(page);
  const top = await viewport(page).evaluate((node) => node.scrollTop);
  await appendGif(page);
  expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
  await expect(target).toBeInViewport();
  await page.getByRole("button", { name: /Jump to latest/ }).click();
  await expectLatest(page);
  await appendGif(page, 7001);
  await expectLatest(page);
});

test("a historical context window remains detached and jump to latest restores current history", async ({ page }) => {
  await openChat(page, 220);
  await page.evaluate(() => (window as any).regression.data.jumpToMessage(6020));
  await expect(page.locator('[data-message-id="6020"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="6219"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
  await page.waitForFunction(() => (window as any).regression.data.pendingJumpMessageId === null);
  const top = await viewport(page).evaluate((node) => node.scrollTop);
  await page.locator('[contenteditable="true"]').fill("Keep reading this historical context\nwhile drafting a reply");
  await frames(page);
  expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: /Jump to latest/ }).click();
  await expect(page.locator('[data-message-id="6219"]')).toBeInViewport();
  await expectLatest(page);
  await appendGif(page);
  await expectLatest(page);
});

test("prepending older history keeps the same message at the same viewport position", async ({ page }) => {
  await openChat(page, 220);
  await page.evaluate(() => (window as any).regression.delayOlderHistory());
  const anchor = await viewport(page).evaluate((node) => {
    node.scrollTop = 120;
    const viewportTop = node.getBoundingClientRect().top;
    const row = Array.from(node.querySelectorAll<HTMLElement>("[data-message-id]")).find(
      (row) => row.getBoundingClientRect().top >= viewportTop,
    )!;
    return { id: row.dataset.messageId, top: row.getBoundingClientRect().top - viewportTop };
  });
  await expect(page.getByText("Loading older messages...")).toBeVisible();
  await page.evaluate(() => (window as any).regression.releaseOlderHistory());
  await expect(page.locator("[data-message-id]")).toHaveCount(200);
  await frames(page);
  const position = await page.locator(`[data-message-id="${anchor.id}"]`).evaluate((row) => {
    const container = row.closest(".overflow-y-auto")!;
    return row.getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
  expect(Math.abs(position - anchor.top)).toBeLessThanOrEqual(1);
  await expect(page.getByText("Loading older messages...")).toHaveCount(0);
  // the older page loaded above is not counted as new messages
  await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toBeVisible();
});

test("switching away from a detached history starts the new channel at its latest message", async ({ page }) => {
  await openChat(page);
  await scrollUp(page, 400);
  await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
  await page.evaluate(async () => {
    const control = (window as any).regression;
    control.scrollHistory(80, 31);
    await control.data.selectChannel(31, { refreshHistory: true });
  });
  await expect(page.locator('[data-message-id="6279"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="6079"]')).toHaveCount(0);
  await expectLatest(page);
  await page.evaluate((content) => (window as any).regression.emit(7000, 31, 2, undefined, { content }), GIF);
  await expect(page.locator('[data-message-id="7000"]').getByAltText("GIF", { exact: true })).toBeInViewport();
  await expectLatest(page);
});

test("growth landing while a scroll event is in flight keeps following the bottom", async ({ page }) => {
  await openChat(page);
  // A scroll position change queues a scroll event for the next frame. Content
  // that grows before then, as when a second image sizes up just after the list
  // was pinned for the first, must not read as the user scrolling away.
  await viewport(page).evaluate((node) => {
    node.scrollTop -= 1;
    node.scrollTop += 1;
    const rows = node.querySelectorAll<HTMLElement>("[data-message-id]");
    rows[rows.length - 1].style.paddingBottom = "200px";
  });
  await frames(page);
  await expectLatest(page);
  await appendGif(page);
  await expectLatest(page);
});

test("sending while scrolled up shows the message at once and keeps following it", async ({ page }) => {
  const input = await openComposer(page, 80, "&delaySend");
  await scrollUp(page, 400);
  await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
  await input.fill("sent from further up");
  await input.press("Enter");
  // the pending copy is already at the bottom, before the server has answered
  await expect(page.getByText("sent from further up")).toBeInViewport();
  await expectLatest(page);
  await page.evaluate(() => (window as any).regression.pendingSends[0].resolve());
  await expect(page.locator('[data-message-id="90000"]')).toBeInViewport();
  await expectLatest(page);
  await appendGif(page, 7000, 10);
  await expectLatest(page);
});

test("sending from a window of older history loads the latest messages first", async ({ page }) => {
  const input = await openComposer(page, 220);
  await page.evaluate(() => (window as any).regression.data.jumpToMessage(2020));
  await expect(page.locator('[data-message-id="2020"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="2219"]')).toHaveCount(0);
  await page.waitForFunction(() => (window as any).regression.data.pendingJumpMessageId === null);
  await input.fill("back to the present");
  await input.press("Enter");
  // after the newest messages, not after a gap at the end of the old window
  await expect(page.locator('[data-message-id="90000"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="2219"]')).toBeAttached();
  await expect(page.locator('[data-message-id="2020"]')).toHaveCount(0);
  await expectLatest(page);
});

test("reopening a channel after jumping out of its older history shows the newest messages", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?chat&scroll");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(async () => {
    const control = (window as any).regression;
    control.contextScenario();
    await control.data.selectChannel(30, { refreshHistory: true });
  });
  // An old unread marker does not fetch history until the reader asks for it.
  await expect(page.locator('[data-message-id="3201"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="3000"]')).toHaveCount(0);
  await page.evaluate(() => (window as any).regression.data.jumpToMessage(3000));
  await expect(page.locator('[data-message-id="3000"]')).toBeInViewport();
  await page.getByRole("button", { name: /Jump to latest/ }).click();
  await expect(page.locator('[data-message-id="3201"]')).toBeInViewport();
  await page.evaluate(() => (window as any).regression.data.selectChannel(31));
  await expect(page.locator('[data-message-id="3201"]')).toHaveCount(0);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.locator('[data-message-id="3201"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="3000"]')).toHaveCount(0);
  await expectLatest(page);
});

test("reopening a channel the reader has caught up on starts at its newest message", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?chat&scroll");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(async () => {
    const control = (window as any).regression;
    control.scrollHistory(80);
    control.readUpTo(6019, 60);
    await control.data.selectChannel(30, { refreshHistory: true });
  });
  // the first visit opens at the read marker
  await expect(page.locator('[data-message-id="6019"]')).toBeInViewport();
  expect(await distanceFromBottom(viewport(page))).toBeGreaterThan(200);
  // caught up, here or on another device
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:read:state:updated", {
      channelId: 30,
      unreadCount: 0,
      mentionCount: 0,
      lastReadAt: new Date(6079 * 1000).toISOString(),
    }),
  );
  await page.evaluate(() => (window as any).regression.data.selectChannel(31));
  await expect(page.locator('[data-message-id="6019"]')).toHaveCount(0);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.locator('[data-message-id="6079"]')).toBeInViewport();
  await expectLatest(page);
});

test("an unread marker at the top of the latest page waits for upward scrolling to load history", async ({ page }) => {
  await openChat(page, 200);
  await page.evaluate(async () => {
    const control = (window as any).regression;
    control.readUpTo(6100, 99);
    control.historyCalls.length = 0;
    await control.data.selectChannel(30, { refreshHistory: true });
  });
  await expect(page.locator('[data-message-id="6100"]')).toBeInViewport();
  await frames(page, 10);
  await expect(page.locator("[data-message-id]")).toHaveCount(100);
  expect(await page.evaluate(() => (window as any).regression.historyCalls)).toEqual([30]);

  // At the very top, a wheel gesture has no native scroll event: it still
  // explicitly asks for the older page, preserving the visible anchor.
  await viewport(page).hover();
  await page.mouse.wheel(0, -400);
  await expect(page.locator('[data-message-id="6000"]')).toBeAttached();
  await expect(page.locator("[data-message-id]")).toHaveCount(200);
  expect(await page.evaluate(() => (window as any).regression.historyCalls)).toEqual([30, 30]);
});

test.describe("after the socket reconnects", () => {
  const storeWithoutSocket = (page: Page, ids: number[], channelId = 30) =>
    page.evaluate(
      ({ ids, channelId }) => ids.forEach((id) => (window as any).regression.storeWithoutSocket(id, channelId)),
      { ids, channelId },
    );
  const reconnect = (page: Page) => page.evaluate(() => (window as any).regression.deliver("connect", {}));

  test("messages sent while it was down appear, and the list stays on the newest", async ({ page }) => {
    await openChat(page);
    await storeWithoutSocket(page, [7000, 7001]);
    await frames(page);
    await expect(page.locator('[data-message-id="7000"]')).toHaveCount(0);
    await reconnect(page);
    await expect(page.locator('[data-message-id="7001"]')).toBeInViewport();
    await expect(page.locator('[data-message-id="7000"]')).toBeAttached();
    await expectLatest(page);
  });

  test("while reading further up, they are counted on the jump button instead", async ({ page }) => {
    await openChat(page);
    const top = await scrollUp(page, 400);
    await storeWithoutSocket(page, [7000, 7001]);
    await reconnect(page);
    await expect(page.getByRole("button", { name: /Jump to latest/ })).toContainText("2");
    await frames(page);
    expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(1);
  });

  test("a message deleted while it was down goes", async ({ page }) => {
    await openChat(page);
    await page.evaluate(() => (window as any).regression.dropWithoutSocket(6078));
    await reconnect(page);
    await expect(page.locator('[data-message-id="6078"]')).toHaveCount(0);
    await expect(page.locator('[data-message-id="6079"]')).toBeInViewport();
  });

  test("more missed than a page holds loads the channel afresh at its newest messages", async ({ page }) => {
    await openChat(page);
    await storeWithoutSocket(
      page,
      Array.from({ length: 101 }, (_, index) => 7000 + index),
    );
    await reconnect(page);
    await expect(page.locator('[data-message-id="7100"]')).toBeInViewport();
    // the newest page only; older messages load on scrolling up, as in any channel
    await expect(page.locator('[data-message-id="6079"]')).toHaveCount(0);
    await expectLatest(page);
  });

  test("a channel opened afterwards shows what it missed too", async ({ page }) => {
    await openChat(page);
    await page.evaluate(async () => {
      const control = (window as any).regression;
      control.scrollHistory(80, 31);
      await control.data.selectChannel(31, { refreshHistory: true });
    });
    await expect(page.locator('[data-message-id="6279"]')).toBeVisible();
    // channel 30 stays cached meanwhile, without what was sent to it while the socket was down
    await storeWithoutSocket(page, [7000]);
    await reconnect(page);
    await page.evaluate(() => (window as any).regression.data.selectChannel(30));
    await expect(page.locator('[data-message-id="7000"]')).toBeInViewport();
    await expectLatest(page);
  });
});

for (const how of ["opening at the read marker", "jumping to a message"]) {
  test(`${how} near the end leaves the composer at the bottom of the window`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/index.html?composer&scroll");
    await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
    await page.evaluate(async (unread) => {
      const control = (window as any).regression;
      control.scrollHistory(80);
      // its label for screen readers is positioned, and once stretched the pane behind the list
      control.emit(6080, 30, 2, undefined, {
        createdBy: null,
        author: null,
        systemType: "member_joined",
        content: "Welcome!",
      });
      control.emit(6081);
      control.emit(6082);
      if (unread) control.readUpTo(6081, 1);
      await control.data.selectChannel(30);
    }, how === "opening at the read marker");
    const target = page.locator('[data-message-id="6081"]');
    await expect(target).toBeInViewport();
    if (how === "jumping to a message") {
      await page.evaluate(() => (window as any).regression.data.jumpToMessage(6081));
      await expect(target).toHaveClass(/bg-foreground\/10/);
    }
    await frames(page);

    const composer = (await page.locator("[data-message-composer]").boundingBox())!;
    expect(composer.y + composer.height).toBe(800);
    // nothing in the list may reach outside it, or anything else that scrolls could still move the pane
    expect(
      await page.locator("[data-message-area]").evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(0);
    await expectLatest(page);
  });
}
