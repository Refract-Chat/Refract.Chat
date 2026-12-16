import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

const snapshot = (page: Page) => page.evaluate(() => (window as any).accountTest.snapshot());
async function open(page: Page) {
  await page.goto("/tests/regression/account-session.html");
  await expect
    .poll(async () =>
      page.evaluate(() => !!(window as any).accountTest?.auth && !(window as any).accountTest.auth.isLoading),
    )
    .toBe(true);
}
async function login(page: Page, userId: number) {
  expect(await page.evaluate((id) => (window as any).accountTest.auth.login(String(id), "password"), userId)).toBe(
    true,
  );
  await expect.poll(async () => (await snapshot(page)).loading).toBe(false);
}
async function settleRender(page: Page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test("account changes clear cached data; refreshing the same account preserves it", async ({ page }) => {
  await open(page);
  await login(page, 1);
  await page.evaluate(() => {
    const data = (window as any).accountTest.data;
    data.selectServer(1);
    data.selectChannel(10);
  });
  await expect.poll(async () => (await snapshot(page)).messages).toEqual(["private-1"]);
  const first = await snapshot(page);
  expect(first.previousPeer).toBe(11);
  await page.evaluate(() => (window as any).accountTest.auth.refreshUser());
  expect((await snapshot(page)).mount).toBe(first.mount);
  expect((await snapshot(page)).messages).toEqual(["private-1"]);
  await page.evaluate(() => (window as any).accountTest.auth.logout());
  await expect.poll(async () => (await snapshot(page)).servers).toEqual([]);
  expect((await snapshot(page)).messages).toEqual([]);
  await login(page, 2);
  await page.evaluate(() => {
    const data = (window as any).accountTest.data;
    data.selectServer(2);
    data.selectChannel(20);
  });
  await expect.poll(async () => (await snapshot(page)).messages).toEqual(["private-2"]);
  expect((await snapshot(page)).previousPeer).toBeNull();
});

test("an earlier account's delayed workspace response cannot replace the next account", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).accountTest.delayServers = true;
    void (window as any).accountTest.auth.login("1", "password");
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.waitingServers)).toBe(true);
  await page.evaluate(() => (window as any).accountTest.auth.logout());
  await login(page, 2);
  await page.evaluate(() => (window as any).accountTest.releaseServers());
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.serverResponses)).toContain(1);
  await settleRender(page);
  await expect.poll(async () => (await snapshot(page)).servers).toEqual([2]);
  expect((await snapshot(page)).previousPeer).toBeNull();
});

test("password and OAuth logins both fail cleanly when profile hydration fails", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).accountTest.failHydration = true;
  });
  expect(await page.evaluate(() => (window as any).accountTest.auth.login("1", "password"))).toBe(false);
  await expect.poll(async () => (await snapshot(page)).authenticated).toBe(false);
  expect(
    await page.evaluate(() => (window as any).accountTest.auth.completeOAuthLogin("provider", "code", "state")),
  ).toBeTruthy();
  await expect.poll(async () => (await snapshot(page)).authenticated).toBe(false);
  expect((await snapshot(page)).userId).toBeNull();
});

test("late authentication hydration cannot restore a signed-out account", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).accountTest.delayHydration = true;
    (window as any).accountTest.loginAttempt = (window as any).accountTest.auth.login("1", "password");
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.waitingHydration)).toBe(true);
  await page.evaluate(() => (window as any).accountTest.auth.logout());
  await page.evaluate(() => (window as any).accountTest.releaseHydration());
  expect(await page.evaluate(() => (window as any).accountTest.loginAttempt)).toBe(false);
  await settleRender(page);
  await expect.poll(async () => (await snapshot(page)).authenticated).toBe(false);
  expect((await snapshot(page)).userId).toBeNull();
});

