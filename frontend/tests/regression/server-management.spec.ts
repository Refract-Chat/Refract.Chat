import { test, expect, type Locator, type Page } from "./test";
import { SocketEventType } from "@refract-chat/sdk";
import { clockTest } from "./clock";

// server 1 is this user's own; server 2 belongs to someone else
const openServerHarness = async (page: any, query = "server") => {
  await page.route("**/api/**", (route: any) => route.abort());
  await page.goto(`/tests/regression/index.html?${query}`);
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(async () => {
    await (window as any).regression.data.selectServer(1);
  });
  await expect(page.getByLabel("Channels", { exact: true }).getByText("channel-10", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).regression.data.selectChannel(null));
};

const openChatHarness = async (page: any, query = "chat") => {
  await page.route("**/api/**", (route: any) => route.abort());
  await page.goto(`/tests/regression/index.html?${query}`);
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(async () => {
    await (window as any).regression.data.selectChannel(30, { refreshHistory: true });
  });
  await expect(page.locator('[data-message-id="3001"]')).toContainText("message-3001");
};

const serverActions = (page: any) => page.evaluate(() => (window as any).regression.serverActions);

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

const openSettingsTab = async (page: any, tab: string) => {
  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Server settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: tab }).click();
  return dialog;
};

test("server calendars can be enabled, reset and disabled while unrelated saves preserve their setting", async ({
  page,
}) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Overview");
  const calendar = dialog.getByRole("switch", { name: "Enable calendar and events", exact: true });
  const savedEnabled = () =>
    page.evaluate(() => JSON.parse((window as any).regression.data.servers[0].config || "{}").calendarsEnabled);
  await expect(calendar).not.toBeChecked();
  await calendar.click();
  await expect(calendar).toBeChecked();
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(calendar).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);

  await calendar.click();
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect.poll(savedEnabled).toBe(true);
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  await dialog.getByLabel("Server Name", { exact: true }).fill("Calendar server");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  expect(await savedEnabled()).toBe(true);

  await calendar.click();
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect.poll(savedEnabled).toBe(false);
  await expect(calendar).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
});

test("a server has one welcome text channel, which can be changed or disabled", async ({ page }) => {
  await openServerHarness(page, "server&categories");
  const dialog = await openSettingsTab(page, "Overview");
  const welcome = dialog.getByLabel("Welcome channel", { exact: true });
  await expect(welcome).toHaveValue("");
  await expect(welcome.locator("option")).toHaveText(["Disabled", "#channel-10", "#channel-13", "#channel-14"]);
  await expect(welcome).not.toHaveAttribute("multiple");
  await expect(dialog).toContainText("Post a welcome message here when someone joins this server.");
  const savedWelcome = () =>
    page.evaluate(() => JSON.parse((window as any).regression.data.servers[0].config).welcomeChannelId);

  for (const channelId of [10, 14, null]) {
    await welcome.selectOption(channelId === null ? "" : String(channelId));
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    await expect.poll(savedWelcome).toBe(channelId);
    await expect(welcome).toHaveValue(channelId === null ? "" : String(channelId));
    await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  }
  expect(await serverActions(page)).toEqual([
    [
      "update",
      1,
      { name: "Server 1", description: null, afkTimeoutSeconds: 300, calendarsEnabled: false, welcomeChannelId: 10 },
    ],
    [
      "update",
      1,
      { name: "Server 1", description: null, afkTimeoutSeconds: 300, calendarsEnabled: false, welcomeChannelId: 14 },
    ],
    [
      "update",
      1,
      { name: "Server 1", description: null, afkTimeoutSeconds: 300, calendarsEnabled: false, welcomeChannelId: null },
    ],
  ]);
});

test("welcome channel drafts reset with other server details and do not follow a server switch", async ({ page }) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Overview");
  const welcome = dialog.getByLabel("Welcome channel", { exact: true });
  await welcome.selectOption("10");
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(welcome).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);

  await welcome.selectOption("10");
  await page.evaluate(() => (window as any).regression.data.selectServer(2));
  await expect(dialog.getByLabel("Server Name", { exact: true })).toHaveValue("Server 2");
  await expect(welcome).toHaveValue("");
  await expect(welcome.locator("option")).toHaveText(["Disabled", "#channel-20", "#channel-21"]);
  await expect(welcome).toBeDisabled();
  await expect(dialog.getByText("Read Only", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  expect(await serverActions(page)).toEqual([]);
});

