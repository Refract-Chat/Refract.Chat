import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

test.beforeEach(async ({ page }) => {
  // Any unmocked backend request is a test failure, never a real API call.
  await page.route("**/api/**", (route) => route.abort());
});

/** The fixture at its first channel, loaded once, with whatever the test needs in its query. */
async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/index.html${query}`);
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.getByTestId("messages")).toContainText("1000");
}

test("the top-right X dismisses a message notification without opening or reading its conversation", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.emit(3002));
  const card = page.locator("[data-message-toast]");
  const dismiss = card.getByRole("button", { name: "Dismiss notification" });
  await expect(dismiss).toBeVisible();
  const placement = await dismiss.evaluate((button) => {
    const close = button.getBoundingClientRect();
    const card = button.closest("[data-message-toast]")!.getBoundingClientRect();
    return { top: close.top - card.top, right: card.right - close.right };
  });
  expect(placement.top).toBeGreaterThanOrEqual(0);
  expect(placement.top).toBeLessThan(12);
  expect(placement.right).toBeGreaterThanOrEqual(0);
  expect(placement.right).toBeLessThan(12);
  // with no shell to open it beside anything, the corner opposite offers nothing
  await expect(card.getByRole("button", { name: "Open in split view" })).toHaveCount(0);
  await dismiss.click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("channel")).toHaveText("10");
  await expect(page.getByTestId("badge")).toHaveText("1");
});

test("the corner opposite the X opens a message notification beside the conversation on screen", async ({ page }) => {
  await open(page, "?splitToasts");
  await page.evaluate(() => (window as any).regression.emit(3002));
  const card = page.locator("[data-message-toast]");
  const split = card.getByRole("button", { name: "Open in split view", exact: true });
  await expect(split).toBeVisible();
  // settled before it is measured: the toast slides in
  await split.click({ trial: true });
  const layout = await split.evaluate((button) => {
    const card = button.closest("[data-message-toast]")!;
    const box = (element: Element) => element.getBoundingClientRect();
    const [corner, whole, close] = [
      box(button),
      box(card),
      box(card.querySelector('[aria-label="Dismiss notification"]')!),
    ];
    const avatar = box(card.querySelector(":scope > div.pointer-events-none > :first-child")!);
    return {
      top: corner.top - whole.top,
      left: corner.left - whole.left,
      // mirrors the X: the same size, as far from its own edge
      mirrored: Math.abs(corner.left - whole.left - (whole.right - close.right)) < 1 && corner.width === close.width,
      clearOfAvatar: corner.right <= avatar.left || corner.bottom <= avatar.top,
    };
  });
  expect(layout.top).toBeGreaterThanOrEqual(0);
  expect(layout.top).toBeLessThan(12);
  expect(layout.left).toBeGreaterThanOrEqual(0);
  expect(layout.left).toBeLessThan(12);
  expect(layout.mirrored).toBe(true);
  expect(layout.clearOfAvatar).toBe(true);

  await split.click();
  await expect(card).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.splitRequests)).toEqual([30]);
  // the conversation on screen stays where it is
  await expect(page.getByTestId("channel")).toHaveText("10");

  // the rest of the card still opens the conversation itself
  await page.evaluate(() => (window as any).regression.emit(3003));
  await card
    .getByRole("button", { name: "Open conversation with peer", exact: true })
    .click({ position: { x: 150, y: 40 } });
  await expect(page.getByTestId("channel")).toHaveText("30");
  expect(await page.evaluate(() => (window as any).regression.splitRequests)).toEqual([30]);
});

test.describe("narrow notification layout", () => {
  test.use({ viewport: { width: 600, height: 800 } });

  test("a window too narrow for two conversations side by side offers no split from a notification", async ({
    page,
  }) => {
    await open(page, "?splitToasts");
    await page.evaluate(() => (window as any).regression.emit(3002));
    const card = page.locator("[data-message-toast]");
    await expect(card.getByRole("button", { name: "Dismiss notification" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Open in split view" })).toBeHidden();
  });
});

test.describe("touch notification dismissal", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  for (const direction of [-1, 1]) {
    test(`a touch swipe ${direction < 0 ? "left" : "right"} dismisses without opening the message`, async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(() => (window as any).regression.emit(3002));
      const card = page.locator("[data-message-toast]");
      const navigation = card.getByRole("button", { name: "Open conversation with peer" });
      await expect(navigation).toBeVisible();
      // Wait for the toast's entrance animation through a trial click before measuring it.
      await navigation.click({ trial: true });
      const bounds = (await navigation.boundingBox())!;
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + 28;
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) {
        await session.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + direction * step * 16, y }],
        });
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
      await expect(card).toHaveCount(0);
      await expect(page.getByTestId("channel")).toHaveText("10");
      await expect(page.getByTestId("badge")).toHaveText("1");
    });
  }
});

test("dismissing an incoming call closes its notification without joining", async ({ page }) => {
  await open(page, "?desktop&notificationExtras");
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:call:ringing", { channelId: 30, caller: { id: 2, username: "peer" } }),
  );
  const card = page.locator("[data-sonner-toast]").filter({ hasText: "Incoming call" });
  await card.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(card).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
  expect(await page.evaluate(() => (window as any).regression.notifications[0].closed)).toBe(true);
});

clockTest(
  "welcome events notify their audience as Server without urgent reminders and respect mutes",
  async ({ page }) => {
    await open(page, "?desktop&notificationExtras");
    const welcome = {
      serverId: 2,
      createdBy: null,
      author: null,
      systemType: "member_joined",
      content: "Welcome <@user:1> to the server!",
      mentionDirectUserIds: [1],
      mentionRoleUserIds: [],
      mentionEveryone: false,
      isUrgent: true,
      createdAt: await page.evaluate(() => Date.now()),
    };
    const eligible = await page.evaluate((event) => {
      const r = (window as any).regression;
      return {
        target: r.data.shouldNotifyForMessage({ ...event, channelId: 21, mentionUserIds: [1] }),
        other: r.data.shouldNotifyForMessage({ ...event, channelId: 21, mentionUserIds: [2] }),
        deleted: r.data.shouldNotifyForMessage({ ...event, channelId: 21, mentionUserIds: [1], systemType: null }),
      };
    }, welcome);
    expect(eligible).toEqual({ target: true, other: false, deleted: false });
    await page.evaluate((event) => (window as any).regression.emit(2102, 21, 2, [2], event), welcome);
    await page.clock.runFor(200);
    await expect(page.getByTestId("total")).toHaveText("0");
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

    await page.evaluate((event) => (window as any).regression.emit(2103, 21, 2, [1], event), welcome);
    await page.clock.runFor(1000);
    const card = page.locator("[data-sonner-toast]");
    await expect(card).toContainText("Server");
    await expect(card).toContainText("Server 2 · #channel-21");
    await expect(card).toContainText("Welcome @owner to the server!");
    await expect(page.getByTestId("total")).toHaveText("1");
    await expect(page.getByTestId("activity-badge").getByLabel("1 unread", { exact: true })).toBeVisible();
    await expect(page.getByTestId("activity-badge").getByLabel("1 mention", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(1);
    expect(await page.evaluate(() => (window as any).regression.notifications.map((n: any) => n.title))).toEqual([
      "Server in Server 2 · #channel-21",
    ]);
    await page.clock.runFor(31_000);
    await expect(page.getByRole("button", { name: /Urgent from|Open urgent conversation/ })).toHaveCount(0);
    await expect(card).toHaveAttribute("data-removed", "true");
    await page.clock.runFor(500);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(1);

    for (const [index, scope] of ["server", "channel"].entries()) {
      await page.evaluate(
        ({ event, scope, index }) => {
          const r = (window as any).regression;
          r.deliver("user:notification:setting:updated", {
            server: {
              serverId: 2,
              muted: scope === "server",
              mutedUntil: null,
              level: "all",
              suppressEveryone: false,
              suppressRoles: false,
            },
            channel: { channelId: 21, serverId: 2, muted: scope === "channel", mutedUntil: null, level: null },
          });
          r.emit(2104 + index, 21, 2, [1], event);
        },
        { event: welcome, scope, index },
      );
      await page.clock.runFor(500);
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
      expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(1);
      expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);
    }
  },
);

test("mute suppresses sounds, popups and badges immediately without hiding history", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const r = (window as any).regression;
    void r.data.setPeerMuted(2, true);
    r.emit(3002); // same turn, before React has rendered the mute
  });
  await expect(page.getByTestId("badge")).toHaveText("0");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(0);
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(0);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002");
});

test("DND immediately suppresses messages and clears popups; Busy allows notifications", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.emit(3002));
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  const sounds = await page.evaluate(() => (window as any).regression.sounds.length);
  const notifications = await page.evaluate(() => (window as any).regression.notifications.length);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.presence("dnd");
    r.emit(3003);
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(sounds);
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(notifications);
  expect(await page.evaluate(() => (window as any).regression.notifications.every((n: any) => n.closed))).toBe(true);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.presence("busy");
    r.emit(3004);
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
});

test("mute clears existing popups and badges, and unmute restores notifications", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.emit(3002));
  await expect(page.getByTestId("badge")).toHaveText("1");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.notifications.map((n: any) => n.closed)))
    .toEqual([false]);
  await page.evaluate(() => (window as any).regression.data.setPeerMuted(2, true));
  await expect(page.getByTestId("total")).toHaveText("0");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.notifications.map((n: any) => n.closed))).toEqual([true]);
  await page.evaluate(async () => {
    const r = (window as any).regression;
    await r.data.setPeerMuted(2, false);
    r.emit(3003);
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(2);
});

clockTest("DND stops ringing and urgent reminders, including new calls and urgent messages", async ({ page }) => {
  await open(page, "?desktop&notificationExtras");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.deliver("channel:call:ringing", { channelId: 30, caller: { id: 2, username: "peer" } });
    r.emit(3002, 30, 2, undefined, { isUrgent: true });
  });
  await page.clock.runFor(200);
  await expect(page.getByText("Incoming call", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Urgent from peer/ })).toBeVisible();
  await page.clock.runFor(30_000);
  await expect(page.getByRole("button", { name: "Open urgent conversation from peer" })).toBeVisible();
  await page.evaluate(() => (window as any).regression.presence("dnd"));
  await page.clock.runFor(500);
  await expect(page.getByText("Incoming call", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Urgent from peer|Open urgent conversation/ })).toHaveCount(0);
  const before = await page.evaluate(() => ({
    sounds: (window as any).regression.sounds.length,
    notifications: (window as any).regression.notifications.length,
  }));
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.emit(3003, 30, 2, undefined, { isUrgent: true });
    r.deliver("channel:call:ringing", { channelId: 30, caller: { id: 2, username: "peer" } });
  });
  await page.clock.runFor(60_000);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(before.sounds);
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(before.notifications);
  expect(await page.evaluate(() => (window as any).regression.notifications.every((n: any) => n.closed))).toBe(true);
});

test("a mute from another device applies before the next socket event", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.remoteMute(true);
    r.emit(3002);
    r.emit(3102, 31, 3);
  });
  await expect(page.getByTestId("badge")).toHaveText("0");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(1);
});

test("muting removes only that author's server badges and popups", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.getByTestId("channel")).toHaveText("30");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.emit(1002, 10, 2);
    r.emit(1003, 10, 3);
  });
  await expect(page.getByTestId("total")).toHaveText("2");
  await page.evaluate(() => (window as any).regression.data.setPeerMuted(2, true));
  await expect(page.getByTestId("total")).toHaveText("1");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  await expect(page.locator("[data-sonner-toast]")).toContainText("other");
  await page.evaluate(() => (window as any).regression.emit(1004, 10, 2));
  await expect(page.getByTestId("total")).toHaveText("1");
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(2);
});

test("opening a toast fetches history even though its socket message is cached", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.emit(3002));
  const toast = page.locator("[data-sonner-toast]");
  await expect(toast.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
  const preview = toast.locator('[title="message-3002"]');
  await expect(preview).toBeVisible();
  // The preview lets pointer events through to the card's Open button.
  // Click that button at the preview's relative position: locator clicks wait
  // for Sonner to settle without using stale viewport coordinates.
  const position = await preview.evaluate((element) => {
    const card = element.closest("[data-message-toast]")!;
    const button = card.querySelector("button[aria-label^='Open']")!.getBoundingClientRect();
    const text = element.getBoundingClientRect();
    return { x: text.x + text.width / 2 - button.x, y: text.y + text.height / 2 - button.y };
  });
  await toast.getByRole("button", { name: "Open conversation with peer", exact: true }).click({ position });
  await expect(page.getByTestId("channel")).toHaveText("30");
  await expect(page.getByTestId("server")).toHaveText("home");
  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002");
  expect(await page.evaluate(() => (window as any).regression.historyCalls.includes(30))).toBe(true);
});

test("toast resolves another server and keeps the selected channel", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.emit(2102, 21, 2, undefined, { serverId: 2 }));
  await expect(page.locator("[data-sonner-toast]")).toContainText("Server 2 · #channel-21");
  await expect(page.getByTestId("server")).toHaveText("1");
  await expect(page.getByTestId("channel")).toHaveText("10");
  await page.locator("[data-sonner-toast] [data-message-toast]").click({ position: { x: 8, y: 8 } });
  await expect(page.getByTestId("server")).toHaveText("2");
  await expect(page.getByTestId("channel")).toHaveText("21");
  await expect(page.getByTestId("messages")).toHaveText("2100,2101,2102");
});

test("toast refreshes a previously opened channel to fill missed socket messages", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.getByTestId("messages")).toHaveText("3000,3001");
  await page.evaluate(() => (window as any).regression.data.selectChannel(10));
  await expect(page.getByTestId("messages")).toHaveText("1000,1001");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.storeWithoutSocket(3002);
    r.emit(3003);
  });
  await page.getByRole("button", { name: "Open conversation with peer", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002,3003");
});

test("an OS notification focuses the desktop app and opens its DM after the selection changes", async ({ page }) => {
  await open(page, "?desktop");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.data.selectServer(null);
    r.data.selectChannel(31);
  });
  await expect(page.getByTestId("messages")).toHaveText("3100,3101");
  await page.evaluate(() => (window as any).regression.emit(3002));

  // The OS notification can outlive the selection it was created against.
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.data.selectServer(2);
    r.data.selectChannel(21);
  });
  await expect(page.getByTestId("messages")).toHaveText("2100,2101");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.notifications[0].onclick();
  });

  await expect(page.getByTestId("server")).toHaveText("home");
  await expect(page.getByTestId("channel")).toHaveText("30");
  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002");
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["focus"]);
  expect(await page.evaluate(() => (window as any).regression.notifications[0].closed)).toBe(true);
});

test("an OS notification resolves and opens a channel on another server", async ({ page }) => {
  await open(page, "?desktop");
  expect(await page.evaluate(() => (window as any).regression.data.channels.some((item: any) => item.id === 21))).toBe(
    false,
  );
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.emit(2102, 21);
  });
  await expect.poll(() => page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).regression.notifications[0].title)).toBe(
    "peer in Server 2 · #channel-21",
  );
  await page.evaluate(() => (window as any).regression.notifications[0].onclick());

  await expect(page.getByTestId("server")).toHaveText("2");
  await expect(page.getByTestId("channel")).toHaveText("21");
  await expect(page.getByTestId("messages")).toHaveText("2100,2101,2102");
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["focus"]);
});

test("an OS notification returns from another page to the originating channel", async ({ page }) => {
  await open(page, "?desktop");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.emit(2102, 21);
    r.navigate("/invite/example");
  });
  await expect(page.getByTestId("route")).toHaveText("/invite/example");
  await page.evaluate(() => (window as any).regression.notifications[0].onclick());

  await expect(page.getByTestId("route")).toHaveText("/");
  await expect(page.getByTestId("server")).toHaveText("2");
  await expect(page.getByTestId("channel")).toHaveText("21");
  await expect(page.getByTestId("messages")).toHaveText("2100,2101,2102");
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["focus"]);
});

test("an OS call notification opens its DM from another page and accepts the call once", async ({ page }) => {
  await open(page, "?desktop&notificationExtras");
  await expect(page.getByTestId("server")).toHaveText("1");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.navigate("/invite/example");
    r.deliver("channel:call:ringing", { channelId: 30, caller: { id: 2, username: "peer" } });
  });
  await expect(page.getByTestId("route")).toHaveText("/invite/example");
  await page.evaluate(() =>
    (window as any).regression.notifications.find((n: any) => n.title === "peer is calling").onclick(),
  );

  await expect(page.getByTestId("route")).toHaveText("/");
  await expect(page.getByTestId("server")).toHaveText("home");
  await expect(page.getByTestId("channel")).toHaveText("30");
  await expect(page.getByTestId("messages")).toHaveText("3000,3001");
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([30]);
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["focus"]);
  expect(await page.evaluate(() => (window as any).regression.notifications[0].closed)).toBe(true);
});

test("a call answered on another of your devices stops ringing on this one", async ({ page }) => {
  await open(page, "?desktop&notificationExtras");
  const ring = page.getByText("Incoming call", { exact: true });
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:call:ringing", { channelId: 30, caller: { id: 2, username: "peer" } }),
  );
  await expect(ring).toBeVisible();
  // someone else joining is not you answering
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:participant:joined", { channelId: 30, user: { id: 3 } }),
  );
  await expect(ring).toBeVisible();
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:participant:joined", { channelId: 30, user: { id: 1 } }),
  );
  await expect(ring).toBeHidden();
  expect(
    await page.evaluate(
      () => (window as any).regression.notifications.find((n: any) => n.title === "peer is calling")?.closed,
    ),
  ).toBe(true);
  // this device stays out of the call
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
});

clockTest("an urgent OS reminder opens its server channel from a different page and conversation", async ({ page }) => {
  await open(page, "?desktop&notificationExtras");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.data.selectServer(null);
    r.data.selectChannel(30);
    r.navigate("/invite/example");
  });
  await expect(page.getByTestId("messages")).toHaveText("3000,3001");
  await page.evaluate(() => (window as any).regression.emit(2102, 21, 2, undefined, { isUrgent: true }));
  await expect(page.getByRole("button", { name: /Urgent from peer/ })).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).regression.notifications.some((n: any) => n.title === "Urgent from peer")),
    )
    .toBe(true);
  await page.evaluate(() =>
    (window as any).regression.notifications.find((n: any) => n.title === "Urgent from peer").onclick(),
  );

  await expect(page.getByTestId("route")).toHaveText("/");
  await expect(page.getByTestId("server")).toHaveText("2");
  await expect(page.getByTestId("channel")).toHaveText("21");
  await expect(page.getByTestId("messages")).toHaveText("2100,2101,2102");
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["focus"]);
});

test("an OS notification refreshes the same channel when the app is in the background", async ({ page }) => {
  await open(page, "?desktop");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.data.selectServer(null);
    r.data.selectChannel(30);
  });
  await expect(page.getByTestId("messages")).toHaveText("3000,3001");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.storeWithoutSocket(3002);
    r.emit(3003);
    r.historyCalls.length = 0;
    r.notifications[0].onclick();
  });

  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002,3003");
  expect(await page.evaluate(() => (window as any).regression.historyCalls)).toContain(30);
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["focus"]);
});

for (const mode of ["browser", "older desktop", "failed desktop focus"]) {
  test(`an OS notification still opens its conversation with ${mode}`, async ({ page }) => {
    await open(page, mode === "browser" ? "" : "?desktop");
    await page.evaluate((mode) => {
      const r = (window as any).regression;
      window.focus = () => r.desktopCalls.push(["browser-focus"]);
      if (mode === "older desktop") delete (window as any).electronAPI.focusWindow;
      if (mode === "failed desktop focus") {
        (window as any).electronAPI.focusWindow = () => {
          throw new Error("window is unavailable");
        };
      }
      r.emit(3002);
      r.notifications[0].onclick();
    }, mode);

    await expect(page.getByTestId("server")).toHaveText("home");
    await expect(page.getByTestId("channel")).toHaveText("30");
    await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002");
    expect(await page.evaluate(() => (window as any).regression.desktopCalls)).toContainEqual(["browser-focus"]);
    expect(await page.evaluate(() => (window as any).regression.notifications[0].closed)).toBe(true);
  });
}

test("a failed request for the previous channel cannot clear the new channel", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.delayHistory();
    r.data.selectChannel(30);
  });
  await expect.poll(() => page.evaluate(() => (window as any).regression.delayed.has(30))).toBe(true);
  await page.evaluate(() => (window as any).regression.data.selectChannel(31));
  await expect(page.getByTestId("messages")).toHaveText("3100,3101");
  await page.evaluate(async () => {
    const r = (window as any).regression;
    r.delayed.get(30).reject(new Error("old request failed"));
    // Promise rejection handlers run before the next frame. Give their state
    // updates a render opportunity before asserting unchanged UI; those
    // assertions already passed before reject.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect(page.getByTestId("error")).toHaveText("");
  await expect(page.getByTestId("messages")).toHaveText("3100,3101");
});

test("a history snapshot taken before a live message or a send cannot hide them", async ({ page }) => {
  await open(page);
  // a remote channel's history waits on its owner instance, long enough for new messages to land first
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.delayHistory();
    r.data.selectChannel(30);
  });
  await expect.poll(() => page.evaluate(() => (window as any).regression.delayed.has(30))).toBe(true);
  await page.evaluate(async () => {
    const r = (window as any).regression;
    r.emit(3002);
    await r.data.sendMessage("sent while history loads");
  });
  await expect(page.getByTestId("messages")).toHaveText("3002,90000");
  await page.evaluate(() => (window as any).regression.delayed.get(30).resolve());
  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002,90000");
});

test("notifications wait for initial mute settings", async ({ page }) => {
  await page.goto("/tests/regression/index.html?delayPeers=1");
  await expect(page.getByTestId("ready")).toHaveText("false");
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.emit(3002);
    r.remoteMute(true);
    r.releasePeers();
  });
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.sounds.length)).toBe(0);
});

test("muted messages do not hide the remaining history after an explicit history jump", async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    const r = (window as any).regression;
    await r.data.setPeerMuted(2, true);
    r.contextScenario();
    await r.data.selectChannel(30, { refreshHistory: true });
  });
  await expect(page.getByTestId("messages")).toContainText("3201");
  await page.evaluate(() => (window as any).regression.data.jumpToMessage(3000));
  await expect(page.getByTestId("messages")).toHaveText("3000,3001,3002");
  await expect(page.getByTestId("newer")).toHaveText("true");
});

for (const width of [360, 1100]) {
  test(`message notifications wrap long previews within the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page);
    await page.evaluate(() => {
      const r = (window as any).regression;
      r.emit(2102, 21, 2, undefined, {
        content: "A longer notification preview with enough words to wrap across several lines. ".repeat(8),
        author: { id: 2, username: "very-long-author-name-".repeat(12) },
      });
    });
    const card = page.locator("[data-sonner-toast]");
    await expect(card).toBeVisible();
    const preview = card.locator("[title]").filter({ hasText: "A longer notification preview" });
    await expect(preview).toBeVisible();
    const size = await card.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, scroll: element.scrollWidth };
    });
    expect(size.left).toBeGreaterThanOrEqual(0);
    expect(size.right).toBeLessThanOrEqual(width);
    expect(size.scroll).toBeLessThanOrEqual(size.width + 1);
    if (width > 600) expect(size.width).toBeGreaterThanOrEqual(460);
    const previewSize = await preview.evaluate((element) => ({
      height: element.clientHeight,
      text: element.textContent!.length,
      lineHeight: parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(previewSize.text).toBeGreaterThan(140);
    expect(previewSize.height).toBeGreaterThan(previewSize.lineHeight * 2);
    expect(previewSize.height).toBeLessThanOrEqual(previewSize.lineHeight * 4 + 1);
    await expect(card.getByRole("textbox", { name: /Reply to/ })).toBeVisible();
  });
}