test("unread focus refreshes run only for the signed-in account", async ({ page }) => {
  await open(page);
  await settleRender(page);
  expect(
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      return (window as any).accountTest.unreadRequests;
    }),
  ).toEqual([]);

  await login(page, 2);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.unreadRequests)).toContain(2);
  const beforeFocus = await page.evaluate(() => (window as any).accountTest.unreadRequests.length);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.unreadRequests.length))
    .toBeGreaterThan(beforeFocus);

  await page.evaluate(() => (window as any).accountTest.auth.logout());
  await expect.poll(async () => (await snapshot(page)).authenticated).toBe(false);
  await settleRender(page);
  const beforeLogoutFocus = await page.evaluate(() => (window as any).accountTest.unreadRequests.length);
  expect(
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      return (window as any).accountTest.unreadRequests.length;
    }),
  ).toBe(beforeLogoutFocus);
  expect(await page.evaluate(() => (window as any).accountTest.unreadRequests)).not.toContain(0);
});

clockTest("unread badges and emoji packs follow and save the actual account preferences", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.unreadCounts = { 20: 3 };
    c.emojiPacks = [
      {
        id: 1,
        guid: "pack",
        name: "Pack",
        slug: "pack",
        serverId: 0,
        position: 0,
        createdBy: null,
        createdAt: 0,
        updatedAt: 0,
        emojis: [],
      },
    ];
  });
  await login(page, 2);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.data.unreadByChannel)).toEqual({ 20: 3 });
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.data.enabledEmojiPacks.map((pack: any) => pack.slug)))
    .toEqual(["pack"]);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.prefs.updatePreferences({ enableUnreadBadge: false });
    c.data.setEmojiPackEnabled("pack", false);
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.data.unreadByChannel)).toEqual({});
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.data.enabledEmojiPacks)).toEqual([]);
  await page.clock.runFor(1000);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).accountTest.saves.map((save: any) => ({
          owner: save.owner,
          disabled: save.preferences.disabledEmojiPacks,
          badges: save.preferences.enableUnreadBadge,
        })),
      ),
    )
    .toEqual([{ owner: 2, disabled: ["pack"], badges: false }]);
  await page.evaluate(() =>
    (window as any).accountTest.prefs.updatePreferences({ enableUnreadBadge: true, disabledEmojiPacks: [] }),
  );
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.data.unreadByChannel)).toEqual({ 20: 3 });
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.data.enabledEmojiPacks.map((pack: any) => pack.slug)))
    .toEqual(["pack"]);
});

clockTest("a pending preference debounce is cancelled at logout", async ({ page }) => {
  await open(page);
  await login(page, 1);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.prefs.updatePreferences({ colorTheme: "pending" });
    c.auth.logout();
  });
  await login(page, 2);
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => (window as any).accountTest.saves)).toEqual([]);
});

clockTest("refreshing the account preserves preference edits waiting for the debounce", async ({ page }) => {
  await open(page);
  await login(page, 1);
  await page.evaluate(() => (window as any).accountTest.prefs.updatePreferences({ colorTheme: "pending edit" }));
  await page.evaluate(() => (window as any).accountTest.auth.refreshUser());
  expect(await page.evaluate(() => (window as any).accountTest.prefs.preferences.colorTheme)).toBe("pending edit");
  await page.clock.runFor(1000);
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.saves[0]?.preferences.colorTheme))
    .toBe("pending edit");
});

test("refreshing the account preserves preference edits while their save is in flight", async ({ page }) => {
  await open(page);
  await login(page, 1);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.delaySave = true;
    c.prefs.updatePreferences({ colorTheme: "saving edit" }, { immediate: true });
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.saves.length)).toBe(1);
  await page.evaluate(() => (window as any).accountTest.auth.refreshUser());
  expect(await page.evaluate(() => (window as any).accountTest.prefs.preferences.colorTheme)).toBe("saving edit");
  await page.evaluate(() => (window as any).accountTest.releaseSave());
});

test("preference writes remain ordered and in-flight saves are aborted on logout", async ({ page }) => {
  await open(page);
  await login(page, 1);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.delaySave = true;
    c.prefs.updatePreferences({ colorTheme: "first" }, { immediate: true });
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.saves.length)).toBe(1);
  await page.evaluate(() =>
    (window as any).accountTest.prefs.updatePreferences({ colorTheme: "second" }, { immediate: true }),
  );
  expect(await page.evaluate(() => (window as any).accountTest.saves.length)).toBe(1);
  await page.evaluate(() => (window as any).accountTest.releaseSave());
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.saves.map((save: any) => save.preferences.colorTheme)))
    .toEqual(["first", "second"]);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.delaySave = true;
    c.prefs.updatePreferences({ colorTheme: "third" }, { immediate: true });
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.saves.length)).toBe(3);
  await page.evaluate(() => (window as any).accountTest.auth.logout());
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.saves[2].aborted)).toBe(true);
});

