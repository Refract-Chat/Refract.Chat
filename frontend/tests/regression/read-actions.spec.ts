import { expect, test, type Page } from "./test";

async function open(page: Page, extra = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/shell.html?review&serverIcon&alertBadges${extra}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
}

test("one notification aggregates all servers, follows the newest source, then clears", async ({ page }) => {
  await open(page);
  const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
  const notification = dock.locator("[data-dock-server-notification]");
  await page.evaluate(() => (window as any).shellHarness.setUnread(13, 8, 4, 1000));
  await expect(notification).toHaveCount(1);
  await expect(notification).toContainText("Game On");
  await expect(notification.locator("[data-unread-badge]")).toHaveText("@ 9");
  await expect(notification).toHaveAttribute("aria-label", /9 unread across 2 servers/);
  await expect(dock.getByRole("button", { name: "Home", exact: true }).locator("[data-unread-badge]")).toHaveCount(0);
  await page.evaluate(() => (window as any).shellHarness.readOnAnotherDevice(20));
  await expect(notification).toContainText("Sound & Signal");
  await expect(notification.locator("[data-unread-badge]")).toHaveText("@ 8");
  await page.evaluate(() => (window as any).shellHarness.readOnAnotherDevice(13));
  await expect(notification).toHaveCount(0);
});

test("another channel in the current server appears and its notification opens that channel", async ({ page }) => {
  await open(page);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(10);
  await page.evaluate(() => (window as any).shellHarness.readOnAnotherDevice(20));
  const notification = page.locator("[data-dock-server-notification]");
  await expect(notification).toContainText("Sound & Signal");
  await notification.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(13);
});

test("clicking dismisses the notification snapshot immediately through delayed reads and stale summaries", async ({
  page,
}) => {
  await open(page, "&delayedRead");
  const notification = page.locator("[data-dock-server-notification]");
  await expect(notification).toContainText("Game On");
  await page.evaluate(() => {
    const h = (window as any).shellHarness;
    h.deferRead(20);
    h.deferUnreadSummary();
  });
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingUnreadSummary())).toBe(true);
  const countAfterClick = await page.evaluate(async () => {
    document.querySelector<HTMLButtonElement>("[data-dock-server-notification]")!.click();
    await Promise.resolve();
    const count = document.querySelectorAll("[data-dock-server-notification]").length;
    const probe = { insertions: 0, observer: null as MutationObserver | null };
    probe.observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (
            node instanceof Element &&
            (node.matches("[data-dock-server-notification]") || node.querySelector("[data-dock-server-notification]"))
          )
            probe.insertions++;
    });
    probe.observer.observe(document.querySelector('[aria-label="Main navigation"]')!, {
      childList: true,
      subtree: true,
    });
    (window as any).readBadgeProbe = probe;
    return count;
  });
  expect(countAfterClick).toBe(0);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingReadLoads())).toContain(20);
  expect(await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[20])).toBe(1);
  await page.evaluate(() => (window as any).shellHarness.releaseUnreadSummary());
  await page.evaluate(() => (window as any).shellHarness.refreshUnread());
  await expect(notification).toHaveCount(0);

  // A message already being viewed cannot revive the dismissed older sources.
  await page.evaluate(() => {
    (window as any).shellHarness.notifyServer(20, 9000);
    document.querySelector<HTMLButtonElement>('[aria-label="Main navigation"] button[aria-label="Home"]')!.click();
  });
  await expect(notification).toHaveCount(0);
  await page.evaluate(() => (window as any).shellHarness.releaseRead(20));
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[20])).toBe(0);
  await page.evaluate(() => (window as any).shellHarness.refreshUnread());
  await expect(notification).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[13])).toBe(1);
  expect(await page.evaluate(() => (window as any).shellHarness.markServerReadCalls)).toEqual([]);
  expect(await page.evaluate(() => (window as any).readBadgeProbe.insertions)).toBe(0);
  await page.evaluate(() => (window as any).readBadgeProbe.observer.disconnect());

  // A genuinely new event restores it even when its timestamp is unchanged.
  await page.evaluate(() => (window as any).shellHarness.notifyServer(13, 1000));
  await expect(notification).toContainText("Sound & Signal");
  await expect(notification).toHaveCount(1);
});

