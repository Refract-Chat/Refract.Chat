import { expect, test, type Page, type Route } from "./test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { IActivitySession } from "@refract-chat/sdk";

function session(channelId: number, name = `Game ${channelId}`): IActivitySession {
  return {
    id: `session-${channelId}`,
    channelId,
    activity: {
      id: 1,
      name,
      url: "https://activity.example.test/game",
      description: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    },
    startedBy: 2,
    startedAt: 0,
    participantIds: [2],
  };
}

async function activityApi(page: Page) {
  const requests: number[] = [];
  const state = { name: undefined as string | undefined };
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/activity/channel/*", async (route) => {
    expect(route.request().method()).toBe("GET");
    const channelId = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    requests.push(channelId);
    await route.fulfill({ json: { success: true, session: session(channelId, state.name) } });
  });
  return { requests, state };
}

/** Let React commit socket effects before checking that nothing was requested. */
async function settle(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

test("activity notifications invite only the connected call, once per start, and join from the toast", async ({
  page,
}) => {
  let current: IActivitySession | null = session(30);
  let joins = 0;
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/activity/channel/30", (route) =>
    route.fulfill({ json: { success: true, session: current } }),
  );
  await page.route("**/api/v1/activity/channel/30/join", async (route) => {
    joins++;
    current = { ...current!, participantIds: [2, 1] };
    await route.fulfill({ json: { success: true, session: current } });
  });
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activityNotifications&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect.poll(() => page.evaluate(() => (window as any).activityTest.cached(30)?.id)).toBe(current.id);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Game 30 started" });
  await expect(toast).toHaveCount(0); // Already-running snapshots are quiet.
  await page.evaluate((next) => (window as any).activityTest.update(31, next), session(31));
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  current = { ...session(30), id: "new-start" };
  await page.evaluate((next) => (window as any).activityTest.update(30, next), current);
  await expect(toast).toBeVisible();
  await page.evaluate((next) => (window as any).activityTest.update(30, next), { ...current, participantIds: [2, 3] });
  await expect(toast).toHaveCount(1);
  await toast.getByRole("button", { name: "Join activity" }).click();
  await expect.poll(() => joins).toBe(1);
  await expect
    .poll(() => page.evaluate(() => (window as any).activityTest.focused()))
    .toMatchObject({
      channelId: 30,
      kind: "activity",
      sessionId: "new-start",
    });
  await expect(toast).toHaveCount(0);
});

test("activity offers disappear on end, disconnect and notification opt-out; local starts stay quiet", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/activity/channel/30", (route) =>
    route.fulfill({ json: { success: true, session: null } }),
  );
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activityNotifications&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.evaluate(() => (window as any).activityTest.waitForSnapshots(30));
  const offer = page.getByRole("button", { name: "Join activity" });
  const update = (next: IActivitySession) =>
    page.evaluate((next) => (window as any).activityTest.update(30, next), next);
  await update({ ...session(30), id: "self", startedBy: 1, participantIds: [1] });
  await expect(offer).toHaveCount(0);
  await update({ ...session(30), id: "remote" });
  await expect(offer).toBeVisible();
  const dismiss = page.getByRole("button", { name: "Dismiss notification" });
  await dismiss.click({ trial: true });
  const placement = await dismiss.evaluate((button) => {
    const close = button.getBoundingClientRect();
    const card = button.closest("[data-sonner-toast]")!.getBoundingClientRect();
    return { top: close.top - card.top, right: card.right - close.right };
  });
  expect(placement.top).toBeGreaterThanOrEqual(0);
  expect(placement.top).toBeLessThan(12);
  expect(placement.right).toBeGreaterThanOrEqual(0);
  expect(placement.right).toBeLessThan(12);
  await dismiss.click();
  await expect(offer).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).activityTest.focused())).toBeNull();
  await update({ ...session(30), id: "before-end" });
  await expect(offer).toBeVisible();
  await page.evaluate(() => (window as any).activityTest.finish(30));
  await expect(offer).toHaveCount(0);
  await update({ ...session(30), id: "next" });
  await expect(offer).toBeVisible();
  await page.evaluate(() => (window as any).activityTest.notifications(false));
  await expect(offer).toHaveCount(0);
  await update({ ...session(30), id: "muted" });
  await expect(offer).toHaveCount(0);
  await page.evaluate(() => (window as any).activityTest.notifications(true));
  await update({ ...session(30), id: "last" });
  await expect(offer).toBeVisible();
  await page.evaluate(() => (window as any).activityTest.connection(false));
  await expect(offer).toHaveCount(0);
  await update({ ...session(30), id: "disconnected" });
  await expect(offer).toHaveCount(0);
});