for (const [channelId, server] of [
  [30, "home"],
  [21, "2"],
] as const) {
  test(`notification replies open their conversation in ${server === "home" ? "DMs" : "another server"}`, async ({
    page,
  }) => {
    await open(page);
    await page.evaluate((id) => (window as any).regression.emit(id * 100 + 2, id), channelId);
    const card = page.locator("[data-sonner-toast]");
    const reply = card.getByRole("textbox", { name: "Reply to peer", exact: true });
    await reply.fill("first line");
    await expect(page.getByTestId("channel")).toHaveText("10");
    await reply.press("End");
    await reply.press("Shift+Enter");
    await reply.pressSequentially("second line");
    await reply.press("Enter");
    await expect
      .poll(() => page.evaluate(() => (window as any).regression.profileMessages))
      .toEqual([{ channelId, content: "first line\nsecond line", mediaIds: undefined }]);
    await expect(page.getByTestId("channel")).toHaveText(String(channelId));
    await expect(page.getByTestId("server")).toHaveText(server);
    await expect(page.getByTestId("messages")).toContainText(`${channelId * 100},${channelId * 100 + 1}`);
    await expect(card).toHaveCount(0);
  });
}

test("a failed notification reply preserves its draft and stays in the current conversation for retry", async ({
  page,
}) => {
  await open(page, "?failProfileSend");
  await page.evaluate(() => (window as any).regression.emit(3002));
  const card = page.locator("[data-sonner-toast]");
  const reply = card.getByRole("textbox", { name: "Reply to peer", exact: true });
  await reply.fill("keep this reply");
  await reply.press("Enter");
  const retry = card.getByRole("textbox", { name: "Couldn't send - press enter to retry", exact: true });
  await expect(retry).toHaveText("keep this reply");
  await expect(page.getByTestId("channel")).toHaveText("10");
  await page.evaluate(() => history.replaceState(null, "", location.pathname));
  await retry.press("Enter");
  await expect(page.getByTestId("channel")).toHaveText("30");
  expect(await page.evaluate(() => (window as any).regression.profileMessages)).toEqual([
    { channelId: 30, content: "keep this reply", mediaIds: undefined },
  ]);
  await expect(card).toHaveCount(0);
});