test("muted server activity cannot revive a dismissed older notification", async ({ page }) => {
  await open(page);
  const notification = page.locator("[data-dock-server-notification]");
  await expect(notification).toContainText("Game On");
  await notification.click();
  await expect(notification).toHaveCount(0);
  await page.evaluate(() => {
    const h = (window as any).shellHarness;
    h.emit("user:notification:setting:updated", { server: { serverId: 1, muted: true } });
    h.notifyServer(13, 9000);
  });
  await expect(notification).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).shellHarness.emit("user:notification:setting:updated", { server: { serverId: 1, muted: false } }),
  );
  await expect(notification).toHaveCount(0);
  await page.evaluate(() => (window as any).shellHarness.notifyServer(13, 9000));
  await expect(notification).toContainText("Sound & Signal");
});

test("the connected server combines its notifications while other servers retain a separate badge", async ({
  page,
}) => {
  await open(page, "&voice");
  const connected = page.locator("[data-dock-server]:not([data-dock-server-notification])");
  const notification = page.locator("[data-dock-server-notification]");
  await expect(connected).toContainText("Sound & Signal");
  await expect(connected.locator("[data-unread-badge]")).toHaveText("1");
  await expect(notification).toContainText("Game On");
  await page.evaluate(() => (window as any).shellHarness.notifyServer(13, 9000));
  await expect(connected.locator("[data-unread-badge]")).toHaveText("2");
  await expect(notification).toContainText("Game On");
  await expect(notification.locator("[data-unread-badge]")).toHaveText("1");
  await expect(notification).toHaveAttribute("aria-label", /1 unread across 1 server/);
  await expect(notification).toHaveCount(1);
  await connected.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(13);
  await expect(connected.locator("[data-unread-badge]")).toHaveCount(0);
  await expect(notification).toHaveCount(1);
  await notification.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(20);
});

test("a connected server's mention stays on its existing badge and survives dismissing other servers", async ({
  page,
}) => {
  await open(page, "&voice&delayedRead");
  await page.evaluate(() => (window as any).shellHarness.setUnread(13, 4, 2, 9000));
  const connected = page.locator("[data-dock-server]:not([data-dock-server-notification])");
  const notification = page.locator("[data-dock-server-notification]");
  await expect(connected.locator("[data-unread-badge]")).toHaveText("@ 4");
  await notification.click();
  await expect(notification).toHaveCount(0);
  await expect(connected.locator("[data-unread-badge]")).toHaveText("@ 4");
  await page.evaluate(() => (window as any).shellHarness.deferRead(13));
  await connected.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(13);
  await expect(connected.locator("[data-unread-badge]")).toHaveCount(0);
  await page.evaluate(() => (window as any).shellHarness.refreshUnread());
  await expect(connected.locator("[data-unread-badge]")).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await page.evaluate(() => (window as any).shellHarness.notifyServer(13, 9000));
  await expect(connected.locator("[data-unread-badge]")).toHaveText("@ 5");
  await expect(page.locator("[data-dock-server]")).toHaveCount(1);
  await page.evaluate(() => (window as any).shellHarness.releaseRead(13));
});

test("the connected server has one badge when it is the only server with notifications", async ({ page }) => {
  await open(page, "&voice");
  const connected = page.locator("[data-dock-server]:not([data-dock-server-notification])");
  await page.evaluate(() => (window as any).shellHarness.readOnAnotherDevice(20));
  await expect(page.locator("[data-dock-server-notification]")).toHaveCount(0);
  await expect(page.locator("[data-dock-server]")).toHaveCount(1);
  await expect(connected.locator("[data-unread-badge]")).toHaveText("1");
  await page.evaluate(() => (window as any).shellHarness.readOnAnotherDevice(13));
  await expect(connected.locator("[data-unread-badge]")).toHaveCount(0);
  await expect(connected).toBeVisible();
});

// The message's timestamp runs ahead of this device's clock, so only the arrival itself,
// not the dismissal time, can date it. Dismissing before the unread refresh still lists
// the read channel; dismissing after it (as a slow runner did) finds it already dropped.
for (const refreshFirst of [false, true]) {
  test(`stale unread summaries cannot revive old activity in another channel of the dismissed connected server${refreshFirst ? " after a refresh drops it" : ""}`, async ({
    page,
  }) => {
    await open(page, "&voice&delayedRead");
    const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
    const connected = dock.locator("[data-dock-server]:not([data-dock-server-notification])");
    await dock.getByRole("button", { name: "Home", exact: true }).click();
    const at = Date.now() + 60_000;
    await page.evaluate(
      async ({ at, refreshFirst }) => {
        const h = (window as any).shellHarness;
        h.notifyServer(10, at);
        h.readOnAnotherDevice(10);
        h.deferRead(13);
        if (refreshFirst) await h.refreshUnread();
      },
      { at, refreshFirst },
    );
    await expect(connected.locator("[data-unread-badge]")).toHaveText("1");
    await connected.click();
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(13);
    await expect(connected.locator("[data-unread-badge]")).toHaveCount(0);
    await dock.getByRole("button", { name: "Home", exact: true }).click();
    await page.evaluate((at) => (window as any).shellHarness.setUnread(10, 1, 0, at), at);
    await expect(connected.locator("[data-unread-badge]")).toHaveCount(0);
    await expect(dock.locator("[data-dock-server-notification]")).toContainText("Game On");
    await page.evaluate(() => (window as any).shellHarness.releaseRead(13));
  });
}

