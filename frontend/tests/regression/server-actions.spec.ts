import { test, expect, type Locator, type Page } from "./test";
import { clockTest } from "./clock";
import { dragLayoutItem } from "./layout-drag";

// server 1 is this user's own; server 2 belongs to someone else and this user holds no roles there
const openServerHarness = async (page: any) => {
  await page.route("**/api/**", (route: any) => route.abort());
  await page.goto("/tests/regression/index.html?server");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(async () => {
    const data = (window as any).regression.data;
    await data.selectServer(1);
  });
  await expect(page.getByLabel("Channels", { exact: true }).getByText("channel-10", { exact: true })).toBeVisible();
  // nothing open, so a message in channel 10 is somewhere the user is not looking
  await page.evaluate(() => (window as any).regression.data.selectChannel(null));
};

const serverActions = (page: any) => page.evaluate(() => (window as any).regression.serverActions);

async function emitAndCommit(page: Page, ...args: unknown[]) {
  // Socket delivery runs synchronously in emit; the renders it schedules are
  // committed within a frame. Wait for two before asserting that no badge was
  // rendered. (A server message no longer rebuilds the conversation list, so
  // its identity is no signal.)
  await page.evaluate((args) => (window as any).regression.emit(...args), args);
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** press and hold a hold-to-confirm button for `ms`, then let go */
const holdButton = async (page: Page, button: Locator, ms: number) => {
  // Finish the dialog's deferred autofocus before pressing: focus changes
  // cancel a hold, and must not be delayed until time advances mid-hold.
  await page.clock.runFor(100);
  await expect(button).toBeEnabled();
  await button.hover();
  await page.mouse.down();
  await page.clock.runFor(ms);
  await page.mouse.up();
};

test("a server's menu offers what your roles allow there", async ({ page }) => {
  await openServerHarness(page);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  let menu = page.getByRole("menu");
  for (const item of ["Invite people", "Server settings", "Copy server ID", "Leave and delete server"]) {
    await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
  }
  await expect(menu.getByText("Mute server")).toBeVisible();
  await expect(menu.getByText("Notification settings")).toBeVisible();
  await page.keyboard.press("Escape");

  // someone else's server, where this user has no roles: no invites, no settings, and a plain leave
  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Leave server" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Invite people" })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Server settings" })).toHaveCount(0);
});

test("a muted server stays quiet including direct mentions", async ({ page }) => {
  await openServerHarness(page);
  const badges = () =>
    page.evaluate(() => {
      const data = (window as any).regression.data;
      return {
        unread: data.unreadByChannel[20] ?? 0,
        mentions: data.mentionsByChannel[20] ?? 0,
        serverUnread: data.unreadByServer[2] ?? 0,
        serverMentions: data.mentionsByServer[2] ?? 0,
      };
    });
  const refresh = () => page.evaluate(() => (window as any).regression.data.refreshUnreadCounts());
  const directMention = {
    serverId: 2,
    mentionDirectUserIds: [1],
    mentionRoleUserIds: [],
    mentionEveryone: false,
  };

  // A positive control proves this unopened server can raise both badges and notifications.
  await emitAndCommit(page, 899, 20, 2, [1], directMention);
  await refresh();
  await expect.poll(badges).toEqual({ unread: 1, mentions: 1, serverUnread: 1, serverMentions: 1 });
  await expect(page.getByLabel("1 mention", { exact: true }).first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await page.getByRole("menu").getByText("Mute server").hover();
  await page.getByRole("menuitem", { name: "For 1 hour" }).click();
  await expect
    .poll(() => serverActions(page))
    .toEqual([["server-setting", 2, { muted: true, muteDurationSeconds: 3600 }]]);
  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Unmute server/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await refresh();
  await expect.poll(badges).toEqual({ unread: 1, mentions: 0, serverUnread: 0, serverMentions: 0 });

  await emitAndCommit(page, 900, 20, 2, undefined, { serverId: 2 });
  // Socket delivery and the Notification boundary run synchronously in emit.
  // Once it returns, a muted event cannot create a notification later.
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);

  await emitAndCommit(page, 901, 20, 2, [1], directMention);
  // Reconciliation must keep mentions and server totals quiet while preserving the channel's unread history.
  await refresh();
  await expect.poll(badges).toEqual({ unread: 3, mentions: 0, serverUnread: 0, serverMentions: 0 });
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);
  await expect(page.getByLabel("1 mention", { exact: true })).toHaveCount(0);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Unmute server/ }).click();
  await expect
    .poll(() => serverActions(page))
    .toEqual([
      ["server-setting", 2, { muted: true, muteDurationSeconds: 3600 }],
      ["server-setting", 2, { muted: false }],
    ]);
  await refresh();
  await expect.poll(badges).toEqual({ unread: 3, mentions: 2, serverUnread: 3, serverMentions: 2 });
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);
  await emitAndCommit(page, 902, 20, 2, [1], directMention);
  await refresh();
  await expect.poll(badges).toEqual({ unread: 4, mentions: 3, serverUnread: 4, serverMentions: 3 });
  await expect.poll(() => page.evaluate(() => (window as any).regression.notifications.length)).toBe(2);
});