test("the desktop app is badged with the unread and mention counts, and flashed for each notification", async ({
  page,
}) => {
  await open(page, "?desktop");
  const calls = () => page.evaluate(() => (window as any).regression.desktopCalls as unknown[][]);
  const lastBadge = async () => (await calls()).filter((call) => call[0] === "badge").at(-1);

  await page.evaluate(() => (window as any).regression.emit(3002));
  await expect(page.getByTestId("total")).toHaveText("1");
  await expect.poll(lastBadge).toEqual(["badge", 1, 0]);
  expect((await calls()).filter((call) => call[0] === "flash")).toHaveLength(1);

  // a mention is counted on the badge itself
  await page.evaluate(() => (window as any).regression.emit(3003, 30, 2, [1]));
  await expect.poll(lastBadge).toEqual(["badge", 2, 1]);
  expect((await calls()).filter((call) => call[0] === "flash")).toHaveLength(2);

  // reading the conversation, here on another device, clears the badge
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:read:state:updated", {
      channelId: 30,
      userId: 1,
      unreadCount: 0,
      mentionCount: 0,
      lastReadAt: new Date(4_000_000).toISOString(),
    }),
  );
  await expect.poll(lastBadge).toEqual(["badge", 0, 0]);

  // muted authors neither badge nor flash
  await page.evaluate(async () => {
    const r = (window as any).regression;
    await r.data.setPeerMuted(2, true);
    r.emit(3004);
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect((await calls()).filter((call) => call[0] === "flash")).toHaveLength(2);
  expect(await lastBadge()).toEqual(["badge", 0, 0]);
});