for (const edge of ["top", "bottom"] as const) {
  test(`long names fit inside ${edge} dock buttons and retain their full accessible names`, async ({ page }) => {
    await page.addInitScript((edge) => {
      localStorage.setItem("refract:fusion-dock", JSON.stringify({ pinned: true, edge, side: "left" }));
    }, edge);
    await open(page, "&voice&longDockNames");
    const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
    const directName = "AliceWithAnExtremelyLongUnbrokenDisplayName";
    const direct = dock.getByRole("button", { name: `Direct message from ${directName}`, exact: true });
    await expect(direct).toHaveAttribute("title", `Direct message from ${directName}`);
    for (const button of [direct, dock.locator("[data-dock-server]").first()]) {
      const label = button.locator(".shell-dock-label");
      await expect(label).toBeVisible();
      // A server button pops in scaled. Let it settle, then read both boxes in one frame:
      // two separate reads mid-animation compare the label and its button at different scales.
      await button.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
      const [bounds, labelBounds] = await button.evaluate((element) =>
        [element, element.querySelector(".shell-dock-label")!].map((node) => node.getBoundingClientRect().toJSON()),
      );
      expect(labelBounds.x).toBeGreaterThanOrEqual(bounds.x);
      expect(labelBounds.x + labelBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      expect(await label.evaluate((element) => getComputedStyle(element).textOverflow)).toBe("ellipsis");
      expect(await label.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    }
  });
}

test("a pinned server badge clears promptly when its unloaded channel is read elsewhere", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [2] }));
  });
  await open(page, "&serverFavourites");
  const pin = page.locator('[data-top-bar-server="2"]');
  await expect(pin.locator("[data-unread-badge]")).toHaveText("1");
  await page.evaluate(() => {
    const h = (window as any).shellHarness;
    h.deferUnreadSummary();
    h.readOnAnotherDevice(20);
    h.releaseUnreadSummary();
  });
  await expect(pin.locator("[data-unread-badge]")).toHaveCount(0);
});

test("continuous reads do not starve unread roll-ups for another server", async ({ page }) => {
  await open(page, "&slowUnread");
  const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
  const server = dock.locator("[data-dock-server-notification]");
  await expect(server).toContainText("Game On");
  await page.evaluate(() => {
    const h = (window as any).shellHarness;
    h.deferUnreadSummary();
    h.readOnAnotherDevice(20);
    h.releaseUnreadSummary();
    setInterval(() => (window as any).shellHarness.readOnAnotherDevice(10), 40);
  });
  await expect(server).toContainText("Sound & Signal");
});

test("DM and group menus can mark all their messages as read without opening them", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).shellHarness.setUnread(32, 2));
  const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
  await dock.getByRole("button", { name: "Home", exact: true }).click();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  const group = page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Weekend crew" });
  await expect(group.getByLabel("2 unread", { exact: true })).toBeVisible();
  await group.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect(group.getByLabel("2 unread", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).shellHarness.setUnread(30, 1));
  await dock.getByRole("button", { name: "Direct message from Alice", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "Friends and conversations" });
  await sidebar.getByRole("button", { name: "Friends Home", exact: true }).click();
  await page.evaluate(() => (window as any).shellHarness.setUnread(30, 1));
  const alice = sidebar.locator(".shell-conversation-row").filter({ hasText: "Alice" });
  await alice.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect(alice.getByLabel("1 unread", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBeNull();
});

