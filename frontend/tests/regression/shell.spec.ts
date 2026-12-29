import { expect, test, type Locator, type Page } from "./test";
import { dragLayoutItem } from "./layout-drag";

const open = async (page: Page, extra = "") => {
  page.on("pageerror", (error) => console.error("Shell fixture:", error.stack));
  await page.goto(`/tests/regression/shell.html?voice&review${extra}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
};

test("a connected conversation offers a red hang-up button while other chats keep their call button", async ({
  page,
}) => {
  await open(page, "&privateCall=31");
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  const sidebar = page.getByRole("complementary", { name: "Friends and conversations", exact: true });
  const main = page.getByRole("region", { name: "Main conversation" });

  await sidebar.locator(".shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect(main.getByRole("button", { name: "Start call", exact: true })).toBeEnabled();
  await expect(main.getByRole("button", { name: "Hang up", exact: true })).toHaveCount(0);

  await sidebar.locator(".shell-conversation-row").filter({ hasText: "Nora" }).click();
  const hangUp = main.getByRole("button", { name: "Hang up", exact: true });
  await expect(hangUp).toBeEnabled();
  await expect(hangUp.locator(".lucide-phone-off")).toBeVisible();
  await expect(hangUp).toHaveCSS("background-color", "rgb(220, 38, 38)");
  await expect(hangUp).toHaveCSS("animation-name", "none");
  await hangUp.click();
  expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([31]);
});

test("Fusion navigation, Friends beside its conversations, recent DMs and persistent call", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  // the call's server follows Friends; with no icon, its initials sit before its name
  await expect(navigation.locator("button:not([data-dock-control])")).toHaveText([
    "Home",
    "Friends",
    /Sound & Signal$/,
  ]);
  await expect(navigation.locator(".shell-dock-server-glyph")).toHaveText("S&");
  const call = page.getByRole("region", { name: "Persistent call controls" });
  await expect(call).toBeVisible();
  await navigation.getByRole("button", { name: "Friends", exact: true }).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  // the friends home is the conversation view with nothing open: the same list beside it
  const sidebar = page.getByRole("complementary", { name: "Friends and conversations" });
  await expect(sidebar.getByRole("button", { name: "Friends Home", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(sidebar.locator(".shell-conversation-copy strong")).toHaveText(["Alice", "Weekend crew", "Nora", "Bob"]);
  await expect(page.getByLabel("Sort conversations")).toHaveText("Recent");
  // and the stage lists the people: friends, around first
  await expect(page.locator(".shell-friend-list .shell-conversation-copy strong")).toHaveText(["Alice", "Bob"]);
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect(page.locator(".shell-friends-page")).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "Friends Home", exact: true })).not.toHaveAttribute("aria-current");
  await expect(sidebar.locator(".shell-conversation-copy strong")).toHaveText(["Alice", "Weekend crew", "Nora", "Bob"]);
  await page.evaluate(() => (window as any).shellHarness.incoming(31));
  await expect(sidebar.locator(".shell-conversation-copy strong").first()).toHaveText("Nora");
  await expect(call).toBeVisible();
  await navigation.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByLabel("Find a server")).toBeVisible();
  await expect(call).toBeVisible();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.locator(".shell-inbox-page h1")).toBeVisible();
  await expect(page.locator(".shell-friend-list .shell-conversation-copy strong")).toHaveText(["Nora", "Weekend crew"]);
  await navigation.getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Channels", exact: true })).toBeVisible();
  await expect(call).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.voiceLeaves.length)).toBe(0);
  expect(errors).toEqual([]);
});

test("Fusion Home is the server directory: a hello, then every server, the active ones or the unread ones", async ({
  page,
}) => {
  await open(page, "&voiceSidebar&alertBadges");
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  const home = navigation.getByRole("button", { name: "Home", exact: true });
  await home.click();
  const directory = page.locator(".shell-servers-page");
  await expect(directory).toBeVisible();
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("button", { name: "Servers", exact: true })).toHaveCount(0);
  await expect(page.locator(".shell-home-page, .shell-hangout-map")).toHaveCount(0);
  await expect(directory.getByRole("button", { name: "Back home", exact: true })).toHaveCount(0);
  // a plain hello by name heads it, with no tagline, nothing explaining the page and no stats
  await expect(directory.getByRole("heading", { level: 1 })).toHaveText("Sup owner");
  await expect(directory.locator(".shell-page-heading p")).toHaveCount(0);
  await expect(directory.locator(".shell-page-eyebrow")).toHaveCount(0);
  await expect(directory.getByLabel("Your activity at a glance")).toHaveCount(0);
  await expect(directory.getByRole("heading", { level: 2 }).first()).toHaveText("Favourites");

  const filters = directory.getByRole("group", { name: "Server filters", exact: true });
  const filter = (name: string) => filters.getByRole("button", { name: new RegExp(`^${name}`) });
  const names = directory.locator(".shell-server-entry strong");
  await expect(filters.getByRole("button")).toHaveText([/^All\s*2$/, /^Active\s*1$/, /^Unread\s*2$/]);
  await expect(filter("All")).toHaveAttribute("aria-pressed", "true");
  await expect(names).toHaveText(["Sound & Signal", "Game On"]);

  // the servers with people in their voice rooms; no favourite among them, so no favourites section
  await filter("Active").click();
  await expect(filter("Active")).toHaveAttribute("aria-pressed", "true");
  await expect(names).toHaveText(["Sound & Signal"]);
  await expect(directory.getByRole("region", { name: "Favourite servers", exact: true })).toHaveCount(0);
  await expect(directory.getByRole("heading", { level: 2 })).toHaveText(["Servers"]);

  // the servers with a badge, the ones that mention you first
  await filter("Unread").click();
  await expect(names).toHaveText(["Sound & Signal", "Game On"]);
  await page.evaluate(() => (window as any).shellHarness.setUnread(20, 1, 1));
  await expect(names).toHaveText(["Game On", "Sound & Signal"]);
  await page.evaluate(() => (window as any).shellHarness.setUnread(13, 0));
  await expect(names).toHaveText(["Game On"]);
  await expect(filter("Unread")).toHaveText(/^Unread\s*1$/);
  await page.evaluate(() => (window as any).shellHarness.setUnread(20, 0));
  await expect(names).toHaveCount(0);
  await expect(directory.getByRole("heading", { name: "You're all caught up.", exact: true })).toBeVisible();

  // a voice room on a card opens it, and its server becomes the page
  await filter("Active").click();
  await directory.getByRole("button", { name: /^The sofa/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(11);
  await expect(navigation.getByRole("button", { name: "Sound & Signal", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(home).not.toHaveAttribute("aria-current");

  // each visit starts from every server; once the rooms empty, nothing is active
  await page.getByRole("button", { name: "Refract home", exact: true }).click();
  await expect(filter("All")).toHaveAttribute("aria-pressed", "true");
  await filter("Active").click();
  await page.evaluate(() => {
    (window as any).shellHarness.finishVoiceRoom(11);
    (window as any).shellHarness.finishVoiceRoom(12);
  });
  await expect(names).toHaveCount(0);
  await expect(filter("Active")).toHaveText(/^Active\s*0$/);
  await expect(directory.getByRole("heading", { name: "Nobody's in voice.", exact: true })).toBeVisible();
});

test("the call's server follows Friends in the dock and leads back to its last text channel", async ({ page }) => {
  await open(page, "&serverIcon");
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  const items = navigation.locator("button:not([data-dock-control])");
  const selected = () => page.evaluate(() => (window as any).shellHarness.selectedChannelId);
  const server = navigation.getByRole("button", { name: "Sound & Signal", exact: true });
  // the harness starts in this server, the call's; away from it, the server stays, its icon as the image
  await expect(server).toHaveAttribute("aria-current", "page");
  await navigation.getByRole("button", { name: "Home", exact: true }).click();
  await expect(items).toHaveText(["Home", "Friends", "Sound & Signal"]);
  await expect(server).not.toHaveAttribute("aria-current");
  await expect(server.locator("img")).toHaveAttribute("src", /^data:image\/svg\+xml/);
  await server.click();
  await expect(server).toHaveAttribute("aria-current", "page");
  await expect.poll(selected).toBe(10);
  await page.locator('.shell-channel[data-channel-id="13"]').click();
  await expect.poll(selected).toBe(13);

  // Leaving for Friends clears the selection; the server stays in the dock to come back to
  await navigation.getByRole("button", { name: "Friends", exact: true }).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await expect(items).toHaveText(["Home", "Friends", "Sound & Signal"]);
  await expect(server).not.toHaveAttribute("aria-current");
  await server.click();
  await expect.poll(selected).toBe(13);
  await expect(page.getByRole("complementary", { name: "Channels", exact: true })).toBeVisible();
  await expect(server).toHaveAttribute("aria-current", "page");

  // Settings is in the profile menu, not the dock
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Config" })).toBeVisible();
  await page.getByRole("button", { name: "Close settings" }).click();

  // browsing another server keeps the call's in the dock, to come back to where it was left
  await page.keyboard.press("Control+k");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Game On/ })
    .click();
  await expect.poll(selected).toBe(20);
  await expect(items).toHaveText(["Home", "Friends", "Sound & Signal"]);
  await expect(server).not.toHaveAttribute("aria-current");
  await server.click();
  await expect.poll(selected).toBe(13);
  await expect(server).toHaveAttribute("aria-current", "page");
});

test("outside a call the dock is Home and Friends, even with a server open", async ({ page }) => {
  page.on("pageerror", (error) => console.error("Shell fixture:", error.stack));
  await page.goto("/tests/regression/shell.html?review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  await expect(page.getByRole("complementary", { name: "Channels", exact: true })).toBeVisible();
  await expect(navigation.locator("button:not([data-dock-control])")).toHaveText(["Home", "Friends"]);
  await expect(navigation.locator("[data-dock-server]")).toHaveCount(0);
  await expect(navigation.getByRole("button", { name: "Settings", exact: true })).toHaveCount(0);
});

test("settings refresh and reconnect preserve Fusion and its active conversation", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Alice", exact: true }).click();
  const conversation = page.getByRole("region", { name: "Main conversation" });
  await expect(conversation.getByText("Message 3000", { exact: true })).toBeVisible();
  const composer = conversation.locator('[contenteditable="true"]');
  await composer.fill("Keep this draft across refresh");
  await page.evaluate(() => (window as any).shellHarness.refreshSettings());
  await page.evaluate(() => (window as any).shellHarness.reconnect());
  await expect(page.locator('.modern-shell[data-layout="fusion"]')).toBeVisible();
  await expect(composer).toHaveText("Keep this draft across refresh");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  await expect(page.getByRole("region", { name: "Persistent call controls" })).toBeVisible();
});

test("a message link opens its message in another server and fetches the context around it", async ({ page }) => {
  await open(page, "&messageLink");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Alice", exact: true }).click();
  const conversation = page.getByRole("region", { name: "Main conversation" });
  await conversation.getByRole("link", { name: /\/message\// }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(20);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.aroundCalls)).toContainEqual([20, 999]);
  await expect(page.getByText("Owner, come look at the new design", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Persistent call controls" })).toBeVisible();
});

test("the header profile menu opens the current profile by keyboard, restores focus and opens settings", async ({
  page,
}) => {
  // profiles are fetched by GUID
  await page.route("**/user/*/profile", (route) =>
    route.fulfill({
      json: {
        profile: {
          user: { id: 1, username: "owner", displayName: "Owner" },
          bio: "The owner profile",
          badges: [],
          mutualServers: [],
          mutualFriends: [],
        },
      },
    }),
  );
  await open(page, "&userDrag");
  const profileButton = page.locator(".shell-header").getByRole("button", { name: "User profile", exact: true });
  await expect(profileButton).toBeVisible();
  const avatar = profileButton.locator("img");
  await expect(avatar).toHaveAttribute("src", /^data:image\/svg\+xml,/);
  await expect.poll(() => avatar.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await profileButton.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu.getByText("owner", { exact: true })).toBeVisible();
  await expect(menu.getByText("@owner", { exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: "View profile", exact: true }).press("Enter");
  const profile = page.getByRole("dialog", { name: "Owner's profile", exact: true });
  await expect(profile).toBeVisible();
  await expect(profile.getByText("The owner profile", { exact: true })).toBeVisible();
  await profile.getByRole("button", { name: "Close", exact: true }).click();
  await expect(profile).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  await expect(profileButton).toBeFocused();
  await profileButton.click();
  await menu.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Config", exact: true })).toBeVisible();
});

test("the profile menu sets presence without resending the status message", async ({ page }) => {
  await open(page);
  const calls = () => page.evaluate(() => (window as any).shellHarness.statusCalls);
  const openStatus = async () => {
    await page.getByRole("button", { name: "User profile", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Set status/ }).click();
  };
  await openStatus();
  await expect(page.getByRole("menuitemradio")).toHaveText(["Online", "Away", "Busy", "Do not disturb", "Invisible"]);
  await page.getByRole("menuitemradio", { name: /^Do not disturb/ }).click();
  await expect.poll(calls).toEqual([{ activeStatus: "dnd", statusMessage: undefined, statusEmoji: undefined }]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await openStatus();
  await expect(page.getByRole("menuitemradio", { name: /^Do not disturb/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("menuitem", { name: /^Set status/ })).toContainText("Do not disturb");
  await expect(page.locator(".shell-profile-button .bg-red-500")).toHaveCount(1);
  await page.getByRole("menuitemradio", { name: /^Invisible/ }).click();
  await expect
    .poll(async () => (await calls()).at(-1))
    .toEqual({
      activeStatus: "offline",
      statusMessage: undefined,
      statusEmoji: undefined,
    });
  await expect(page.locator(".shell-profile-button .bg-gray-500")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await openStatus();
  await page.getByRole("menuitemradio", { name: "Away", exact: true }).click();
  await expect(page.locator(".shell-profile-button .bg-yellow-500")).toHaveCount(1);
});

test("a custom emoji can be picked for the status and shows as its image", async ({ page }) => {
  const path = "/api/v1/media/custom_emoji/media%3Alocalhost%3A22222222-2222-4222-8222-222222222222";
  await page.route(`**${path}`, (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
    }),
  );
  await open(page, "&customEmoji");
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Set status/ }).click();
  await page.getByTitle("add emoji").last().click();
  await expect(page.locator('[data-slot="popover-content"]')).toBeInViewport({ ratio: 1 });
  await page.getByPlaceholder(/^search/).fill("party");
  await page.getByTitle(":party:", { exact: true }).click();
  await expect(page.getByTitle("add emoji").last().locator(`img[src$="${path}"]`)).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).shellHarness.statusCalls.at(-1)?.statusEmoji))
    .toBe("<emoji:party:media:localhost:22222222-2222-4222-8222-222222222222:gif>");
});

test("Friends opens the most recent badged conversation and focuses its composer", async ({ page }) => {
  await open(page, "&alertBadges");
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  const composer = page.locator('.shell-conversation-pane [contenteditable="true"]');
  await page.evaluate(() => (window as any).shellHarness.deferMessages(30));
  await navigation.getByRole("button", { name: /^Friends/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingMessageLoads())).toContain(30);
  const main = page.getByRole("region", { name: "Main conversation" });
  await expect(main.locator("[data-message-scroll]").getByRole("status")).toContainText("Loading messages…");
  await expect(main.locator(".refract-message-skeleton-row")).toHaveCount(4);
  const viewport = await main.locator("[data-message-scroll]").boundingBox();
  const loadingLabel = await main.locator(".refract-loading-status").boundingBox();
  expect(viewport && loadingLabel).toBeTruthy();
  expect(viewport!.y + viewport!.height - (loadingLabel!.y + loadingLabel!.height)).toBeLessThanOrEqual(24);
  await page.evaluate(() => (window as any).shellHarness.releaseMessages(30));
  await expect(main.locator(".refract-message-skeleton-row")).toHaveCount(0);
  await expect(composer).toBeFocused();
  await page.keyboard.type("Reply to Alice");
  await expect(composer).toHaveText("Reply to Alice");
  await navigation.getByRole("button", { name: "Home", exact: true }).click();
  await page.evaluate(() =>
    (window as any).shellHarness.emit("channel:message:added", {
      message: {
        id: 99901,
        guid: "newest",
        channelId: 31,
        serverId: null,
        createdBy: 3,
        content: "Newest unread conversation",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    }),
  );
  await navigation.getByRole("button", { name: /^Friends/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(31);
  await expect(composer).toBeFocused();
  await page.keyboard.type("Reply to Nora");
  await expect(composer).toHaveText("Reply to Nora");
});

test("the profile menu saves after another session changes the open status menu", async ({ page }) => {
  await open(page);
  const calls = () => page.evaluate(() => (window as any).shellHarness.statusCalls);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Set status/ }).click();
  await page.evaluate(() =>
    (window as any).shellHarness.emit("user:status", {
      userId: 1,
      activeStatus: "idle",
      statusMessage: "Updated from another session",
      statusEmoji: "🌴",
    }),
  );
  await expect(page.getByRole("menuitemradio", { name: /^Away/ })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: /^Online/ }).click();
  await expect
    .poll(async () => (await calls()).at(-1))
    .toEqual({ activeStatus: "online", statusMessage: undefined, statusEmoji: undefined });
});

test("Fusion sidebar shows the server banner above its name and keeps collapse controls inside the sidebar", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "Channels", exact: true });
  const header = page.locator(".shell-header");
  await expect(sidebar.locator(".fusion-server-banner")).toHaveAttribute("data-has-banner", "false");
  await expect(sidebar.locator(".fusion-server-banner-fallback")).toBeVisible();
  await expect(header.getByRole("button", { name: "Collapse channels", exact: true })).toHaveCount(0);

  const bannerUrl =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="200"><rect width="440" height="200" fill="#456789"/></svg>',
    );
  await page.evaluate((url) => {
    (window as any).shellHarness.emit("server:updated", {
      server: {
        id: 1,
        name: "Sound & Signal",
        icon: null,
        banner: { url, extension: "svg" },
        color: "#456789",
        description: "A place for friends",
      },
    });
  }, bannerUrl);
  const banner = sidebar.getByRole("img", { name: "Sound & Signal server banner", exact: true });
  await expect(banner).toHaveAttribute("src", bannerUrl);
  await expect.poll(() => banner.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const serverActions = sidebar.getByRole("button", { name: "Sound & Signal server actions", exact: true });
  const bannerBox = (await banner.boundingBox())!;
  const nameBox = (await serverActions.boundingBox())!;
  expect(nameBox.y).toBeGreaterThanOrEqual(bannerBox.y + bannerBox.height);
  await serverActions.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Server settings", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(serverActions).toBeFocused();

  // all but clear over the banner art until the pointer reaches it
  const collapse = sidebar.getByRole("button", { name: "Collapse channels", exact: true });
  const opacity = () => collapse.evaluate((button) => Number(getComputedStyle(button).opacity));
  await page.mouse.move(0, 0);
  await expect.poll(opacity).toBeLessThan(0.3);
  await collapse.hover();
  await expect.poll(opacity).toBe(1);
  await collapse.click();
  await expect(sidebar).toHaveCount(0);
  const reopen = page.getByRole("button", { name: "Expand channels", exact: true });
  await expect(reopen).toBeVisible();
  await expect(reopen).toBeFocused();
  await reopen.press("Enter");
  await expect(sidebar.getByRole("button", { name: "Collapse channels", exact: true })).toBeFocused();
  await expect(banner).toBeVisible();
});

test("sidebar channels sit in their categories and drag into others, or with their whole category", async ({
  page,
}) => {
  const toServer = async () => {
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  };
  await open(page, "&serverIcon&voiceSidebar&categories");
  await toServer();
  const sidebar = page.getByRole("complementary", { name: "Channels", exact: true });
  const names = sidebar.locator("button.shell-channel .shell-channel-name");
  const categoryNames = sidebar.locator(".shell-channel-category h2");
  const inCategory = (name: string) =>
    sidebar.getByRole("group", { name, exact: true }).locator("button.shell-channel .shell-channel-name");
  const row = (name: string) => sidebar.locator("button.shell-channel").filter({ hasText: name });
  const header = (name: string) => sidebar.locator(".shell-channel-category-header").filter({ hasText: name });
  const toggle = (name: string) => sidebar.getByRole("button", { name, exact: true });
  const layout = () => page.evaluate(() => (window as any).shellHarness.layoutCalls);

  // as Server Settings arranges them: general in no category, text and voice together in theirs
  await expect(categoryNames).toHaveText(["Hangout", "Studio"]);
  await expect(names).toHaveText(["general", "The sofa", "Quiet corner", "art-room"]);

  // onto the top half of a voice channel: the text channel goes above it, into its category
  await dragLayoutItem(page, row("art-room"), row("Quiet corner"), {
    targetPosition: { x: 40, y: 4 },
    side: "before",
  });
  await expect(inCategory("Hangout")).toHaveText(["The sofa", "art-room", "Quiet corner"]);
  await expect.poll(layout).toHaveLength(1);
  // Positions count within the category; the complete order survives queued saves.
  expect((await layout())[0]).toEqual({
    serverId: 1,
    channels: [
      { id: 10, categoryId: null, position: 0 },
      { id: 11, categoryId: 50, position: 0 },
      { id: 13, categoryId: 50, position: 1 },
      { id: 12, categoryId: 50, position: 2 },
    ],
    categories: [],
  });
  // the category it left stays, somewhere to drop
  await expect(categoryNames).toHaveText(["Hangout", "Studio"]);
  await expect(inCategory("Studio")).toHaveCount(0);

  // a category moves whole: Studio dropped over Hangout's first channel goes above Hangout,
  // which keeps its channels, and that channel stays where it was
  // Hovering scrolls the header and destination clear of the floating call panel.
  const studio = header("Studio").getByRole("button", { name: "Studio", exact: true });
  await dragLayoutItem(page, studio, row("The sofa"), {
    targetPosition: { x: 40, y: 4 },
    side: "before",
    sourceIndicator: sidebar.getByRole("group", { name: "Studio", exact: true }),
    targetIndicator: sidebar.getByRole("group", { name: "Hangout", exact: true }),
  });
  await expect(categoryNames).toHaveText(["Studio", "Hangout"]);
  await expect(inCategory("Hangout")).toHaveText(["The sofa", "art-room", "Quiet corner"]);
  await expect.poll(layout).toHaveLength(2);
  expect((await layout())[1]).toEqual({
    serverId: 1,
    channels: [],
    categories: [
      { id: 51, position: 0 },
      { id: 50, position: 1 },
    ],
  });

  // from the keyboard, across a category's edge, keeping focus on the moved channel
  await row("general").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(inCategory("Studio")).toHaveText(["general"]);
  await expect(row("general")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(inCategory("Hangout")).toHaveText(["general", "The sofa", "art-room", "Quiet corner"]);
  await expect(row("general")).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(inCategory("Studio")).toHaveText(["general"]);
  await expect.poll(layout).toHaveLength(5);

  // collapsed, a category still shows the call you are in
  await toggle("Hangout").click();
  await expect(toggle("Hangout")).toHaveAttribute("aria-expanded", "false");
  await expect(inCategory("Hangout")).toHaveText(["The sofa"]);
  // and stays collapsed on this device
  await page.reload();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await toServer();
  await expect(toggle("Hangout")).toHaveAttribute("aria-expanded", "false");
  await expect(inCategory("Hangout")).toHaveText(["The sofa"]);
  await toggle("Hangout").click();
  await expect(inCategory("Hangout")).toHaveText(["The sofa", "Quiet corner"]);
});

async function openCategorisedSidebar(page: Page) {
  await open(page, "&serverIcon&voiceSidebar&categories");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "Channels", exact: true });
  const row = (name: string) => sidebar.locator("button.shell-channel").filter({ hasText: name });
  await row("general").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(sidebar.getByRole("group", { name: "Hangout", exact: true }).locator(".shell-channel-name")).toHaveText([
    "general",
    "The sofa",
    "Quiet corner",
  ]);
  // The keyboard move restores focus in an animation frame; finish that before measuring the drag.
  await expect(row("general")).toBeFocused();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.layoutCalls.length)).toBe(1);
  return { sidebar, sourceRow: row("general") };
}

async function startChannelPointerDrag(page: Page, row: Locator) {
  const source = (await row.locator(".shell-channel-name").boundingBox())!;
  await page.mouse.move(source.x + 12, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + 24, source.y + source.height / 2);
  await expect(row).toHaveAttribute("data-dragging", "true");
  return source;
}

test("a categorised channel drag can be cancelled and then dropped outside its category", async ({ page }) => {
  const { sidebar, sourceRow } = await openCategorisedSidebar(page);
  const dropZone = sidebar.locator(".shell-channel-drop-zone");
  // out of the way until a channel is dragged
  await expect(dropZone).toBeHidden();
  const dragToUncategorised = async () => {
    await startChannelPointerDrag(page, sourceRow);
    await expect(dropZone).toBeVisible();
    const target = (await dropZone.boundingBox())!;
    await page.mouse.move(target.x + 40, target.y + target.height / 2, { steps: 5 });
    await page.mouse.move(target.x + 41, target.y + target.height / 2);
    await expect(dropZone).toHaveAttribute("data-drop-into", "true");
  };

  await dragToUncategorised();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(sourceRow).not.toHaveAttribute("data-dragging");
  // the zone is unmounted once the drag ends, so there is no attribute left to inspect
  await expect(dropZone).toBeHidden();
  await expect(sidebar.getByRole("group", { name: "Hangout", exact: true }).locator(".shell-channel-name")).toHaveText([
    "general",
    "The sofa",
    "Quiet corner",
  ]);
  expect(await page.evaluate(() => (window as any).shellHarness.layoutCalls.length)).toBe(1);

  await dragToUncategorised();
  await page.mouse.up();
  await expect(sidebar.locator(".shell-channel-loose .shell-channel-name")).toHaveText(["general"]);
  await expect(sidebar.getByRole("group", { name: "Hangout", exact: true }).locator(".shell-channel-name")).toHaveText([
    "The sofa",
    "Quiet corner",
  ]);
  await expect(dropZone).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.layoutCalls)).toHaveLength(2);
  expect(await page.evaluate(() => (window as any).shellHarness.layoutCalls[1])).toEqual({
    serverId: 1,
    channels: [
      { id: 10, categoryId: null, position: 0 },
      { id: 11, categoryId: 50, position: 0 },
      { id: 12, categoryId: 50, position: 1 },
      { id: 13, categoryId: 51, position: 0 },
    ],
    categories: [],
  });
});

test("Fusion direct-message sidebar can be collapsed and reopened from the left edge", async ({ page }) => {
  await open(page);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  const sidebar = page.getByRole("complementary", { name: "Friends and conversations", exact: true });
  await sidebar.getByRole("button", { name: "Collapse channels", exact: true }).click();
  await expect(sidebar).toHaveCount(0);
  const reopen = page.getByRole("button", { name: "Expand channels", exact: true });
  await expect(reopen).toBeFocused();
  await reopen.press("Enter");
  await expect(sidebar.getByRole("button", { name: "Collapse channels", exact: true })).toBeFocused();
  await expect(
    page.getByRole("region", { name: "Main conversation" }).getByText("Message 3000", { exact: true }),
  ).toBeVisible();
});

const optionNames = (scope: Locator) =>
  scope.getByRole("option").evaluateAll((options) => options.map((option) => option.getAttribute("aria-label")));
const pickedNames = (scope: Locator) =>
  scope
    .getByRole("button", { name: /^Remove / })
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!.replace(/^Remove /, "")));

test("a new message goes to friends picked like email addresses, and two or more start a group", async ({ page }) => {
  await open(page);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  await page.getByRole("button", { name: "New message", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New message" });
  const to = dialog.getByRole("combobox", { name: "To", exact: true });
  await expect(to).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Open chat" })).toBeDisabled();

  // typed and picked with Enter, then one clicked from the list
  await to.fill("ali");
  await expect.poll(() => optionNames(dialog)).toEqual(["Alice"]);
  await to.press("Enter");
  await expect.poll(() => pickedNames(dialog)).toEqual(["Alice"]);
  await expect(dialog).toContainText("Your direct message with Alice.");
  await dialog.getByRole("option", { name: "Bob" }).click();
  await expect.poll(() => pickedNames(dialog)).toEqual(["Alice", "Bob"]);
  await expect(dialog).toContainText("A new group with Alice and Bob.");
  // Backspace in the empty box takes the last one off, and it can go back on
  await to.press("Backspace");
  await expect.poll(() => pickedNames(dialog)).toEqual(["Alice"]);
  await dialog.getByRole("option", { name: "Bob" }).click();
  await expect(dialog.getByRole("button", { name: "Start group" })).toBeEnabled();

  await dialog.getByRole("textbox", { name: "Message", exact: true }).fill("Plans for Saturday?");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(33);
  await expect
    .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
    .toContainEqual({ channelId: 33, content: "Plans for Saturday?" });
  await expect(
    page.getByRole("region", { name: "Main conversation" }).getByText("Plans for Saturday?", { exact: true }),
  ).toBeVisible();
});

test("people added to a conversation either join it with its history or start a new group", async ({ page }) => {
  await open(page);
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  const main = page.getByRole("region", { name: "Main conversation" });
  const calls = () => page.evaluate(() => (window as any).shellHarness.memberCalls);
  await navigation.getByRole("button", { name: "Friends", exact: true }).click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();

  // a direct message starts on a new group, keeping what the two said theirs
  await main.getByRole("button", { name: "Add people", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Add people" });
  await expect(dialog).toContainText("your conversation with Alice");
  await expect(dialog.getByRole("radio", { name: /Start a new group/ })).toBeChecked();
  await expect.poll(() => optionNames(dialog)).toEqual(["Bob"]);
  await dialog.getByRole("option", { name: "Bob" }).click();
  await dialog.getByRole("button", { name: "Start group", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(33);
  expect(await calls()).toEqual([]);

  // a group shares its history by default
  const sidebar = page.getByRole("complementary", { name: "Friends and conversations", exact: true });
  await navigation.getByRole("button", { name: "Friends", exact: true }).click();
  await sidebar.locator(".shell-conversation-row").filter({ hasText: "Weekend crew" }).click();
  await main.getByRole("button", { name: "Add people", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Add people" });
  await expect(dialog.getByRole("radio", { name: /Share the chat history/ })).toBeChecked();
  // Alice is already in it, Nora is not a friend: only Bob is offered
  await expect.poll(() => optionNames(dialog)).toEqual(["Bob"]);
  await dialog.getByRole("combobox", { name: "Add", exact: true }).fill("bo");
  await dialog.getByRole("combobox", { name: "Add", exact: true }).press("Enter");
  await dialog.getByRole("button", { name: "Add to conversation", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(calls).toEqual([["add", 32, [4]]]);
  await expect(page.getByText("Added Bob")).toBeVisible();

  // and then one of them can leave it
  await main.getByRole("button", { name: "Leave group", exact: true }).click();
  await page.getByRole("dialog", { name: "Leave Weekend crew?" }).getByRole("button", { name: "Leave group" }).click();
  await expect.poll(calls).toEqual([
    ["add", 32, [4]],
    ["remove", 32, [1]],
  ]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(null);
  // left with nothing open, the stage is the friends home rather than an empty pane
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Friends Home", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(sidebar.locator(".shell-conversation-row").filter({ hasText: "Weekend crew" })).toHaveCount(0);
});

test("split conversations keep both histories and the launcher can create an unmessaged friend's DM", async ({
  page,
}) => {
  await open(page);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await page.getByRole("button", { name: "Open Weekend crew in split view", exact: true }).click();
  const primary = page.getByRole("region", { name: "Main conversation" });
  const secondary = page.getByRole("region", { name: "Second conversation" });
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close split view", exact: true }).click();
  await expect(secondary).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByRole("textbox", { name: "Search people, channels, servers and messages", exact: true }).fill("Bob");
  await page.getByRole("button", { name: "Open Bob in split view", exact: true }).click();
  await expect(secondary.getByText("Message 3300", { exact: true })).toBeVisible();
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
});

test("the launcher finds messages anywhere and opens one in its own server", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page
    .getByRole("textbox", { name: "Search people, channels, servers and messages", exact: true })
    .fill("Message 2000");
  const result = page.locator(".shell-launcher-message").filter({ hasText: "Message 2000" });
  await expect(result).toBeVisible();
  await expect(result).toContainText("#projects · Game On");
  await expect
    .poll(() => page.evaluate(() => (window as any).shellHarness.searchRequests.at(-1)))
    .toEqual({ scope: "everywhere", query: "Message 2000", offset: 0 });

  await result.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(20);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedServerId)).toBe(2);
});

{
  test("Fusion: Split view picker opens a second chat and preserves drafts", async ({ page }) => {
    await open(page);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Friends", exact: true })
      .click();
    await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
    const primary = page.getByRole("region", { name: "Main conversation" });
    const secondary = page.getByRole("region", { name: "Second conversation" });
    const draft = primary.locator('[contenteditable="true"]');
    await draft.fill("Keep my draft");
    await draft.evaluate((node) => {
      (window as any).originalComposer = node;
    });
    await page.getByRole("button", { name: "Split view", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Open in split view" });
    await expect(picker.getByRole("button", { name: "Alice", exact: true })).toHaveCount(0);
    await picker.getByRole("button", { name: "Weekend crew", exact: true }).click();
    await expect(secondary.getByText("Message 3200", { exact: true })).toBeVisible();
    await expect(draft).toHaveText("Keep my draft");
    expect(await draft.evaluate((node) => node === (window as any).originalComposer)).toBe(true);
    const secondComposer = secondary.locator('[contenteditable="true"]');
    await secondComposer.fill("Message in the second pane");
    await secondComposer.press("Enter");
    await expect
      .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
      .toContainEqual({ channelId: 32, content: "Message in the second pane" });
    await expect(primary.getByText("Message in the second pane", { exact: true })).toHaveCount(0);
    await page.getByRole("separator", { name: "Resize conversations" }).press("ArrowLeft");
    await page.getByRole("button", { name: "Close split view", exact: true }).click();
    await expect(draft).toHaveText("Keep my draft");
    expect(await draft.evaluate((node) => node === (window as any).originalComposer)).toBe(true);
  });

  test("Fusion: any server's text channel opens beside a direct message, named with its server", async ({ page }) => {
    await open(page);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Friends", exact: true })
      .click();
    await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
    const primary = page.getByRole("region", { name: "Main conversation" });
    const secondary = page.getByRole("region", { name: "Second conversation" });
    await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Split view", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Open in split view" });
    // no server is open, yet each one's text channels are offered, with the server's name beside them
    const projects = picker.getByRole("button", { name: "projects in Game On", exact: true });
    await expect(projects).toContainText("Game On");
    await expect(picker.getByRole("button", { name: "general in Sound & Signal", exact: true })).toContainText(
      "Sound & Signal",
    );
    await expect(picker.getByRole("button", { name: /The sofa/ })).toHaveCount(0);
    // a server's name finds its channels
    await picker.getByRole("textbox", { name: "Search people and channels", exact: true }).fill("game");
    await expect(picker.locator(".shell-launcher-row")).toHaveCount(1);
    await projects.click();
    await expect(secondary.getByText("Message 2000", { exact: true })).toBeVisible();
    await expect(secondary.locator("[data-channel-header]")).toContainText("Game On");
    const composer = secondary.locator('[contenteditable="true"]');
    await composer.fill("Hello from beside Alice");
    await composer.press("Enter");
    await expect
      .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
      .toContainEqual({ channelId: 20, content: "Hello from beside Alice" });
    await expect(primary.getByText("Hello from beside Alice", { exact: true })).toHaveCount(0);
    // the direct message stays the open conversation, with no server opened behind it
    await expect(page.getByRole("complementary", { name: "Friends and conversations" })).toBeVisible();
    expect(
      await page.evaluate(() => {
        const harness = (window as any).shellHarness;
        return [harness.selectedChannelId, harness.selectedServerId];
      }),
    ).toEqual([30, null]);
    await page.getByRole("complementary", { name: "Friends and conversations" }).getByText("Nora").click();
    await expect(primary.getByText("Message 3100", { exact: true })).toBeVisible();
    await expect(secondary.getByText("Message 2000", { exact: true })).toBeVisible();
  });

  test("Fusion: native browser dragging opens a conversation beside a chat", async ({ page }) => {
    await open(page);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Friends", exact: true })
      .click();
    await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
    const source = page
      .getByRole("complementary", { name: "Friends and conversations" })
      .locator(".shell-conversation-row")
      .filter({ hasText: "Nora" });
    await source.dragTo(
      page.getByRole("region", { name: "Main conversation" }).getByText("Message 3000", { exact: true }),
    );
    await expect(
      page.getByRole("region", { name: "Second conversation" }).getByText("Message 3100", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  });

  test("Fusion: split view remains a split on smaller web screens", async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 900 });
    await open(page);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Friends", exact: true })
      .click();
    await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
    await page.getByRole("button", { name: "Split view", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Open in split view" })
      .getByRole("button", { name: "Weekend crew", exact: true })
      .click();
    for (const width of [720, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(
        page.getByRole("region", { name: "Main conversation" }).getByText("Message 3000", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Second conversation" }).getByText("Message 3200", { exact: true }),
      ).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  });

  test("Fusion: a stream stays mounted beside a working chat", async ({ page }) => {
    await open(page);
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
    await page
      .getByRole("complementary", { name: "Channels", exact: true })
      .getByRole("button", { name: /The sofa/ })
      .click();
    await page.evaluate(() => (window as any).shellHarness.stream.request());
    const primary = page.getByRole("region", { name: "Main conversation" });
    const video = primary.locator('[data-video-identity="target"]');
    await expect(video).toBeVisible();
    await video.evaluate((node) => {
      (window as any).originalVideo = node;
    });
    await page.getByRole("button", { name: "Split view", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Open in split view" })
      .getByRole("button", { name: "general in Sound & Signal", exact: true })
      .click();
    const secondary = page.getByRole("region", { name: "Second conversation" });
    await expect(secondary.getByText("Message 1000", { exact: true })).toBeVisible();
    await secondary.locator('[contenteditable="true"]').fill("Chat while watching");
    await secondary.locator('[contenteditable="true"]').press("Enter");
    await expect
      .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
      .toContainEqual({ channelId: 10, content: "Chat while watching" });
    expect(await video.evaluate((node) => node === (window as any).originalVideo)).toBe(true);
    await page.getByRole("button", { name: "Close split view", exact: true }).click();
    expect(await video.evaluate((node) => node === (window as any).originalVideo)).toBe(true);
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.voiceLeaves.length)).toBe(0);
  });
}

test("Fusion remains usable at desktop, tablet and phone widths", async ({ page }) => {
  {
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page);
      const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
      await navigation.getByRole("button", { name: "Home", exact: true }).click();
      await expect(page.locator(".shell-servers-page")).toBeVisible();
      const shellBox = await page.locator(".modern-shell").boundingBox();
      expect(shellBox?.height).toBe(900);
      {
        const dock = await navigation.boundingBox();
        expect(dock!.y).toBeGreaterThan(800);
        expect(dock!.y + dock!.height).toBeLessThanOrEqual(900);
      }
      await navigation.getByRole("button", { name: "Friends", exact: true }).click();
      await expect(page.locator(".shell-friends-page h1")).toBeVisible();
      await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
      await expect(page.getByRole("region", { name: "Main conversation" })).toBeVisible();
      const composer = await page.locator('[contenteditable="true"]').boundingBox();
      const call = await page.getByRole("region", { name: "Persistent call controls" }).boundingBox();
      const overlapWidth = Math.max(
        0,
        Math.min(composer!.x + composer!.width, call!.x + call!.width) - Math.max(composer!.x, call!.x),
      );
      const overlapHeight = Math.max(
        0,
        Math.min(composer!.y + composer!.height, call!.y + call!.height) - Math.max(composer!.y, call!.y),
      );
      expect(overlapWidth * overlapHeight).toBe(0);
      await navigation.getByRole("button", { name: "Home", exact: true }).click();
      await expect(page.getByLabel("Find a server")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
      await expect(page.getByRole("region", { name: "Persistent call controls" })).toBeVisible();
    }
  }
});

test("clicking a text channel or choosing a chat in the launcher puts the caret in its message box", async ({
  page,
}) => {
  await open(page);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Sound & Signal", exact: true })
    .click();
  const channels = page.getByRole("complementary", { name: "Channels", exact: true });
  const composer = page.locator('.shell-conversation-pane [contenteditable="true"]');
  await channels.locator('[data-channel-id="10"]').click();
  await expect(composer).toBeFocused();
  // already open: a second click still lands there
  await page.getByRole("button", { name: "Inbox", exact: true }).focus();
  await channels.locator('[data-channel-id="10"]').click();
  await expect(composer).toBeFocused();

  await page.keyboard.press("Control+K");
  await page.getByRole("textbox", { name: "Search people, channels, servers and messages", exact: true }).fill("Nora");
  await page.locator(".shell-launcher-row").filter({ hasText: "Nora" }).getByRole("button").first().click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(31);
  await expect(composer).toBeFocused();
});

test("a conversation with someone who is not a friend can be removed, and comes back when they write", async ({
  page,
}) => {
  await open(page);
  const harness = () => page.evaluate(() => (window as any).shellHarness.visibilityCalls);
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  const rows = page.locator(".shell-friend-list .shell-conversation-copy strong");
  await expect(rows).toHaveText(["Weekend crew", "Nora"]);
  const remove = page.getByRole("button", { name: "Hide conversation with Nora", exact: true });
  await remove.click();
  await expect(rows).toHaveText(["Weekend crew"]);
  expect(await harness()).toEqual([["hide", 31]]);

  // Gone from the conversations beside Friends too; existing friend chats can also be hidden.
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Friends", exact: true })
    .click();
  const conversations = page
    .getByRole("complementary", { name: "Friends and conversations", exact: true })
    .locator(".shell-conversation-copy strong");
  await expect(conversations).toHaveText(["Alice", "Weekend crew", "Bob"]);
  await expect(page.getByRole("button", { name: "Hide conversation with Alice", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide conversation with Bob", exact: true })).toHaveCount(0);
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(conversations).toHaveText(["Alice", "Weekend crew", "Nora", "Bob"]);
  expect(await harness()).toEqual([
    ["hide", 31],
    ["show", 31],
  ]);

  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await remove.click();
  await expect(rows).toHaveText(["Weekend crew"]);
  await page.evaluate(() => (window as any).shellHarness.incoming(31));
  await expect(rows).toHaveText(["Nora", "Weekend crew"]);
});

test("the profile Back control restores the server channel and member list", async ({ page }) => {
  await open(page, "&userDrag");
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  await navigation.getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await page.getByRole("complementary", { name: "Channels", exact: true }).locator('[data-channel-id="10"]').click();
  const member = page.locator('[data-member-user-id="2"]');
  await expect(member).toBeVisible();
  await member.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const harness = (window as any).shellHarness;
        return [harness.selectedServerId, harness.selectedChannelId];
      }),
    )
    .toEqual([1, 10]);
  await expect(member).toBeVisible();
  await expect(page.locator(".shell-friends-page")).toHaveCount(0);
});

test("the mouse's back and forward buttons move through the pages and conversations visited", async ({ page }) => {
  await open(page);
  const url = page.url();
  const navigation = page.getByRole("navigation", { name: "Main navigation", exact: true });
  const selected = () =>
    page.evaluate(() => {
      const harness = (window as any).shellHarness;
      return [harness.selectedServerId, harness.selectedChannelId];
    });
  // Playwright's mouse has no side buttons, so press them the way the browser reports them
  const side = (button: 3 | 4) =>
    page.evaluate((button) => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { button, bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new MouseEvent("mouseup", { button, bubbles: true, cancelable: true }));
    }, button);

  await navigation.getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await page.getByRole("complementary", { name: "Channels", exact: true }).locator('[data-channel-id="10"]').click();
  await expect.poll(selected).toEqual([1, 10]);
  await navigation.getByRole("button", { name: "Friends", exact: true }).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await expect.poll(selected).toEqual([null, 30]);

  await side(3);
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await expect.poll(selected).toEqual([null, null]);
  await side(3);
  await expect.poll(selected).toEqual([1, 10]);
  await expect(page.getByRole("complementary", { name: "Channels", exact: true })).toBeVisible();
  await side(4);
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await side(4);
  await expect.poll(selected).toEqual([null, 30]);
  // already at the newest place, and the browser stayed on the app
  await side(4);
  await expect.poll(selected).toEqual([null, 30]);
  expect(page.url()).toBe(url);

  // push to talk bound to a side button keeps it to itself
  await page.evaluate(() =>
    window.addEventListener("mouseup", (event) => event.button === 3 && event.preventDefault(), true),
  );
  await side(3);
  await expect.poll(selected).toEqual([null, 30]);
});