test("the desktop app is not flashed when that is turned off, but is still badged", async ({ page }) => {
  await open(page, "?desktop&noFlash");
  await page.evaluate(() => (window as any).regression.emit(3002));
  await expect.poll(() => page.evaluate(() => (window as any).regression.desktopCalls.at(-1))).toEqual(["badge", 1, 0]);
  expect(await page.evaluate(() => (window as any).regression.desktopCalls)).not.toContainEqual(["flash"]);
});

test("the conversation on screen makes no popup or sound while the window has focus", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("channel")).toHaveText("10");
  const counts = () =>
    page.evaluate(() => {
      const r = (window as any).regression;
      return { sounds: r.sounds.length, notifications: r.notifications.length };
    });
  await page.evaluate(() => {
    document.hasFocus = () => true;
    (window as any).regression.emit(1002, 10, 2);
  });
  await expect(page.getByTestId("messages")).toContainText("1002");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await counts()).toEqual({ sounds: 0, notifications: 0 });

  // another conversation still pops up and sounds; the OS is left out while focused
  await page.evaluate(() => (window as any).regression.emit(3002));
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  expect(await counts()).toEqual({ sounds: 1, notifications: 0 });

  // with the window in the background, the open conversation can no longer be seen
  await page.evaluate(() => {
    document.hasFocus = () => false;
    (window as any).regression.emit(1003, 10, 2);
  });
  await expect.poll(counts).toEqual({ sounds: 2, notifications: 1 });
  // Background attention still comes through the OS, without covering the
  // selected conversation with an additional in-app toast.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
});