test("a failed welcome channel save retains the draft and can be retried", async ({ page }) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Overview");
  const welcome = dialog.getByLabel("Welcome channel", { exact: true });
  await welcome.selectOption("10");
  await page.evaluate(() => (window as any).regression.delayNextServerSave());
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog.getByRole("button", { name: "Saving...", exact: true })).toBeDisabled();
  await expect(welcome).toBeDisabled();
  await page.evaluate(() => (window as any).regression.finishServerSave(true));
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toBeEnabled();
  await expect(welcome).toBeEnabled();
  await expect(welcome).toHaveValue("10");
  await expect(page.getByText("Server details saved", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.data.servers[0].config)).toBeUndefined();
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse((window as any).regression.data.servers[0].config).welcomeChannelId))
    .toBe(10);
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
});

test("a welcome draft that becomes unavailable requires a new choice before saving", async ({ page }) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Overview");
  const welcome = dialog.getByLabel("Welcome channel", { exact: true });
  await welcome.selectOption("10");
  await page.evaluate((event) => {
    (window as any).regression.deliver(event, { serverId: 1, channels: [], categories: [] });
  }, SocketEventType.SERVER_CHANNELS_UPDATED);
  await expect(welcome).toHaveValue("unavailable");
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toBeDisabled();
  expect(await serverActions(page)).toEqual([]);
  await welcome.selectOption("");
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
});

test("an unavailable welcome channel is preserved on unrelated saves and can be explicitly disabled", async ({
  page,
}) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Overview");
  const welcome = dialog.getByLabel("Welcome channel", { exact: true });
  await welcome.selectOption("10");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  await page.evaluate((event) => {
    (window as any).regression.deliver(event, { serverId: 1, channels: [], categories: [] });
  }, SocketEventType.SERVER_CHANNELS_UPDATED);
  await expect(welcome).toHaveValue("unavailable");
  await expect(dialog).toContainText("The selected channel is unavailable.");
  await dialog.getByLabel("Server Name", { exact: true }).fill("A new name");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(welcome).toHaveValue("unavailable");
  await expect
    .poll(() => serverActions(page))
    .toContainEqual([
      "update",
      1,
      { name: "A new name", description: null, afkTimeoutSeconds: 300, calendarsEnabled: false },
    ]);
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => JSON.parse((window as any).regression.data.servers[0].config).welcomeChannelId))
    .toBe(10);
  await welcome.selectOption("");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(welcome).toHaveValue("");
  await expect
    .poll(() => serverActions(page))
    .toContainEqual([
      "update",
      1,
      {
        name: "A new name",
        description: null,
        afkTimeoutSeconds: 300,
        calendarsEnabled: false,
        welcomeChannelId: null,
      },
    ]);
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
});

test("marking a server as read clears its channels' counts", async ({ page }) => {
  await openServerHarness(page);

  await page.evaluate(() => {
    const regression = (window as any).regression;
    regression.emit(950, 20, 2, undefined, { serverId: 2 });
    regression.emit(951, 21, 2, undefined, { serverId: 2 });
  });
  const server2 = page
    .locator(".shell-server-card")
    .filter({ has: page.locator(".shell-server-entry").filter({ hasText: "Server 2" }) });
  await expect(server2).toContainText("2 new messages");

  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark all as read", exact: true }).click();

  await expect.poll(() => serverActions(page)).toEqual([["mark-read", 2]]);
  await expect(server2).toContainText("All caught up");
  await expect(server2).not.toContainText("2 new messages");
});

test("a banned member's messages are hidden, and each can be revealed on its own", async ({ page }) => {
  await openChatHarness(page);

  await page.evaluate(
    ({ event }) =>
      (window as any).regression.deliver(event, { channelId: 30, authorId: 2, since: null, hiddenReason: "ban" }),
    { event: SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED },
  );

  const first = page.locator('[data-message-id="3000"]');
  const second = page.locator('[data-message-id="3001"]');
  for (const row of [first, second]) {
    await expect(row.getByText("Hidden: sent by someone since banned")).toBeVisible();
    await expect(row).not.toContainText("message-30");
  }

  await second.getByRole("button", { name: /Show/ }).click();
  await expect(second).toContainText("message-3001");
  // the other stays hidden
  await expect(first).not.toContainText("message-3000");

  await second.getByRole("button", { name: "Hide again" }).click();
  await expect(second).not.toContainText("message-3001");

  // lifting the ban with "show their messages again" brings them back for everyone
  await page.evaluate(
    ({ event }) =>
      (window as any).regression.deliver(event, { channelId: 30, authorId: 2, since: null, hiddenReason: null }),
    { event: SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED },
  );
  await expect(first).toContainText("message-3000");
  await expect(first.getByText("Hidden: sent by someone since banned")).toHaveCount(0);
});