test("bulk read actions clear conversations and all servers", async ({ page }) => {
  await open(page);
  const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
  await dock.getByRole("button", { name: "Home", exact: true }).click();
  await page.getByRole("button", { name: "Mark all servers as read", exact: true }).click();
  await expect(page.getByRole("button", { name: "Mark all servers as read", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).shellHarness.markServerReadCalls)).toEqual([1, 2]);
  await dock.getByRole("button", { name: "Friends", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "Friends and conversations" });
  await sidebar.getByRole("button", { name: "Friends Home", exact: true }).click();
  await page.evaluate(() => (window as any).shellHarness.setUnread(32, 2));
  await sidebar.getByRole("button", { name: "Mark all conversations as read", exact: true }).click();
  await expect(sidebar.getByRole("button", { name: "Mark all conversations as read", exact: true })).toBeDisabled();
  await expect(
    sidebar.locator(".shell-conversation-row").filter({ hasText: "Weekend crew" }).getByLabel("2 unread"),
  ).toHaveCount(0);
});

test("right-clicking the locked server notification marks all represented servers as read", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("refract:fusion-dock", JSON.stringify({ pinned: true, edge: "bottom" })),
  );
  await open(page);
  const notification = page.locator("[data-dock-server-notification]");
  await expect(notification).toContainText("Game On");
  await notification.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Undock", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Mark all server notifications as read", exact: true }).click();
  await expect(notification).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => [...(window as any).shellHarness.markServerReadCalls].sort()))
    .toEqual([1, 2]);
  const counts = await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts());
  expect(counts[13]).toBe(0);
  expect(counts[20]).toBe(0);
  expect(counts[30]).toBe(1);
  expect(counts[31]).toBe(1);
});

test("Friends context menu marks DMs and groups as read without clearing server notifications", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("refract:fusion-dock", JSON.stringify({ pinned: true, edge: "bottom" })),
  );
  await open(page);
  await page.evaluate(() => (window as any).shellHarness.setUnread(32, 2));
  const friends = page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true });
  await friends.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Undock", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Mark all conversations as read", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const counts = (window as any).shellHarness.unreadFixtureCounts();
        return [counts[30], counts[31], counts[32]];
      }),
    )
    .toEqual([0, 0, 0]);
  const counts = await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts());
  expect(counts[13]).toBe(1);
  expect(counts[20]).toBe(1);
  await expect(page.locator("[data-dock-server-notification]")).toBeVisible();
  await friends.focus();
  await friends.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Mark all conversations as read", exact: true })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "Undock", exact: true })).toHaveCount(0);
});

test("a direct-message notification context menu clears only that conversation", async ({ page }) => {
  await open(page);
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  await navigation.getByRole("button", { name: "Direct message from Alice", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect(navigation.getByRole("button", { name: "Direct message from Alice", exact: true })).toHaveCount(0);
  await expect(navigation.getByRole("button", { name: "Direct message from Nora", exact: true })).toBeVisible();
  const counts = await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts());
  expect(counts[30]).toBe(0);
  expect(counts[31]).toBe(1);
  expect(counts[13]).toBe(1);
  expect(counts[20]).toBe(1);
});

test("right-clicking a pinned server badge clears that server without clearing other pins", async ({ page }) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [1, 2] })),
  );
  await open(page, "&serverFavourites");
  const pin = page.locator('[data-top-bar-server="1"]');
  const badge = (await pin.locator("[data-unread-badge]").boundingBox())!;
  await page.mouse.click(badge.x + badge.width / 2, badge.y + badge.height / 2, { button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect(pin.locator("[data-unread-badge]")).toHaveCount(0);
  await expect(page.locator('[data-top-bar-server="2"] [data-unread-badge]')).toHaveText("1");
  expect(await page.evaluate(() => (window as any).shellHarness.markServerReadCalls)).toEqual([1]);
});

test("a server in pinned overflow has the same right-click read action", async ({ page }) => {
  await page.setViewportSize({ width: 500, height: 800 });
  await page.addInitScript(() =>
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [1, 2] })),
  );
  await open(page, "&serverFavourites");
  await page.getByRole("button", { name: "Top bar servers", exact: true }).click();
  await page.getByRole("menuitem", { name: /Game On/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[20])).toBe(0);
  expect(await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[13])).toBe(1);
});

test("right-clicking a server card's activity area opens its server menu", async ({ page }) => {
  await open(page);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await page
    .locator(".shell-server-card")
    .filter({ hasText: "Game On" })
    .locator(".shell-server-summary")
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[20])).toBe(0);
  expect(await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[13])).toBe(1);
});

test("a server in the command launcher exposes the same read action", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Game On", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[20])).toBe(0);
  expect(await page.evaluate(() => (window as any).shellHarness.unreadFixtureCounts()[13])).toBe(1);
});