for (const visibility of ["visible", "hidden"] as const) {
  test(`an open DM has no in-app toast while the unfocused app is ${visibility}`, async ({ page }) => {
    await open(page);
    await page.evaluate(() => (window as any).regression.data.selectChannel(30));
    await expect(page.getByTestId("messages")).toHaveText("3000,3001");
    await page.evaluate((visibility) => {
      document.hasFocus = () => false;
      Object.defineProperty(document, "visibilityState", { configurable: true, value: visibility });
      (window as any).regression.emit(3002);
    }, visibility);
    await expect(page.getByTestId("messages")).toContainText("3002");
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    // Desktop notifications still work when the user switches away from the app.
    expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);

    await page.evaluate(() => (window as any).regression.emit(3102, 31, 3));
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
    await expect(page.locator("[data-sonner-toast]")).toContainText("other");
  });
}

test("a DM in a split pane has no toast until that pane closes, even without focus", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.closeConversationPane = r.showConversationOnScreen(30);
    document.hasFocus = () => false;
    r.emit(3002);
  });
  await expect(page.getByTestId("channel")).toHaveText("10");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.closeConversationPane();
    r.emit(3003);
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
});

clockTest("urgent reminders do not toast over an open unfocused DM", async ({ page }) => {
  await open(page, "?notificationExtras");
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.getByTestId("messages")).toHaveText("3000,3001");
  await page.evaluate(() => {
    document.hasFocus = () => false;
    (window as any).regression.emit(3002, 30, 2, undefined, { isUrgent: true });
  });
  await expect(page.getByRole("button", { name: /Urgent from peer/ })).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).regression.notifications.some((item: any) => item.title === "Urgent from peer"),
    ),
  ).toBe(true);
});

clockTest("clicking a recurring urgent reminder preview opens its channel", async ({ page }) => {
  await open(page, "?notificationExtras");
  await page.evaluate(() => (window as any).regression.emit(2102, 21, 2, undefined, { isUrgent: true }));
  await expect(page.getByRole("button", { name: /Urgent from peer/ })).toBeVisible();
  await page.clock.fastForward(30_000);
  await page.clock.runFor(200);
  const reminder = page.locator("[data-sonner-toast]").filter({ hasText: "Urgent from peer" });
  await expect(reminder).toBeVisible();
  await expect(reminder.getByRole("button", { name: "Read", exact: true })).toHaveCount(0);
  await reminder.getByText("message-2102", { exact: true }).click();
  await expect(page.getByTestId("server")).toHaveText("2");
  await expect(page.getByTestId("channel")).toHaveText("21");
  await expect(page.getByTestId("messages")).toHaveText("2100,2101,2102");
  await page.clock.runFor(200);
  await expect(reminder).toHaveAttribute("data-removed", "true");
  await page.clock.runFor(300);
  await expect(reminder).toHaveCount(0);
});