test("an @everyone you have muted is not a mention, and at mentions-only it does not notify", async ({ page }) => {
  await openServerHarness(page);

  const menuFor = async () => {
    await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
    await page.getByRole("menu").getByText("Notification settings").hover();
  };
  await menuFor();
  await page.getByRole("menuitemradio", { name: "Only @mentions" }).click();
  await menuFor();
  await page.getByRole("menuitemcheckbox", { name: "Mute @everyone and @channel" }).click();
  await expect
    .poll(() => serverActions(page))
    .toEqual([
      ["server-setting", 2, { level: "mentions" }],
      ["server-setting", 2, { suppressEveryone: true }],
    ]);

  // an ordinary message, and an @everyone that reaches this user, stay quiet
  await page.evaluate(() => {
    const regression = (window as any).regression;
    regression.emit(910, 20, 2, undefined, { serverId: 2 });
    regression.emit(911, 20, 2, [1, 2], {
      serverId: 2,
      mentionDirectUserIds: [],
      mentionRoleUserIds: [],
      mentionEveryone: true,
    });
  });
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(0);

  // being named still gets through
  await page.evaluate(() =>
    (window as any).regression.emit(912, 20, 2, [1], {
      serverId: 2,
      mentionDirectUserIds: [1],
      mentionRoleUserIds: [],
      mentionEveryone: false,
    }),
  );
  await expect.poll(() => page.evaluate(() => (window as any).regression.notifications.length)).toBe(1);
});

test("muting a text channel hides notifications and mention badges", async ({ page }) => {
  await openServerHarness(page);

  const row = page.getByLabel("Channels", { exact: true }).getByText("channel-10", { exact: true });
  await row.click({ button: "right" });
  await page.getByRole("menu").getByText("Mute channel").hover();
  await page.getByRole("menuitem", { name: "Until I turn it back on" }).click();
  await expect
    .poll(() => serverActions(page))
    .toEqual([["channel-setting", 10, { muted: true, muteDurationSeconds: null }]]);

  const channelRow = page.locator('[data-channel-id="10"]');
  await expect(channelRow.getByLabel("Muted")).toBeVisible();

  await emitAndCommit(page, 902, 10, 2, undefined, { serverId: 1 });
  await expect(channelRow.getByLabel("1 unread")).toHaveCount(0);
  // nor does its server's icon count it
  await expect(page.getByLabel("1 unread")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(0);

  await emitAndCommit(page, 903, 10, 2, [1], {
    serverId: 1,
    mentionDirectUserIds: [1],
    mentionRoleUserIds: [],
    mentionEveryone: false,
  });
  await expect(channelRow.getByLabel("1 mention")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.notifications.length)).toBe(0);
});

clockTest("the owner must hold the button before leaving deletes it", async ({ page }) => {
  await openServerHarness(page);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Leave and delete server" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Leaving deletes Server 1");
  const confirm = dialog.getByRole("button", { name: "Hold to delete server" });

  // a click, or letting go early, does nothing
  await confirm.click();
  await holdButton(page, confirm, 1500);
  expect(await serverActions(page)).toEqual([]);

  await holdButton(page, confirm, 5400);

  await expect.poll(() => serverActions(page)).toEqual([["delete", 1]]);
  await expect(page.locator(".shell-server-entry").filter({ hasText: "Server 1" })).toHaveCount(0);
});

test("a member just leaves", async ({ page }) => {
  await openServerHarness(page);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Leave server" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Leave Server 2?");
  await dialog.getByRole("button", { name: "Leave server" }).click();

  await expect.poll(() => serverActions(page)).toEqual([["leave", 2]]);
  await expect(page.locator(".shell-server-entry").filter({ hasText: "Server 2" })).toHaveCount(0);
});