test("channel activity shortcut joins directly and opens an already joined activity without joining twice", async ({
  page,
}) => {
  let current = session(30);
  let joins = 0;
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://activity.example.test/game", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Game</p>" }),
  );
  await page.route("**/api/v1/activity/channel/30", (route) =>
    route.fulfill({ json: { success: true, session: current } }),
  );
  await page.route("**/api/v1/activity/channel/30/join", async (route) => {
    joins++;
    current = { ...current, participantIds: [2, 1] };
    await route.fulfill({ json: { success: true, session: current } });
  });
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activityNotifications&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.getByRole("button", { name: "First channel" }).click();
  await page.getByRole("button", { name: "Click to join: Game 30" }).click();
  await expect(page.getByRole("button", { name: "Open activity: Game 30" })).toBeVisible();
  await expect.poll(() => joins).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).activityTest.focused()?.requestId)).toBe(1);
  await page.getByRole("button", { name: "Open activity: Game 30" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).activityTest.focused()?.requestId)).toBe(2);
  expect(joins).toBe(1);
  await page.evaluate(() => (window as any).activityTest.finish(30));
  await expect(page.getByRole("button", { name: "Open activity: Game 30" })).toHaveCount(0);
});

test("joining preserves a newer membership event that arrives before the HTTP response", async ({ page }) => {
  let joinRequest: Route | undefined;
  const current = session(30);
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://activity.example.test/game", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Game</p>" }),
  );
  await page.route("**/api/v1/activity/channel/30", (route) =>
    route.fulfill({ json: { success: true, session: current } }),
  );
  await page.route("**/api/v1/activity/channel/30/join", (route) => {
    joinRequest = route;
  });
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activityNotifications&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.getByRole("button", { name: "First channel" }).click();
  await page.getByRole("button", { name: "Click to join: Game 30" }).click();
  await expect.poll(() => !!joinRequest).toBe(true);
  await page.evaluate((next) => (window as any).activityTest.update(30, next), {
    ...current,
    participantIds: [2, 1, 3],
  });
  await joinRequest!.fulfill({ json: { success: true, session: { ...current, participantIds: [2, 1] } } });
  await expect(page.getByRole("button", { name: "Open activity: Game 30" })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).activityTest.cached(30).participantIds)).toEqual([2, 1, 3]);
});

test("a membership event arriving before the initial snapshot establishes a quiet baseline", async ({ page }) => {
  const snapshots: Route[] = [];
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/activity/channel/30", (route) => {
    snapshots.push(route);
  });
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activityNotifications&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect.poll(() => snapshots.length).toBeGreaterThan(0);
  await page.evaluate((next) => (window as any).activityTest.update(30, next), {
    ...session(30),
    participantIds: [2, 3],
  });
  await expect(page.getByRole("button", { name: "Join activity" })).toHaveCount(0);
  for (const route of snapshots) await route.fulfill({ json: { success: true, session: session(30) } });
  await page.evaluate(() => (window as any).activityTest.waitForSnapshots(30));
  await page.evaluate((next) => (window as any).activityTest.update(30, next), { ...session(30), id: "actually-new" });
  await expect(page.getByRole("button", { name: "Join activity" })).toBeVisible();
});

