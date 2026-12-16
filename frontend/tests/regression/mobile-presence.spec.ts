import { expect, test, type Page } from "./test";

const friendRow = (page: Page, name: string) =>
  page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: name });

test("friends show the mobile platform from their initial records and follow platform-only changes", async ({
  page,
}) => {
  await page.goto("/tests/regression/shell.html?voice&review&mobilePresence");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: /^Friends/ })
    .click();
  const alice = friendRow(page, "Alice");
  const bob = friendRow(page, "Bob");
  await expect(alice.locator(".shell-conversation-copy small")).toHaveText("Online - Mobile");
  await expect(alice.getByLabel("Online - Mobile (Android)", { exact: true })).toBeVisible();
  const mobileGreen = await alice.locator("[data-mobile-platform]").evaluate((badge) => getComputedStyle(badge).color);
  await expect(bob.locator(".shell-conversation-copy small")).toHaveText("Online - Mobile");
  await expect(bob.getByLabel("Online - Mobile (iOS)", { exact: true })).toBeVisible();

  // Both updates retain the same availability and custom status; platform alone must notify subscribers.
  await page.evaluate(() =>
    (window as any).shellHarness.emit("user:status", {
      userId: 2,
      activeStatus: "online",
      mobilePlatform: "ios",
    }),
  );
  await expect(alice.getByLabel("Online - Mobile (iOS)", { exact: true })).toBeVisible();
  await expect(alice.locator('[data-mobile-platform="android"]')).toHaveCount(0);

  await page.evaluate(() =>
    (window as any).shellHarness.emit("user:status", {
      userId: 2,
      activeStatus: "online",
      mobilePlatform: null,
    }),
  );
  await expect(alice.locator(".shell-conversation-copy small")).toHaveText("Online");
  await expect(alice.locator("[data-mobile-platform]")).toHaveCount(0);
  await expect(alice.locator("[data-avatar-shape] > .absolute")).toHaveCSS("background-color", mobileGreen);

  // A stale device field must never make an offline friend look available.
  await page.evaluate(() =>
    (window as any).shellHarness.emit("user:status", {
      userId: 4,
      activeStatus: "offline",
      mobilePlatform: "ios",
    }),
  );
  await expect(bob.locator(".shell-conversation-copy small")).toHaveText("Offline");
  await expect(bob.locator("[data-mobile-platform]")).toHaveCount(0);
  await page
    .getByRole("group", { name: "Friend filters", exact: true })
    .getByRole("button", { name: /^Online/ })
    .click();
  await expect(bob).toHaveCount(0);
  await expect(alice).toBeVisible();
});

test("member panels update mobile badges and keep idle, busy and offline presence accurate", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?channelMembers");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  const member = page.locator('[data-beam-member-list] [data-member-user-id="2"]');
  await expect(member).toContainText("Offline");
  let mobileGreen = "";

  for (const [platform, label] of [
    ["ios", "iOS"],
    ["android", "Android"],
  ]) {
    await page.evaluate(
      (mobilePlatform) =>
        (window as any).regression.deliver("user:status", {
          userId: 2,
          activeStatus: "online",
          mobilePlatform,
        }),
      platform,
    );
    await expect(member.getByText("Online - Mobile", { exact: true })).toBeVisible();
    await expect(member.getByLabel(`Online - Mobile (${label})`, { exact: true })).toBeVisible();
    await expect(member.locator("[data-mobile-platform]")).toHaveCount(1);
    mobileGreen = await member.locator("[data-mobile-platform]").evaluate((badge) => getComputedStyle(badge).color);
  }

  for (const [activeStatus, label] of [
    ["idle", "Away"],
    ["busy", "Busy"],
    ["dnd", "Do Not Disturb"],
    ["offline", "Offline"],
  ]) {
    await page.evaluate(
      (activeStatus) =>
        (window as any).regression.deliver("user:status", {
          userId: 2,
          activeStatus,
          mobilePlatform: "android",
        }),
      activeStatus,
    );
    await expect(member.getByText(label, { exact: true })).toBeVisible();
    await expect(member.locator("[data-mobile-platform]")).toHaveCount(0);
  }

  // Old servers omit the field entirely; that must restore the ordinary online dot too.
  await page.evaluate(() => (window as any).regression.deliver("user:status", { userId: 2, activeStatus: "online" }));
  await expect(member.getByText("Online", { exact: true })).toBeVisible();
  await expect(member.locator("[data-mobile-platform]")).toHaveCount(0);
  await expect(member.locator("[data-avatar-shape] > .absolute")).toHaveCSS("background-color", mobileGreen);
});