test("a channel's Fusion menu opens its settings in the server's Channels tab", async ({ page }) => {
  await openServerHarness(page);

  await page
    .getByLabel("Channels", { exact: true })
    .getByText("channel-10", { exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Channel settings", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Channels" })).toBeVisible();
  await expect(dialog.getByLabel("Channel name")).toHaveValue("channel-10");
  await expect(dialog.getByText("Channel ID")).toBeVisible();

  await dialog.getByRole("tab", { name: "Permissions" }).click();
  await expect(dialog.getByText("Who can see it")).toBeVisible();
  await expect(dialog.getByText("No overrides. Every role uses its defaults here.")).toBeVisible();
});

for (const type of ["Text", "Voice"]) {
  test(`${type} channel creation and renaming preserve spaces, case and Unicode`, async ({ page }) => {
    await openServerHarness(page);
    const requests: unknown[] = [];
    let channel = { id: 90, serverId: 1, name: "", type: `SERVER_${type.toUpperCase()}` };
    await page.route("**/api/v1/channel/server/1", async (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      channel = { ...channel, ...body };
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ success: true, channel }) });
    });
    await page.route("**/api/v1/channel/server/1/90", async (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      channel = { ...channel, ...body };
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ success: true, channel }) });
    });

    await page.getByRole("button", { name: "Add channel", exact: true }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: new RegExp(`^${type}`) }).click();
    const name = "Café & Games 🎮 / 日本語";
    const input = dialog.getByLabel("Channel Name", { exact: true });
    await input.fill("   ");
    await expect(dialog.getByRole("button", { name: "Create Channel", exact: true })).toBeDisabled();
    await input.fill(`  ${name}  `);
    await expect(input).toHaveValue(`  ${name}  `);
    await dialog.getByRole("button", { name: "Create Channel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests).toEqual([{ name, type: channel.type }]);

    const row = page.getByLabel("Channels", { exact: true }).locator('[data-channel-id="90"]');
    await expect(row).toContainText(name);
    // made, not opened: a voice channel opened would join its call
    await expect(row).not.toHaveAttribute("aria-current", "page");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Channel settings", exact: true }).click();
    dialog = page.getByRole("dialog");
    const renamed = "Team  Lounge — Équipe 🗣️";
    await dialog.getByLabel("Channel name", { exact: true }).fill(`  ${renamed}  `);
    await expect(dialog.getByLabel("Channel name", { exact: true })).toHaveValue(`  ${renamed}  `);
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await expect(row).toContainText(renamed);
    expect(requests).toEqual([{ name, type: channel.type }, { name: renamed }]);
  });
}

