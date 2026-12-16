import { expect, test, type Page } from "./test";

const selected = (page: Page) => page.evaluate(() => (window as any).shellHarness.selectedChannelId);
const calls = (page: Page) => page.evaluate(() => (window as any).shellHarness.friendRequestCalls);
const sidebar = (page: Page) => page.getByRole("complementary", { name: "Friends and conversations", exact: true });
const homeRow = (page: Page) => sidebar(page).getByRole("button", { name: /^Friends Home/ });
const requests = (page: Page) => page.getByRole("region", { name: /^(Friend|Sent) requests/ });
const card = (page: Page, name: string) => requests(page).getByRole("listitem", { name, exact: true });
const friendNames = (page: Page) => page.locator(".shell-friend-list .shell-conversation-copy strong");

/** the shell with people asking to be friends (or, with `extra` empty, nobody), on the friends home */
async function open(page: Page, extra = "&friendRequests") {
  page.on("pageerror", (error) => console.error("Shell fixture:", error.stack));
  await page.goto(`/tests/regression/shell.html?voice&review${extra}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: /^Friends/ })
    .click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
}

test("incoming requests lead the friends home, newest first, and are counted beside it", async ({ page }) => {
  await open(page);
  const labels = () =>
    requests(page)
      .getByRole("listitem")
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  await expect
    .poll(labels)
    .toEqual(["Friend request from Rae", "Friend request from Nora", "Friend request from Quinn"]);
  const rae = card(page, "Friend request from Rae");
  await expect(rae).toContainText("@rae · 5 minutes ago");
  await expect(card(page, "Friend request from Quinn")).toContainText("2 days ago");
  // what you sent waits behind its own button rather than crowding the ones to answer
  await expect(card(page, "Friend request to Sam")).toHaveCount(0);
  await expect(homeRow(page)).toHaveAttribute("aria-current", "page");
  await expect(homeRow(page).getByLabel("3 friend requests", { exact: true })).toBeVisible();

  // one arriving while the page is open goes to the front
  await page.evaluate(() => (window as any).shellHarness.requestFriendship(8));
  await expect
    .poll(labels)
    .toEqual([
      "Friend request from Tess",
      "Friend request from Rae",
      "Friend request from Nora",
      "Friend request from Quinn",
    ]);
  await expect(card(page, "Friend request from Tess")).toContainText("just now");
  await expect(homeRow(page).getByLabel("4 friend requests", { exact: true })).toBeVisible();
});

test("with no requests the friends home starts with the people, and nothing is counted", async ({ page }) => {
  await open(page, "");
  await expect(requests(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Sent requests/ })).toHaveCount(0);
  await expect(sidebar(page).getByRole("button", { name: "Friends Home", exact: true })).toBeVisible();
  await expect(friendNames(page)).toHaveText(["Alice", "Bob"]);
});

test("Accept & chat opens the conversation ready to type, new or already there", async ({ page }) => {
  await open(page);
  await card(page, "Friend request from Quinn").getByRole("button", { name: "Accept & chat", exact: true }).click();
  await expect.poll(() => selected(page)).toBe(33);
  expect(await calls(page)).toEqual([["accept", 501]]);
  await expect(page.locator(".shell-friends-page")).toHaveCount(0);
  await expect(page.locator('.shell-conversation-pane [contenteditable="true"]')).toBeFocused();
  await expect(sidebar(page).locator('.shell-conversation-row[aria-current="page"]')).toContainText("Quinn");

  // someone who already wrote to you keeps that conversation, now out of the Inbox
  await homeRow(page).click();
  await card(page, "Friend request from Nora").getByRole("button", { name: "Accept & chat", exact: true }).click();
  await expect.poll(() => selected(page)).toBe(31);
  await expect(page.locator('.shell-conversation-pane [contenteditable="true"]')).toBeFocused();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.locator(".shell-inbox-page .shell-conversation-row").filter({ hasText: "Nora" })).toHaveCount(0);
});

test("Accept keeps you home with the new friend listed, and a failure leaves the request to try again", async ({
  page,
}) => {
  await open(page);
  await expect(friendNames(page)).toHaveText(["Alice", "Bob"]);
  await card(page, "Friend request from Rae").getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card(page, "Friend request from Rae")).toHaveCount(0);
  await expect(page.getByText("You and Rae are now friends", { exact: true })).toBeVisible();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  expect(await selected(page)).toBe(null);
  // idle counts as around, so Rae comes before Bob
  await expect(friendNames(page)).toHaveText(["Alice", "Rae", "Bob"]);
  // the answered card's place, and focus, pass to the next one
  await expect(
    card(page, "Friend request from Nora").getByRole("button", { name: "Accept & chat", exact: true }),
  ).toBeFocused();

  await page.evaluate(() => (window as any).shellHarness.failNextFriendRequest());
  const nora = card(page, "Friend request from Nora");
  await nora.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("The request could not be answered.", { exact: true })).toBeVisible();
  await expect(nora.getByRole("button", { name: "Accept", exact: true })).toBeEnabled();
  await expect(homeRow(page).getByLabel("2 friend requests", { exact: true })).toBeVisible();
});

test("rejecting takes a request away until none are left", async ({ page }) => {
  await open(page);
  for (const name of ["Quinn", "Rae", "Nora"]) {
    await card(page, `Friend request from ${name}`).getByRole("button", { name: "Reject", exact: true }).click();
    await expect(card(page, `Friend request from ${name}`)).toHaveCount(0);
  }
  expect(await calls(page)).toEqual([
    ["reject", 501],
    ["reject", 502],
    ["reject", 503],
  ]);
  await expect(requests(page)).toHaveCount(0);
  await expect(sidebar(page).getByRole("button", { name: "Friends Home", exact: true })).toBeVisible();
  await expect(friendNames(page)).toHaveText(["Alice", "Bob"]);
  // with nothing left to answer, focus moves on to finding a friend
  await expect(page.getByRole("textbox", { name: "Find a friend", exact: true })).toBeFocused();
});

test("sent requests show on asking, with their count, and can be withdrawn", async ({ page }) => {
  await open(page);
  const sent = page.getByRole("button", { name: /^Sent requests/ });
  await expect(sent).toContainText("1");
  await expect(sent).toHaveAttribute("aria-expanded", "false");
  await sent.click();
  await expect(sent).toHaveAttribute("aria-expanded", "true");
  const sam = card(page, "Friend request to Sam");
  // after the ones waiting on you
  await expect(requests(page).getByRole("listitem").last()).toHaveAttribute("aria-label", "Friend request to Sam");
  await expect(sam).toContainText("Request sent · yesterday");
  await sam.getByRole("button", { name: "Cancel request", exact: true }).click();
  await expect(sam).toHaveCount(0);
  await expect(page.getByText("Friend request to Sam withdrawn", { exact: true })).toBeVisible();
  expect(await calls(page)).toEqual([["remove", 504]]);
  await expect(sent).toHaveCount(0);
});

test("the conversation list stays put between the friends home and a chat", async ({ page }) => {
  await open(page, "");
  const search = sidebar(page).getByRole("textbox", { name: "Find friends and conversations", exact: true });
  const kept = (target: ReturnType<Page["locator"]>) => target.evaluate((element) => !!(element as any).kept);
  await sidebar(page).evaluate((element) => ((element as any).kept = true));
  await search.fill("e");
  await expect(sidebar(page).locator(".shell-conversation-copy strong")).toHaveText(["Alice", "Weekend crew"]);

  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect.poll(() => selected(page)).toBe(30);
  expect(await kept(sidebar(page))).toBe(true);
  await expect(search).toHaveValue("e");
  await expect(homeRow(page)).not.toHaveAttribute("aria-current");
  // pointed at, a row's actions show within its highlight
  const crew = sidebar(page).locator(".shell-conversation-wrapper").filter({ hasText: "Weekend crew" });
  await crew.hover();
  await expect(crew.locator(".shell-conversation-actions")).toHaveCSS("opacity", "1");

  // one chat to the next swaps the conversation, not the panes around it
  await page.locator(".shell-panes").evaluate((element) => ((element as any).kept = true));
  await sidebar(page).locator(".shell-conversation-row").filter({ hasText: "Weekend crew" }).click();
  await expect.poll(() => selected(page)).toBe(32);
  expect(await kept(page.locator(".shell-panes"))).toBe(true);

  await homeRow(page).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await expect(homeRow(page)).toHaveAttribute("aria-current", "page");
  expect(await kept(sidebar(page))).toBe(true);
  await expect(search).toHaveValue("e");

  // closed on the home, it stays closed in the chat opened from there
  await sidebar(page).getByRole("button", { name: "Collapse channels", exact: true }).click();
  await expect(sidebar(page)).toHaveCount(0);
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect.poll(() => selected(page)).toBe(30);
  await expect(sidebar(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Expand channels", exact: true })).toBeVisible();
});

test("on a phone the friends home opens with the conversation drawer closed", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  await expect(page.locator(".shell-sidebar-slot")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Expand channels", exact: true })).toBeVisible();
  await expect(card(page, "Friend request from Rae")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
});

test("the people list filters to who is around and finds anyone by name", async ({ page }) => {
  await open(page, "");
  const filters = page.getByRole("group", { name: "Friend filters", exact: true });
  const onlineTab = filters.getByRole("button", { name: /^Online/ });
  await onlineTab.click();
  await expect(friendNames(page)).toHaveText(["Alice"]);
  await expect(onlineTab).toContainText("1");
  await page.evaluate(() => (window as any).shellHarness.emit("user:status", { userId: 4, activeStatus: "idle" }));
  await expect(friendNames(page)).toHaveText(["Alice", "Bob"]);
  await expect(onlineTab).toContainText("2");
  const search = page.getByRole("textbox", { name: "Find a friend", exact: true });
  await search.fill("bo");
  await expect(friendNames(page)).toHaveText(["Bob"]);
  await search.fill("zz");
  await expect(page.getByText("No matches yet.", { exact: true })).toBeVisible();
});
