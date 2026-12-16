import { expect, test, type Page } from "./test";

async function openAlice(page: Page) {
  await page.goto("/tests/regression/shell.html?voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect(
    page.getByRole("region", { name: "Main conversation", exact: true }).getByText("Message 3000", { exact: true }),
  ).toBeVisible();
}

async function deferGroupReload(page: Page) {
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.deferMessages(32);
    // a refresh that keeps what is shown until the answer comes. It used to be set off by a
    // visibility change, which now rewrites the messages in place instead of reading them again
    harness.reloadMessages(32);
  });
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingMessageLoads())).toContain(32);
}

test("secondary history reconciles live additions, edits and deletions while its snapshot loads", async ({ page }) => {
  await openAlice(page);
  await page.evaluate(() => (window as any).shellHarness.deferMessages(32));
  await page.getByRole("button", { name: "Open Weekend crew in split view", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingMessageLoads())).toContain(32);
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.emit("channel:message:added", {
      message: {
        id: 40001,
        channelId: 32,
        createdBy: 2,
        content: "Live message during history load",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        author: { id: 2, username: "alice" },
      },
    });
    harness.emit("channel:message:updated", {
      channelId: 32,
      messageId: 3200,
      content: "Edited during history load",
      isEdited: true,
    });
    harness.releaseMessages(32);
  });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(secondary.getByText("Live message during history load", { exact: true })).toBeVisible();
  await expect(secondary.getByText("Edited during history load", { exact: true })).toBeVisible();
  await expect(secondary.getByText("Message 3200", { exact: true })).toHaveCount(0);

  await deferGroupReload(page);
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.emit("channel:message:deleted", { channelId: 32, messageId: 3200 });
    harness.releaseMessages(32);
  });
  await expect(secondary.locator('[aria-label="message Weekend crew"]')).toBeVisible();
  await expect(secondary.getByText("Message 3200", { exact: true })).toHaveCount(0);
  await expect(secondary.getByText("Edited during history load", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Main conversation", exact: true }).getByText("Message 3000", { exact: true }),
  ).toBeVisible();
});

test("secondary history catches up on messages sent while the socket was down", async ({ page }) => {
  await openAlice(page);
  await page.getByRole("button", { name: "Open Weekend crew in split view", exact: true }).click();
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.storeWithoutSocket(3201, 32, "Said while the socket was down");
    harness.reconnect();
  });
  await expect(secondary.getByText("Said while the socket was down", { exact: true })).toBeVisible();
  await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
});

test("secondary refresh preserves its composer and both panes send to their own channel", async ({ page }) => {
  await openAlice(page);
  await page.getByRole("button", { name: "Open Weekend crew in split view", exact: true }).click();
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
  const groupComposer = secondary.locator('[contenteditable="true"]');
  await groupComposer.fill("A draft for the group");
  await groupComposer.evaluate((element) => {
    (element as HTMLElement).dataset.splitDraftIdentity = "preserved";
  });
  await deferGroupReload(page);
  await expect(groupComposer).toHaveAttribute("data-split-draft-identity", "preserved");
  await expect(groupComposer).toHaveText("A draft for the group");
  await page.evaluate(() => (window as any).shellHarness.releaseMessages(32));
  await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
  await expect(groupComposer).toHaveAttribute("data-split-draft-identity", "preserved");
  await expect(groupComposer).toHaveText("A draft for the group");

  await primary.locator('[contenteditable="true"]').fill("Only Alice should receive this");
  await primary.locator('[contenteditable="true"]').press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
    .toContainEqual({ channelId: 30, content: "Only Alice should receive this" });
  await expect(groupComposer).toHaveText("A draft for the group");
  await groupComposer.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
    .toContainEqual({ channelId: 32, content: "A draft for the group" });
  await expect(primary.getByText("Only Alice should receive this", { exact: true })).toBeVisible();
  await expect(secondary.getByText("Only Alice should receive this", { exact: true })).toHaveCount(0);
  await expect(secondary.getByText("A draft for the group", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.voiceLeaves.length)).toBe(0);
});
