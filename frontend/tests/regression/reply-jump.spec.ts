import { expect, test, type Page } from "./test";

async function openHistory(page: Page, channelId: number, count: number) {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer&scroll");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(
    async ({ channelId, count }) => {
      const control = (window as any).regression;
      control.scrollHistory(count, channelId);
      await control.data.selectChannel(channelId, { refreshHistory: true });
    },
    { channelId, count },
  );
  await expect(page.locator(`[data-message-id="${channelId * 200 + count - 1}"]`)).toBeInViewport();
}

async function addReply(page: Page, channelId: number, targetId: number, reference: Record<string, unknown> = {}) {
  await page.evaluate(
    ({ channelId, targetId, reference }) => {
      (window as any).regression.emit(9000, channelId, 2, undefined, {
        content: "Reply with an original to find",
        replyToMessageId: targetId,
        replyTo: {
          id: targetId,
          channelId,
          content: `message-${targetId}`,
          author: { id: 2, username: "peer" },
          unavailable: false,
          hasAttachments: false,
          ...reference,
        },
      });
    },
    { channelId, targetId, reference },
  );
  await expect(page.locator('[data-message-id="9000"]')).toBeInViewport();
}

for (const channelId of [10, 30]) {
  for (const count of [80, 220]) {
    test(`clicking the reply author jumps to a ${count === 80 ? "loaded" : "not-yet-loaded"} original in a ${channelId === 10 ? "server channel" : "DM"}`, async ({
      page,
    }) => {
      await openHistory(page, channelId, count);
      const targetId = channelId * 200 + 20;
      const target = page.locator(`[data-message-id="${targetId}"]`);
      if (count === 220) await expect(target).toHaveCount(0);
      await addReply(page, channelId, targetId);

      // The author and reply icon belong to the click target too, rather than
      // only the narrow content snippet being interactive.
      await page
        .getByRole("button", { name: "Jump to the original message from peer" })
        .getByText("peer", { exact: true })
        .click();
      await expect(target).toBeInViewport();
      await expect(page.getByRole("button", { name: /Jump to latest/ })).toBeVisible();

      // A newly arriving message must not pull the reader back down mid-jump.
      await page.evaluate((channelId) => (window as any).regression.emit(9001, channelId), channelId);
      await expect(target).toBeInViewport();
      await expect(page.locator('[data-message-id="9001"]')).not.toBeInViewport();
      await page.getByRole("button", { name: /Jump to latest/ }).click();
      await expect(page.locator('[data-message-id="9001"]')).toBeInViewport();
    });
  }
}

test("an attachment-only reply can be followed with the keyboard", async ({ page }) => {
  await openHistory(page, 30, 80);
  await addReply(page, 30, 6020, { content: null, hasAttachments: true });
  const reference = page.getByRole("button", { name: "Jump to the original message from peer" });
  await expect(reference).toContainText("attachment");
  await reference.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-message-id="6020"]')).toBeInViewport();
});

test("an unavailable original keeps its explanation without offering a jump", async ({ page }) => {
  await openHistory(page, 30, 80);
  await addReply(page, 30, 6020, { id: null, unavailable: true });
  const reply = page.locator('[data-message-id="9000"]');
  await expect(reply).toContainText("original message unavailable");
  await expect(reply.getByRole("button", { name: /Jump to the original message/ })).toHaveCount(0);
});

test("a rich reply preview has one jump action without nested copy or spoiler controls", async ({ page }) => {
  await openHistory(page, 30, 80);
  await addReply(page, 30, 6020, { content: "```js\nconst greeting = 'hello';\n```\n||hidden detail||" });
  const reference = page.getByRole("button", { name: "Jump to the original message from peer" });
  await expect(reference.getByRole("button")).toHaveCount(0);
  await reference.getByText("const greeting = 'hello';", { exact: true }).click();
  await expect(page.locator('[data-message-id="6020"]')).toBeInViewport();
});

test("a reply in the second conversation jumps within that pane", async ({ page }) => {
  await page.goto("/tests/regression/shell.html?voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await page.getByRole("button", { name: "Open Weekend crew in split view", exact: true }).click();
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(secondary.locator('[data-message-id="3200"]')).toBeVisible();
  await page.evaluate(() => {
    (window as any).shellHarness.emit("channel:message:added", {
      message: {
        id: 40001,
        channelId: 32,
        createdBy: 2,
        content: "A reply in the second pane",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        author: { id: 2, username: "alice" },
        replyToMessageId: 3200,
        replyTo: {
          id: 3200,
          channelId: 32,
          content: "Message 3200",
          author: { id: 2, username: "alice" },
          unavailable: false,
          hasAttachments: false,
        },
      },
    });
  });
  await secondary
    .getByRole("button", { name: "Jump to the original message from alice" })
    .getByText("alice", { exact: true })
    .click();
  await expect(primary.locator('[data-message-id="3000"]')).toBeVisible();
  await expect(primary.locator('[data-message-id="3200"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
});