clockTest("a completed preference save preserves a newer edit through an account refresh", async ({ page }) => {
  await open(page);
  await login(page, 1);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.delaySave = true;
    c.prefs.updatePreferences({ colorTheme: "first edit" }, { immediate: true });
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.saves.length)).toBe(1);
  await page.evaluate(() => (window as any).accountTest.prefs.updatePreferences({ colorTheme: "second edit" }));
  await page.evaluate(() => (window as any).accountTest.releaseSave());
  await page.evaluate(() => (window as any).accountTest.auth.refreshUser());
  expect(await page.evaluate(() => (window as any).accountTest.prefs.preferences.colorTheme)).toBe("second edit");
  await page.clock.runFor(1000);
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.saves[1]?.preferences.colorTheme))
    .toBe("second edit");
});

clockTest("renewing the same account's session reschedules its pending preference save", async ({ page }) => {
  await open(page);
  await login(page, 1);
  const previousToken = await page.evaluate(() => (window as any).accountTest.auth.token);
  await page.evaluate(() => (window as any).accountTest.prefs.updatePreferences({ colorTheme: "before renewal" }));
  await page.clock.setSystemTime(new Date(await page.evaluate(() => Date.now() + 2000)));
  await page.evaluate(() => (window as any).accountTest.auth.login("1", "password"));
  expect(await page.evaluate(() => (window as any).accountTest.auth.token)).not.toBe(previousToken);
  await page.clock.runFor(1000);
  await expect
    .poll(() => page.evaluate(() => (window as any).accountTest.saves[0]?.preferences.colorTheme))
    .toBe("before renewal");
});

test("creating another server with the same name returns the new server", async ({ page }) => {
  await open(page);
  await login(page, 1);
  expect(await page.evaluate(async () => (await (window as any).accountTest.data.createServer("Same name")).id)).toBe(
    99,
  );
});

test("an old interstitial response cannot replace a later signed-in account", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).accountTest.requireApproval = true;
  });
  expect(await page.evaluate(() => (window as any).accountTest.auth.login("1", "password"))).toBe(false);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.statusRequests.length)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.auth.logout();
    c.requireApproval = false;
  });
  await login(page, 2);
  await page.evaluate(() => (window as any).accountTest.approve());
  await expect.poll(async () => (await snapshot(page)).userId).toBe(2);
  expect((await snapshot(page)).servers).toEqual([2]);
});

test("approval completes authentication across the account boundary without another poll", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).accountTest.requireApproval = true;
  });
  await page.evaluate(() => (window as any).accountTest.auth.login("1", "password"));
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.statusRequests.length)).toBeGreaterThan(0);
  await page.evaluate(() => (window as any).accountTest.approve());
  await expect.poll(async () => (await snapshot(page)).userId).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.auth.interstitial)).toBeNull();
  expect(await page.evaluate(() => (window as any).accountTest.statusRequests.length)).toBe(0);
});

clockTest("starting another login invalidates approval while its response is still pending", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).accountTest.requireApproval = true;
  });
  await page.evaluate(() => (window as any).accountTest.auth.login("1", "password"));
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.statusRequests.length)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const c = (window as any).accountTest;
    c.requireApproval = false;
    c.delayLogin = true;
    void c.auth.login("2", "password");
  });
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.waitingLogin)).toBe(true);
  await page.evaluate(() => (window as any).accountTest.approve());
  await page.clock.runFor(3000);
  expect((await snapshot(page)).userId).toBeNull();
  expect((await snapshot(page)).authenticated).toBe(false);
  await page.evaluate(() => (window as any).accountTest.releaseLogin());
  await expect.poll(async () => (await snapshot(page)).userId).toBe(2);
});