// on a paused clock: the countdown is read against the time the harness starts it, however slow the runner
clockTest("slow mode says how long until you can send, and holds the message until then", async ({ page }) => {
  await openChatHarness(page, "chat&slow");

  await expect(page.getByTestId("slow-mode-hint")).toContainText(/Slow mode - you can send again in 1:(29|30)/);

  // typing still works while waiting, newlines included, but sending does not
  const composer = page.getByRole("textbox").last();
  await composer.click();
  await page.keyboard.type("first");
  await expect(page.getByTitle("send message")).toBeDisabled();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second");
  await expect(composer).toHaveText(/first\s*second/);
});

clockTest("the owner can hand the server to another member", async ({ page }) => {
  await openServerHarness(page);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Transfer ownership" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("option", { name: /peer/ }).click();
  const confirm = dialog.getByRole("button", { name: "Hold to transfer ownership" });
  await holdButton(page, confirm, 5400);

  await expect.poll(() => serverActions(page)).toEqual([["transfer", 1, 2]]);
  // no longer the owner: the owner-only item has gone
  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Transfer ownership" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Leave server", exact: true })).toBeVisible();
});

test("a member with roles in a server on another instance manages it from here, but for its badges", async ({
  page,
}) => {
  // the harness's server 1 gives this user every permission; server 2 none
  await openServerHarness(page, "server&serverInstance=remote.example");
  await page.getByRole("button", { name: "Server 1 server actions", exact: true }).click();
  const actions = page.getByRole("menu", { name: "Server 1 server actions", exact: true });
  await expect(actions.getByRole("menuitem", { name: "Invite people", exact: true })).toBeVisible();
  await actions.getByRole("menuitem", { name: "Server settings", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img", { name: "Federated from remote.example", exact: true })).toBeVisible();
  // roles, channels, members, sounds, bots and the rest are passed to its instance
  for (const tab of [
    "Overview",
    "Channels",
    "Roles",
    "Members",
    "Invites",
    "Bans",
    "Soundboard",
    "Audit Log",
    "Bots",
  ]) {
    await expect(dialog.getByRole("button", { name: tab, exact: true })).toBeEnabled();
  }
  // badges don't cross instances
  await expect(dialog.getByRole("button", { name: "Badges", exact: true })).toHaveCount(0);
  // its pictures and its calendar are changed from here like the rest
  await expect(dialog.getByRole("switch", { name: "Enable calendar and events", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Change Banner" })).toHaveCount(1);

  await dialog.getByLabel("Server Name", { exact: true }).fill("Renamed from afar");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toHaveCount(0);
  const [, serverId, sent] = (await serverActions(page)).find((action: unknown[]) => action[0] === "update");
  expect(serverId).toBe(1);
  expect(sent.name).toBe("Renamed from afar");
  await page.keyboard.press("Escape");

  // without roles there, nothing to manage is offered; their own nickname is theirs to set anywhere
  await page.evaluate(() => (window as any).regression.data.selectServer(2));
  await page.getByRole("button", { name: "Server 2 server actions", exact: true }).click();
  const plain = page.getByRole("menu", { name: "Server 2 server actions", exact: true });
  await expect(plain.getByRole("menuitem", { name: "Leave server", exact: true })).toBeVisible();
  await expect(plain.getByRole("menuitem", { name: "Server settings", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Change nickname" })).toBeVisible();
});

test("anyone can set their own nickname from the server's menu", async ({ page }) => {
  await openServerHarness(page);

  await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Change nickname" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Change your nickname");
  await dialog.getByLabel("Nickname").fill("Captain");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => serverActions(page)).toEqual([["nickname", 2, 1, "Captain"]]);
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.getDisplayName(1, 2))).toBe("Captain");
  // only in that server
  expect(await page.evaluate(() => (window as any).regression.data.getDisplayName(1, 1))).toBe("owner");
});

test("an entrance sound is picked from a server's own soundboard in its menu", async ({ page }) => {
  await openServerHarness(page);
  const sound = (id: number, name: string, emoji: string | null) => ({
    id,
    guid: `sound-${id}`,
    serverId: 2,
    name,
    emoji,
    volume: 100,
    durationMs: 900,
    url: `/sounds/${id}.ogg`,
    createdBy: null,
    createdAt: "2026-10-01T00:00:00.000Z",
  });
  await page.route("**/api/v1/soundboard/server/2", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ success: true, sounds: [sound(5, "Airhorn", "📯"), sound(6, "Door creak", null)] }),
    }),
  );
  const openEntranceMenu = async () => {
    await page.locator(".shell-server-entry").filter({ hasText: "Server 2" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Entrance sound" }).hover();
  };

  await openEntranceMenu();
  await expect(page.getByRole("menuitemradio", { name: "None" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Door creak" }).click();
  // kept for that server, and shown as chosen next time
  await openEntranceMenu();
  await expect(page.getByRole("menuitemradio", { name: "Door creak" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "None" }).click();
  await openEntranceMenu();
  await expect(page.getByRole("menuitemradio", { name: "None" })).toHaveAttribute("aria-checked", "true");
});

test("right-clicking yourself offers your profile, nickname and ID, not what you would do to others", async ({
  page,
}) => {
  await openServerHarness(page);

  await page.getByRole("button", { name: "Self menu" }).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "View Profile" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copy" })).toBeVisible();
  for (const name of ["Message", "Add friend", "Block", "Mute"])
    await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveCount(0);

  await menu.getByRole("menuitem", { name: "Change nickname" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Change your nickname");
  await dialog.getByLabel("Nickname").fill("Captain");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => serverActions(page)).toEqual([["nickname", 1, 1, "Captain"]]);
});

test("invite links are made with an expiry and a use limit, listed, and revoked", async ({ page }) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Invites");

  await expect(dialog.getByText("No invite links are active.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Expires after" }).click();
  await page.getByRole("option", { name: "1 day" }).click();
  await dialog.getByRole("combobox", { name: "Uses" }).click();
  await page.getByRole("option", { name: "10 uses" }).click();
  await dialog.getByRole("button", { name: "Make link" }).click();

  await expect(dialog.getByLabel("Invite link", { exact: true })).toHaveValue(/\/invite\/code1$/);
  await expect(dialog.getByText("0/10 uses")).toBeVisible();

  await dialog.getByRole("button", { name: "Revoke invite link code1" }).click();
  await expect(dialog.getByText("No invite links are active.")).toBeVisible();
  expect(await serverActions(page)).toEqual([
    ["create-link", 1, { expiresInSeconds: 86400, maxUses: 10 }],
    ["revoke-link", 1, "code1"],
  ]);
});

test("an invite link can be pasted to see where it leads, then joined", async ({ page }) => {
  await openServerHarness(page);

  await page.getByRole("button", { name: "Join server", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Invite link", { exact: true }).fill("not a link!");
  await expect(dialog.getByText("That doesn't look like an invite link.")).toBeVisible();

  await dialog.getByLabel("Invite link", { exact: true }).fill("https://chat.example/invite/Ab3dE5gH7j");
  await expect(dialog.getByText("peer invited you to join")).toBeVisible();
  await expect(dialog.getByText("3 members")).toBeVisible();
  await dialog.getByRole("button", { name: "Join server" }).click();

  await expect.poll(() => serverActions(page)).toEqual([["join-link", "Ab3dE5gH7j"]]);
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.selectedServerId)).toBe(2);
});

test("the audit log says who did what, and filters by kind", async ({ page }) => {
  await openServerHarness(page);
  const dialog = await openSettingsTab(page, "Audit Log");

  const entries = dialog.getByTestId("audit-entry");
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0)).toContainText("owner banned other");
  await expect(entries.nth(0)).toContainText("Told them: spamming");
  await expect(entries.nth(0)).toContainText("For 24 hours");
  await expect(entries.nth(0)).toContainText("Hid 3 messages");
  await expect(entries.nth(1)).toContainText("owner updated the role Moderators");
  await expect(entries.nth(1)).toContainText("Allowed: Ban members");
  await expect(entries.nth(1)).toContainText('Name: "Mods" → "Moderators"');

  await dialog.getByRole("combobox", { name: "Show" }).click();
  await page.getByRole("option", { name: "Member banned" }).click();
  await expect(entries).toHaveCount(1);
  await expect
    .poll(() => serverActions(page))
    .toContainEqual(["audit", 1, expect.objectContaining({ action: "member_ban" })]);
});

test("a voice channel with a user limit shows how full it is", async ({ page }) => {
  await page.route("**/api/**", (route: any) => route.abort());
  await page.goto("/tests/regression/index.html?voice");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(async () => {
    await (window as any).regression.data.selectServer(1);
  });

  await expect(page.locator('[data-channel-id="12"]').getByTitle("Up to 4 people at once")).toHaveText("0/4");
  // no limit, no count
  await expect(page.locator('[data-channel-id="11"]').getByTitle(/Up to/)).toHaveCount(0);
});