test("Fusion channel actions expose creation, invitations and separate server and channel IDs", async ({ page }) => {
  await openServerHarness(page);

  await expect(page.getByRole("button", { name: "Add channel", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Manage channels", exact: true }).click();
  const settings = page.getByRole("dialog");
  await expect(settings.getByRole("button", { name: "Channel", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Category", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Server 1 server actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Invite people", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy server ID", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByLabel("Channels", { exact: true })
    .getByText("channel-10", { exact: true })
    .click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Copy channel ID" })).toBeVisible();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Create category" })).toHaveCount(0);
});

test("Server Settings lists channels as the sidebar does, and drags channels and whole categories", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?server&categories");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  const sidebar = page.locator('aside[aria-label="Channels"]');
  const sidebarNames = sidebar.locator("button.shell-channel .shell-channel-name");
  await expect(sidebarNames).toHaveText(["channel-10", "channel-15", "channel-14", "channel-13"]);

  await page.getByRole("button", { name: "Manage channels", exact: true }).click();
  const list = page.getByRole("dialog").locator("[data-channel-layout]");
  const names = list.locator("[data-layout-channel]");
  const categories = list.locator("[data-layout-category]");
  const row = (name: string) => names.filter({ hasText: name });
  const layout = () => page.evaluate(() => (window as any).regression.layoutCalls);
  // the same order as the sidebar beside it, text and voice together
  await expect(names).toHaveText(["channel-10", "channel-15", "channel-14", "channel-13"]);
  await expect(categories).toHaveText(["Lobby", "Projects"]);

  // Start the first pointer drag with every channel categorised. Showing the
  // uncategorised drop area must not shift the source and cancel native drag.
  await row("channel-10").focus();
  await page.keyboard.press("Alt+ArrowDown");
  // Finish the animation-frame focus restoration before starting a pointer drag.
  await expect(row("channel-10")).toBeFocused();
  await expect.poll(layout).toHaveLength(1);

  // a channel dragged above a voice channel in another category joins that category
  await dragLayoutItem(page, row("channel-13"), row("channel-15"), {
    targetPosition: { x: 20, y: 3 },
    side: "before",
  });
  await expect(names).toHaveText(["channel-10", "channel-13", "channel-15", "channel-14"]);
  await expect.poll(layout).toHaveLength(2);
  expect((await layout())[1]).toEqual({
    serverId: 1,
    channels: [
      { id: 10, categoryId: 70, position: 0 },
      { id: 13, categoryId: 70, position: 1 },
      { id: 15, categoryId: 70, position: 2 },
      { id: 14, categoryId: 70, position: 3 },
    ],
    categories: [],
  });
  await expect(sidebarNames).toHaveText(["channel-10", "channel-13", "channel-15", "channel-14"]);

  // Categories drag by their header, with indicators on the whole category block.
  const projects = categories.filter({ hasText: "Projects" });
  const lobby = categories.filter({ hasText: "Lobby" });
  await dragLayoutItem(page, projects.getByRole("button", { name: "Projects", exact: true }), lobby, {
    targetPosition: { x: 20, y: 3 },
    side: "before",
    sourceIndicator: projects.locator(".."),
    targetIndicator: lobby.locator(".."),
  });
  await expect(categories).toHaveText(["Projects", "Lobby"]);
  await expect.poll(layout).toHaveLength(3);
  expect((await layout())[2]).toEqual({
    serverId: 1,
    channels: [],
    categories: [
      { id: 71, position: 0 },
      { id: 70, position: 1 },
    ],
  });
  await expect(sidebar.locator(".shell-channel-category h2")).toHaveText(["Projects", "Lobby"]);
});

test("queued layout changes survive delayed echoes and failed earlier saves; a final failure restores the server", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?server&categories&channelLayout");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  const names = page.locator('aside[aria-label="Channels"] button.shell-channel .shell-channel-name');
  await expect(names).toHaveText(["channel-10", "channel-15", "channel-14", "channel-13"]);
  const calls = () => page.evaluate(() => (window as any).regression.layoutCalls.length);
  // Exercise the real stores and DataBootstrap; pointer and keyboard drag gestures have their own coverage above.
  const place = (ids: number[], categoryById: Record<number, number | null>) =>
    page.evaluate(
      ({ ids, categoryById }) => {
        const data = (window as any).regression.data;
        void data.reorderChannels(
          ids.map((id) => ({
            ...data.serverChannels.find((channel: any) => channel.id === id),
            categoryId: categoryById[id],
          })),
        );
      },
      { ids, categoryById },
    );
  const finish = (fail = false) => page.evaluate((fail) => (window as any).regression.finishLayoutSave(fail), fail);
  await page.evaluate(() => (window as any).regression.pauseLayoutSaves());
  try {
    await place([10, 13, 15, 14], { 10: null, 13: 70, 15: 70, 14: 70 });
    await expect.poll(calls).toBe(1);
    await place([10, 15, 14, 13], { 10: null, 15: 70, 14: 70, 13: 71 });
    await expect(names).toHaveText(["channel-10", "channel-15", "channel-14", "channel-13"]);
    expect(await calls()).toBe(1);
    await finish();
    await expect.poll(calls).toBe(2);
    // The first request broadcasts its older order before answering.
    await expect(names).toHaveText(["channel-10", "channel-15", "channel-14", "channel-13"]);
    await finish();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).regression.savedLayout(1).channels.find((c: any) => c.id === 13).categoryId,
        ),
      )
      .toBe(71);

    // A later intent must carry the earlier move too, even when that first save fails.
    await place([10, 13, 15, 14], { 10: null, 13: 70, 15: 70, 14: 70 });
    await expect.poll(calls).toBe(3);
    await place([10, 13, 15, 14], { 10: null, 13: 70, 15: 70, 14: 71 });
    await page.evaluate(() => {
      const data = (window as any).regression.data;
      void data.reorderCategories([...data.serverCategories].reverse());
    });
    await finish(true);
    await expect.poll(calls).toBe(4);
    await expect(page.getByText("Couldn't save the channel order. Layout save failed")).toBeVisible();
    await expect(names).toHaveText(["channel-10", "channel-14", "channel-13", "channel-15"]);

    // Returning during a save starts an older GET that may arrive after the
    // final save and its reconciliation. It must not bring back the old order.
    await page.evaluate(() => (window as any).regression.data.selectServer(2));
    await expect(names).toHaveText(["channel-20", "channel-21"]);
    await page.evaluate(() => {
      (window as any).regression.delayNextLayoutLoad(1);
      (window as any).regression.data.selectServer(1);
    });
    await expect.poll(() => page.evaluate(() => (window as any).regression.hasPendingLayoutLoad())).toBe(true);
    await finish();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as any).regression
            .savedLayout(1)
            .channels.filter((c: any) => c.id === 13 || c.id === 14)
            .map((c: any) => [c.id, c.categoryId]),
        ),
      )
      .toEqual([
        [13, 70],
        [14, 71],
      ]);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).regression.data.serverChannels.find((channel: any) => channel.id === 14)?.categoryId,
        ),
      )
      .toBe(71);
    await page.evaluate(() => (window as any).regression.finishLayoutLoad());
    await expect(names).toHaveText(["channel-10", "channel-14", "channel-13", "channel-15"]);

    await place([10, 15, 14, 13], { 10: null, 15: 70, 14: 70, 13: 71 });
    await expect.poll(calls).toBe(5);
    await finish(true);
    await expect(names).toHaveText(["channel-10", "channel-14", "channel-13", "channel-15"]);
  } finally {
    await page.evaluate(() => (window as any).regression.resumeLayoutSaves());
  }
});

