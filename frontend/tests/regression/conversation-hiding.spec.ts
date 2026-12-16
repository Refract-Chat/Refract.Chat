import { expect, test, type Page } from "./test";

const friends = (page: Page) =>
  page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
const sidebar = (page: Page) => page.getByRole("complementary", { name: "Friends and conversations", exact: true });
const names = (page: Page) => sidebar(page).locator(".shell-conversation-copy strong");
// the friends home's own list: every friend, whether or not their chat is in view
const friendNames = (page: Page) => page.locator(".shell-friend-list .shell-conversation-copy strong");
const hide = (page: Page, name: string) =>
  page.getByRole("button", { name: `Hide conversation with ${name}`, exact: true });
async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/shell.html?conversationHiding${query}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await friends(page);
}

test("a friend's chat stays hidden after reload and can be reopened without removing the friendship", async ({
  page,
}) => {
  await open(page);
  await hide(page, "Alice").click();
  await expect(names(page)).toHaveText(["Weekend crew", "Nora", "Bob"]);
  await page.reload();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await friends(page);
  await expect(names(page)).toHaveText(["Weekend crew", "Nora", "Bob"]);
  await expect(friendNames(page)).toHaveText(["Alice", "Bob"]);
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  await expect(names(page)).toContainText(["Alice"]);
  expect(await page.evaluate(() => (window as any).shellHarness.visibilityCalls)).toEqual([["show", 30]]);
});

test("sidebar hiding closes the selected chat, supports Undo, and a new message restores it", async ({ page }) => {
  await open(page);
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await hide(page, "Alice").click();
  await expect(page.locator(".shell-friends-page")).toBeVisible();
  await expect(names(page)).toHaveText(["Weekend crew", "Nora", "Bob"]);
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(names(page)).toHaveText(["Alice", "Weekend crew", "Nora", "Bob"]);
  await hide(page, "Alice").click();
  await expect(names(page)).toHaveText(["Weekend crew", "Nora", "Bob"]);
  await page.evaluate(() => (window as any).shellHarness.incoming(30));
  await expect(names(page)).toHaveText(["Alice", "Weekend crew", "Nora", "Bob"]);
});

test("failed hides restore the row and group hiding preserves individual friends", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).shellHarness.failNextConversationHide());
  await hide(page, "Alice").click();
  await expect(page.getByText("Could not hide the conversation. Try again.", { exact: true })).toBeVisible();
  await expect(names(page)).toHaveText(["Alice", "Weekend crew", "Nora", "Bob"]);
  await hide(page, "Weekend crew").click();
  await expect(names(page)).toHaveText(["Alice", "Nora", "Bob"]);
});

test("a two-person chat can be left from its header, with cancellation keeping the chat and call", async ({ page }) => {
  await open(page, "&privateCall=31");
  await sidebar(page).locator(".shell-conversation-row").filter({ hasText: "Nora" }).click();
  const main = page.getByRole("region", { name: "Main conversation" });
  await main.getByRole("button", { name: "Leave chat", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Leave Nora?" });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => (window as any).shellHarness.privateLeaveCalls)).toEqual([]);
  expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([]);
  await expect(names(page)).toContainText(["Nora"]);

  await main.getByRole("button", { name: "Leave chat", exact: true }).click();
  await dialog.getByRole("button", { name: "Leave chat", exact: true }).click();
  await expect(page.locator(".shell-friends-page")).toBeVisible();
  await expect(names(page)).not.toContainText(["Nora"]);
  expect(await page.evaluate(() => (window as any).shellHarness.privateChannelMembers(31))).toEqual([3]);
  expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([31]);
});

test("a stale member list cannot delete the last member's chat without a second explicit confirmation", async ({
  page,
}) => {
  await open(page);
  // The other members have left on the server, but their socket events have not arrived.
  await page.evaluate(() => (window as any).shellHarness.changePrivateMembers(32, [1]));
  const row = sidebar(page).locator(".shell-conversation-row").filter({ hasText: "Weekend crew" });
  const requestLeave = async () => {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Leave group", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Leave Weekend crew?" })
      .getByRole("button", { name: "Leave group" })
      .click();
  };
  await requestLeave();
  const deletion = page.getByRole("dialog", { name: "Delete Weekend crew?" });
  await expect(deletion).toContainText("permanently removes all its messages and uploaded files");
  await deletion.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => (window as any).shellHarness.privateChannelMembers(32))).toEqual([1]);
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.privateLeaveCalls)).toEqual([
    { channelId: 32, userId: 1, deleteIfLast: false },
  ]);

  await requestLeave();
  await deletion.getByRole("button", { name: "Delete channel", exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.privateChannelMembers(32))).toBeNull();
  expect(await page.evaluate(() => (window as any).shellHarness.privateLeaveCalls.at(-1))).toEqual({
    channelId: 32,
    userId: 1,
    deleteIfLast: true,
  });
});