for (const metadata of ["", "&activitySupport=false"]) {
  test(`channel switches and reconnects do not request activities when support is ${metadata ? "false" : "absent"}`, async ({
    page,
  }) => {
    const { requests } = await activityApi(page);
    await page.goto(`/tests/regression/index.html?activity${metadata}`);
    await expect(page.getByTestId("ready")).toHaveText("true");
    await expect(page.getByTestId("activities-supported")).toHaveText("false");
    for (const [button, channelId] of [
      ["First channel", 30],
      ["Second channel", 31],
      ["First channel", 30],
    ] as const) {
      await page.getByRole("button", { name: button }).click();
      await expect(page.getByTestId("channel")).toHaveText(String(channelId));
      await page.evaluate(() => (window as any).activityTest.reconnect());
      await settle(page);
    }
    await page.evaluate((next) => (window as any).activityTest.update(30, next), session(30));
    await expect(page.getByRole("button", { name: "Activities", exact: true })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Game 30 activity" })).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).activityTest.cached(30))).toBeNull();
    expect(requests).toEqual([]);
  });
}

test("advertised activities load on channel selection and reconnect, then follow socket updates", async ({ page }) => {
  const { requests, state } = await activityApi(page);
  await page.goto("/tests/regression/index.html?activity&activitySupport=true");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.getByRole("button", { name: "First channel" }).click();
  await expect(page.getByRole("group", { name: "Game 30 activity" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Activities", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Second channel" }).click();
  await expect(page.getByRole("group", { name: "Game 31 activity" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Game 30 activity" })).toHaveCount(0);
  const beforeReconnect = requests.length;
  state.name = "Reconnected game";
  await page.evaluate(() => (window as any).activityTest.reconnect());
  await expect(page.getByRole("group", { name: "Reconnected game activity" })).toBeVisible();
  expect(requests.slice(beforeReconnect)).not.toHaveLength(0);
  expect(requests.slice(beforeReconnect).every((id) => id === 31)).toBe(true);
  await page.evaluate((next) => (window as any).activityTest.update(31, next), session(31, "Socket game"));
  await expect(page.getByRole("group", { name: "Socket game activity" })).toBeVisible();
  await page.evaluate(() => (window as any).activityTest.finish(31));
  await expect(page.getByRole("group", { name: "Socket game activity" })).toHaveCount(0);
  expect(requests).toContain(30);
  expect(requests).toContain(31);
});

test("activity requests wait for delayed metadata and use the latest channel", async ({ page }) => {
  const { requests } = await activityApi(page);
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&delayActivityDetails");
  await expect.poll(() => page.evaluate(() => (window as any).activityTest?.detailsRequests ?? 0)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "First channel" }).click();
  await expect(page.getByTestId("channel")).toHaveText("30");
  await page.getByRole("button", { name: "Second channel" }).click();
  await expect(page.getByTestId("channel")).toHaveText("31");
  await page.evaluate(() => (window as any).activityTest.reconnect());
  await settle(page);
  await expect(page.getByRole("button", { name: "Activities", exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.evaluate(() => (window as any).activityTest.releaseDetails());
  await expect(page.getByRole("group", { name: "Game 31 activity" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Activities", exact: true })).toBeVisible();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every((id) => id === 31)).toBe(true);
});

test("refreshing metadata without support hides cached sessions and stops activity subscriptions", async ({ page }) => {
  const { requests } = await activityApi(page);
  await page.goto("/tests/regression/index.html?activity&activitySupport=true");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.getByRole("button", { name: "First channel" }).click();
  await expect(page.getByRole("group", { name: "Game 30 activity" })).toBeVisible();
  const beforeDisable = requests.length;
  await page.evaluate(() => (window as any).activityTest.support(false));
  await page.getByRole("button", { name: "Refresh instance details" }).click();
  await expect(page.getByTestId("activities-supported")).toHaveText("false");
  await expect(page.getByRole("group", { name: "Game 30 activity" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Activities", exact: true })).toHaveCount(0);
  await page.evaluate(
    (next) => {
      (window as any).activityTest.reconnect();
      (window as any).activityTest.update(30, next);
    },
    session(30, "Ignored game"),
  );
  await page.getByRole("button", { name: "Second channel" }).click();
  await expect(page.getByTestId("channel")).toHaveText("31");
  await settle(page);
  expect(await page.evaluate(() => (window as any).activityTest.cached(30)?.activity.name)).toBe("Game 30");
  expect(requests).toHaveLength(beforeDisable);
});

test("activity cues follow real session changes once, only in the connected call", async ({ page }) => {
  let current: IActivitySession | null = session(30);
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://activity.example.test/game", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Game</p>" }),
  );
  // the launcher asks for the catalog its call opens from
  await page.route(/\/api\/v1\/activity\?channelId=30$/, (route) =>
    route.fulfill({ json: { success: true, activities: [session(30).activity] } }),
  );
  await page.route("**/api/v1/activity/channel/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/leave")) {
      const participantIds = current!.participantIds.filter((id) => id !== 1);
      current = participantIds.length ? { ...current!, participantIds } : null;
    } else if (path.endsWith("/join")) {
      current = { ...current!, participantIds: [...current!.participantIds, 1] };
    } else if (route.request().method() === "POST") {
      current = { ...session(30), id: "local-start", startedBy: 1, participantIds: [1] };
    }
    if (route.request().method() === "POST") {
      // The socket can arrive before the successful local action's HTTP answer.
      await page.evaluate((next) => (window as any).activityTest.update(30, next), current);
    }
    await route.fulfill({ json: { success: true, session: path.endsWith("/31") ? session(31) : current } });
  });
  const sounds = () =>
    page.evaluate(() => (window as any).regression.sounds.filter((sound: string) => sound.startsWith("activity")));
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activitySounds&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.getByRole("button", { name: "First channel" }).click();
  await expect(page.getByRole("group", { name: "Game 30 activity" })).toBeVisible();
  expect(await sounds()).toEqual([]); // Loading an already running session is quiet.

  await page.getByRole("button", { name: "Activities", exact: true }).click();
  await page.getByRole("button", { name: /^Game 30/ }).click();
  await expect(page.getByRole("button", { name: "Leave", exact: true })).toBeVisible();
  const expected = ["activityStart"];
  await expect.poll(sounds).toEqual(expected);
  current = { ...current!, participantIds: [1, 2] };
  await page.evaluate((next) => (window as any).activityTest.update(30, next), current);
  expected.push("activityJoin");
  expect(await sounds()).toEqual(expected);
  // Leaving a session that continues for somebody else is its own cue.
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  expected.push("activityLeave");
  await expect.poll(sounds).toEqual(expected);
  await page.getByRole("button", { name: "Join", exact: true }).click();
  expected.push("activityJoin");
  await expect.poll(sounds).toEqual(expected);
  // The last member leaving ends the session, without an extra leave cue.
  current = { ...current!, participantIds: [1] };
  await page.evaluate((next) => (window as any).activityTest.update(30, next), current);
  expected.push("activityLeave");
  expect(await sounds()).toEqual(expected);
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  expected.push("activityStop");
  await expect.poll(sounds).toEqual(expected);
  await page.evaluate(() => (window as any).activityTest.update(30, null));
  expect(await sounds()).toEqual(expected);

  current = { ...session(30), id: "remote-start" };
  await page.evaluate((next) => (window as any).activityTest.update(30, next), current);
  expected.push("activityStart");
  await expect.poll(sounds).toEqual(expected);
  await page.getByRole("button", { name: "Second channel" }).click();
  await expect(page.getByRole("group", { name: "Game 31 activity" })).toBeVisible();
  await page.evaluate((next) => (window as any).activityTest.update(31, { ...next, id: "other-call" }), session(31));
  current = { ...session(30), id: "new-snapshot-after-reconnect" };
  await page.evaluate(() => (window as any).activityTest.reconnect());
  await expect.poll(() => page.evaluate(() => (window as any).activityTest.cached(30)?.id)).toBe(current.id);
  expect(await sounds()).toEqual(expected);
  // The connected call still makes its end cue while a different channel is viewed.
  current = null;
  await page.evaluate(() => (window as any).activityTest.finish(30));
  expected.push("activityStop");
  await expect.poll(sounds).toEqual(expected);

  await page.evaluate(() => (window as any).activityTest.connection(false));
  await settle(page);
  current = { ...session(30), id: "started-while-disconnected" };
  await page.evaluate((next) => (window as any).activityTest.update(30, next), current);
  await page.evaluate(() => (window as any).activityTest.connection(true));
  await settle(page);
  expect(await sounds()).toEqual(expected);
});

test("activity membership cues ignore duplicate events, metadata, snapshots and other calls", async ({ page }) => {
  let current: IActivitySession = session(30);
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/activity/channel/30", (route) =>
    route.fulfill({ json: { success: true, session: current } }),
  );
  const sounds = () =>
    page.evaluate(() => (window as any).regression.sounds.filter((sound: string) => sound.startsWith("activity")));
  const update = (next: IActivitySession) =>
    page.evaluate((next) => (window as any).activityTest.update(next.channelId, next), next);
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activitySounds&privateCall=30");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect.poll(() => page.evaluate(() => (window as any).activityTest.cached(30)?.id)).toBe(current.id);
  expect(await sounds()).toEqual([]);

  current = { ...current, participantIds: [2, 3, 4] };
  await update(current);
  const expected = ["activityJoin"]; // Several arrivals in one update make one cue.
  expect(await sounds()).toEqual(expected);
  await update(current); // A repeated socket event is a different object with unchanged membership.
  current = { ...current, participantIds: [4, 3, 2], activity: { ...current.activity, name: "Renamed game" } };
  await update(current);
  expect(await sounds()).toEqual(expected);

  current = { ...current, participantIds: [4, 5] };
  await update(current);
  expected.push("activityJoin", "activityLeave");
  expect(await sounds()).toEqual(expected);
  await update({ ...session(31), participantIds: [2, 3] });
  await update({ ...session(31), participantIds: [3] });
  expect(await sounds()).toEqual(expected);

  // Reconnect can change membership without replaying missed joins or leaves.
  current = { ...current, participantIds: [2, 6] };
  await page.evaluate(() => (window as any).activityTest.reconnect());
  await page.evaluate(() => (window as any).activityTest.waitForSnapshots(30));
  await expect.poll(() => page.evaluate(() => (window as any).activityTest.cached(30)?.participantIds)).toEqual([2, 6]);
  expect(await sounds()).toEqual(expected);
  current = { ...current, participantIds: [6] };
  await update(current);
  expected.push("activityLeave");
  expect(await sounds()).toEqual(expected);

  // A replacement is a session start, even when all participants change.
  current = { ...session(30), id: "replacement", participantIds: [7, 8] };
  await update(current);
  expected.push("activityStart");
  expect(await sounds()).toEqual(expected);
  await page.evaluate(() => (window as any).activityTest.connection(false));
  await settle(page);
  current = { ...current, participantIds: [8, 9] };
  await update(current);
  expect(await sounds()).toEqual(expected);
});

test("a delayed activity snapshot cannot resurrect a session that started and ended while loading", async ({
  page,
}) => {
  const pending: Route[] = [];
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/activity/channel/30", (route) => {
    pending.push(route);
  });
  await page.goto("/tests/regression/index.html?activity&activitySupport=true&activitySounds&privateCall=30");
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  await page.evaluate((next) => {
    const activity = (window as any).activityTest;
    activity.update(30, next);
    activity.update(30, null);
  }, session(30));
  // Wait for the real SDK promise and its hook consumer, not just delivery of
  // the HTTP bytes: an unchanged cache can otherwise pass before JSON parsing.
  await Promise.all(pending.map((route) => route.fulfill({ json: { success: true, session: session(30) } })));
  expect(await page.evaluate(() => (window as any).activityTest.waitForSnapshots(30))).toBeGreaterThan(0);
  await settle(page);
  expect(await page.evaluate(() => (window as any).activityTest.cached(30))).toBeNull();
  expect(
    await page.evaluate(() =>
      (window as any).regression.sounds.filter((sound: string) => sound.startsWith("activity")),
    ),
  ).toEqual(["activityStart", "activityStop"]);
});

/**
 * An activity hosted elsewhere, open in its frame, with its own copy of the
 * activity API as every instance serves it. `held` is what the call hears the
 * page pass back of the key held for the input mode in `query`.
 */
async function hostedGame(page: Page, query: string) {
  await page.route("**/api/**", (route) => route.abort());
  const runtime = await readFile(resolve(process.cwd(), "../backend/public/activities/refract-activity.js"));
  await page.route("https://activity.example.test/refract-activity.js", (route) =>
    route.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: runtime }),
  );
  await page.route("https://activity.example.test/game**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><button>Play</button><input aria-label="Your name">
        <script type="module">
          import { connectToRefract } from "./refract-activity.js";
          await connectToRefract().ready;
          document.body.dataset.ready = "true";
        </script>`,
    }),
  );
  await page.goto(`/tests/regression/index.html?activity&activityFrame&${query}`);
  const game = page.frameLocator("iframe[data-activity-frame]");
  await expect(game.locator("body[data-ready=true]")).toHaveCount(1);
  const held = () => page.evaluate(() => (window as any).activityTest.talk);
  // the harness has the window unfocused, for notifications; here it is the one in use
  const windowFocused = (focused: boolean) => page.evaluate((focused) => (document.hasFocus = () => focused), focused);
  await windowFocused(true);
  return { game, held, windowFocused };
}

test("in a call another instance hosts, the page knows everyone by that instance's ids", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://activity.example.test/game**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><script>
          window.seen = [];
          addEventListener("message", (event) => {
            if (event.data && event.data.protocol === "refract-activity/1") window.seen.push(event.data);
          });
          parent.postMessage({ protocol: "refract-activity/1", type: "ready" }, "*");
        </script>`,
    }),
  );
  await page.goto("/tests/regression/index.html?activity&activityFrame&remoteActivity");
  const game = () => page.frames().find((each) => each.url().startsWith("https://activity.example.test/game"));
  const seen = (type: string) =>
    game()?.evaluate((type) => (window as any).seen.filter((message: any) => message.type === type), type);

  // every copy of the page, on whichever instance, is told the same ids: the hosting instance's
  await expect
    .poll(async () => (await seen("init"))?.[0]?.participants.map((person: any) => [person.id, person.name]))
    .toEqual([
      [41, "owner"],
      [42, "friend"],
    ]);
  expect((await seen("init"))![0].self.id).toBe(41);

  // what another's copy sent arrives named by the page's id for them
  await page.evaluate(() =>
    (window as any).activityTest.message({
      channelId: 30,
      sessionId: "session-frame",
      fromUserId: 2,
      fromPageId: 42,
      data: { hi: 1 },
    }),
  );
  await expect.poll(async () => (await seen("message"))?.map((message: any) => message.from)).toEqual([42]);

  // and who the page sends to, by its ids, is who the instance is told by ours; nobody it doesn't know
  await game()!.evaluate(() =>
    parent.postMessage({ protocol: "refract-activity/1", type: "broadcast", data: { yo: 1 }, to: [42, 99] }, "*"),
  );
  await expect
    .poll(() => page.evaluate(() => (window as any).activityTest.sent()))
    .toEqual([{ channelId: 30, sessionId: "session-frame", data: { yo: 1 }, to: [2] }]);
});

test("push to talk works while an activity has the keyboard, and only then", async ({ page }) => {
  const { game, held: talk, windowFocused } = await hostedGame(page, "pushToTalk");

  // in the game: the key the page never passes up still talks
  await game.getByRole("button", { name: "Play" }).click();
  await page.keyboard.down("v");
  await expect.poll(talk).toEqual([true]);
  await page.keyboard.up("v");
  await expect.poll(talk).toEqual([true, false]);

  // V types in the game's own text box
  await game.getByRole("textbox", { name: "Your name" }).click();
  await page.keyboard.press("v");
  await expect(game.getByRole("textbox", { name: "Your name" })).toHaveValue("v");
  expect(await talk()).toEqual([true, false]);

  // a page saying the key is down is not believed without the keyboard: with the window
  // in the background, or the keyboard back in Refract
  const frame = page.frames().find((each) => each.url() === "https://activity.example.test/game")!;
  const claimPress = async () => {
    await page.evaluate(() => {
      (window as any).activityClaimReceived = new Promise<void>((resolve) => {
        const listener = (event: MessageEvent) => {
          if (event.source !== document.querySelector<HTMLIFrameElement>("iframe[data-activity-frame]")?.contentWindow)
            return;
          if (event.data?.protocol !== "refract-activity/1" || event.data?.type !== "pushToTalk") return;
          window.removeEventListener("message", listener);
          resolve();
        };
        window.addEventListener("message", listener);
      });
    });
    await frame.evaluate(() =>
      parent.postMessage({ protocol: "refract-activity/1", type: "pushToTalk", pressed: true }, "*"),
    );
    await page.evaluate(() => (window as any).activityClaimReceived);
  };
  await windowFocused(false);
  await claimPress();
  expect(await talk()).toEqual([true, false]);
  await windowFocused(true);
  await page.getByRole("button", { name: "Outside the activity" }).click();
  await claimPress();
  expect(await talk()).toEqual([true, false]);
  // while it has the keyboard, the same message counts
  await game.getByRole("button", { name: "Play" }).click();
  await claimPress();
  await expect.poll(talk).toEqual([true, false, true]);

  // an admin refreshing it loads the page again at its new address, which lets go of the key
  await page.evaluate(() => (window as any).activityTest.refreshFrame());
  await expect(page.locator("iframe[data-activity-frame]")).toHaveAttribute(
    "src",
    "https://activity.example.test/game?refract-refresh=1",
  );
  await expect(game.locator("body[data-ready=true]")).toHaveCount(1);
  await expect.poll(talk).toEqual([true, false, true, false]);
  await game.getByRole("button", { name: "Play" }).click();
  await page.keyboard.down("v");
  await expect.poll(talk).toEqual([true, false, true, false, true]);
  await page.keyboard.up("v");
});

test("under voice activity it is the push to mute key an activity passes back", async ({ page }) => {
  const { game, held } = await hostedGame(page, "pushToMute");
  // the page is told the one key held for the input mode in use, and hears nothing of any other
  await game.getByRole("button", { name: "Play" }).click();
  await page.keyboard.press("v");
  expect(await held()).toEqual([]);
  await page.keyboard.down("m");
  await expect.poll(held).toEqual([true]);
  await page.keyboard.up("m");
  await expect.poll(held).toEqual([true, false]);

  // M types in the game's own text box
  await game.getByRole("textbox", { name: "Your name" }).click();
  await page.keyboard.press("m");
  await expect(game.getByRole("textbox", { name: "Your name" })).toHaveValue("m");
  expect(await held()).toEqual([true, false]);
});