test("a role's permissions in one channel can be denied from the channel's settings", async ({ page }) => {
  await openServerHarness(page);

  await page
    .getByLabel("Channels", { exact: true })
    .getByText("channel-10", { exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Channel settings", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Permissions" }).click();

  await dialog.getByRole("combobox", { name: "Add a role override" }).click();
  await page.getByRole("option", { name: "Moderators" }).click();
  // text channels offer text permissions, not voice ones
  await expect(dialog.getByRole("radiogroup", { name: "Send messages" })).toBeVisible();
  await expect(dialog.getByRole("radiogroup", { name: "Speak" })).toHaveCount(0);

  await dialog.getByRole("radio", { name: "Deny: Send messages" }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => serverActions(page)).toEqual([["override", 1, 10, 5, {}, { send_messages: true }]]);
});

test("the Bans tab shows who banned whom, keeps a note, and lifts a ban", async ({ page }) => {
  await openServerHarness(page);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Server settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Bans" }).click();

  await expect(dialog.getByText("other", { exact: true })).toBeVisible();
  await expect(dialog.getByText("by owner")).toBeVisible();
  await expect(dialog.getByText("spamming")).toBeVisible();

  await dialog.getByRole("button", { name: "Add a note" }).click();
  await dialog.getByRole("textbox", { name: "Note about other" }).fill("appealed by email");
  await dialog.getByRole("button", { name: "Save Note" }).click();
  await expect(dialog.getByText("appealed by email")).toBeVisible();

  await dialog.getByRole("button", { name: "Unban" }).click();
  await page.getByRole("dialog", { name: "Unban other?" }).getByRole("button", { name: "Unban" }).click();
  await expect(dialog.getByText("Nobody is banned from this server.")).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.moderationCalls)).toEqual([
    ["note", 1, 3, "appealed by email"],
    ["unban", 1, 3],
  ]);
});

test("the server and channel last open on this device open again at the next start", async ({ page }) => {
  await page.route("**/api/**", (route: any) => route.abort());
  await page.goto("/tests/regression/index.html");
  // nothing remembered yet: the first server, on its first text channel
  await expect(page.getByTestId("messages")).toHaveText("1000,1001");
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(2);
    data.selectChannel(21);
  });
  await expect(page.getByTestId("messages")).toHaveText("2100,2101");

  await page.reload();
  await expect(page.getByTestId("messages")).toHaveText("2100,2101");
  expect(await page.evaluate(() => (window as any).regression.data.selectedServerId)).toBe(2);

  // each server keeps the channel it had, rather than going back to its first
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  await expect(page.getByTestId("messages")).toHaveText("1000,1001");
  await page.evaluate(() => (window as any).regression.data.selectServer(2));
  await expect(page.getByTestId("messages")).toHaveText("2100,2101");
});

test("a voice channel is never what a server opens on again, since opening one joins its call", async ({ page }) => {
  await page.route("**/api/**", (route: any) => route.abort());
  const selected = () => page.evaluate(() => (window as any).regression?.data?.selectedChannelId ?? null);
  await page.goto("/tests/regression/index.html?voice");
  // server 1 has text channel 10 and voice channels 11 and 12
  await expect.poll(selected).toBe(10);
  await page.evaluate(() => (window as any).regression.data.selectChannel(12));
  await expect.poll(selected).toBe(12);
  await page.reload();
  await expect.poll(selected).toBe(10);
});
