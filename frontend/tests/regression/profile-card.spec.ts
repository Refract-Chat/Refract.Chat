import { expect, test, type Page } from "./test";

for (const target of ["avatar", "name"] as const) {
  test(`double clicking a message author's ${target} opens their full profile`, async ({ page }) => {
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/index.html?composer");
    const message = page.locator('[data-message-id="1000"]');
    await expect(message).toBeVisible();
    // A stream must not change what double-clicking a message author does.
    await page.evaluate(() => (window as any).regression.userStream(30, "screen"));
    const author =
      target === "avatar" ? message.locator('[data-slot="avatar"]') : message.getByText("peer", { exact: true });
    await author.dblclick();
    const profile = page.getByRole("dialog", { name: "peer's profile", exact: true });
    await expect(profile.getByRole("button", { name: "Message @peer", exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
  });
}

test("Message in a user menu opens their local DM from a selected server", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.getByTestId("messages")).toContainText("1000");
  await page.getByRole("button", { name: "Peer menu", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Message", exact: true }).click();
  await expect(page.getByTestId("channel")).toHaveText("30");
  await expect(page.getByTestId("server")).toHaveText("home");
  await expect(page.getByTestId("messages")).toContainText("3000");
});

for (const surface of ["menu", "profile"] as const) {
  test(`a failed ${surface} DM request explains the failure and can be retried`, async ({ page }) => {
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/index.html?failOpenConversation");
    await expect(page.getByTestId("ready")).toHaveText("true");
    await expect(page.getByTestId("messages")).toContainText("1000");
    const open = async () => {
      if (surface === "menu") {
        await page.getByRole("button", { name: "Peer menu", exact: true }).click({ button: "right" });
        await page.getByRole("menuitem", { name: "Message", exact: true }).click();
      } else {
        await page
          .getByRole("dialog", { name: "peer's profile", exact: true })
          .getByRole("button", { name: "Message @peer", exact: true })
          .click();
      }
    };
    if (surface === "profile") {
      await page.getByRole("button", { name: "Peer profile", exact: true }).click();
      await page.getByRole("button", { name: "View full profile" }).click();
    }
    await open();
    await expect(page.getByText("Conversation unavailable. Try again.", { exact: true })).toBeVisible();
    await expect(page.getByTestId("channel")).toHaveText("10");
    await expect(page.getByTestId("server")).toHaveText("1");
    await open();
    await expect(page.getByTestId("channel")).toHaveText("30");
    await expect(page.getByTestId("server")).toHaveText("home");
  });
}

async function openProfile(page: Page, query = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?${query}`);
  await expect(page.getByTestId("ready")).toHaveText("true");
  // Populate the DM cache before returning to a server: sending from the card
  // must refresh it even without a socket subscription to the conversation.
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.getByTestId("messages")).toContainText("3000");
  await page.evaluate(() => {
    (window as any).regression.data.selectServer(1);
    (window as any).regression.data.selectChannel(10);
  });
  await expect(page.getByTestId("messages")).toContainText("1000");
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toBeVisible();
}

test("sending from a profile opens the DM with the newly sent message", async ({ page }) => {
  await openProfile(page);
  await page.getByRole("textbox", { name: "Message @peer" }).fill("hello from the card");
  await page.getByRole("button", { name: "Send a direct message to peer" }).click();
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toHaveCount(0);
  await expect(page.getByTestId("channel")).toHaveText("30");
  await expect(page.getByTestId("server")).toHaveText("home");
  await expect(page.getByTestId("messages")).toContainText("90000");
  expect(await page.evaluate(() => (window as any).regression.profileMessages)).toEqual([
    { channelId: 30, content: "hello from the card", mediaIds: undefined },
  ]);
});

test("a failed profile message keeps its draft and the current channel", async ({ page }) => {
  await openProfile(page, "failProfileSend");
  await page.getByRole("textbox", { name: "Message @peer" }).fill("keep my draft");
  await page.getByRole("button", { name: "Send a direct message to peer" }).click();
  await expect(page.getByText("Could not send that message.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toHaveText("keep my draft");
  await expect(page.getByTestId("channel")).toHaveText("10");
  await expect(page.getByTestId("server")).toHaveText("1");
});

test("a bot's card, full profile and menu offer no friend request or direct message", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/**", (route) => {
    requests.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.abort();
  });
  await page.goto("/tests/regression/index.html?bot");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.evaluate(() => {
    (window as any).regression.data.selectServer(1);
    (window as any).regression.data.selectChannel(10);
  });
  await expect(page.getByTestId("messages")).toContainText("1000");
  const row = page.getByRole("button", { name: "Bot profile", exact: true });

  // the same card a person gets, less the add-friend button and message box
  await row.click();
  const card = page.getByRole("dialog", { name: "Release_bot's profile" });
  await expect(card.getByText("Release bot", { exact: true }).first()).toBeVisible();
  await expect(card.getByRole("button", { name: "View full profile" })).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Add friend" })).toHaveCount(0);

  await card.getByRole("button", { name: "View full profile" }).click();
  const full = page.getByRole("dialog", { name: "Release bot's profile" });
  await expect(full.getByRole("button", { name: "Block" })).toBeVisible();
  await expect(full.getByRole("button", { name: /^Message/ })).toHaveCount(0);
  await expect(full.getByRole("button", { name: "Add friend" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(full).toHaveCount(0);

  await row.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "View Profile" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Block" })).toBeVisible();
  for (const name of ["Message", "Call", "Add friend"])
    await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // nor does double-clicking or dragging them start a conversation
  await expect(row).not.toHaveAttribute("draggable", "true");
  await row.dblclick();
  await expect(page.getByTestId("channel")).toHaveText("10");
  expect(requests.filter((request) => /private|friend/i.test(request))).toEqual([]);
});

async function openBotMenu(page: Page, query: string) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?bot&${query}`);
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.evaluate(() => {
    (window as any).regression.data.selectServer(1);
    (window as any).regression.data.selectChannel(10);
  });
  await expect(page.getByTestId("messages")).toContainText("1000");
  await page.getByRole("button", { name: "Bot profile", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "View Profile" })).toBeVisible();
  return menu;
}
const botListRequests = (page: Page) => page.evaluate(() => (window as any).regression.botListRequests);

test.describe("profiles on phones", () => {
  test.use({ isMobile: true, hasTouch: true });

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
  ]) {
    test(`a normal profile fits without scrolling at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openProfile(page, "profile=styled");
      const composer = page.getByRole("textbox", { name: "Message @peer" });
      await expect(composer).not.toBeFocused();
      const card = page.locator('[data-slot="popover-content"]');
      const bounds = await card.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(10);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width - 10);

      await page.getByRole("button", { name: "View full profile" }).click();
      const full = page.getByRole("dialog", { name: "Peer Person's profile" });
      await expect(full.getByRole("tab", { name: "About me" })).toBeVisible();
      await expect(full.getByRole("button", { name: "Message @peer" })).toBeInViewport();
      await expect(full.getByRole("button", { name: "Block", exact: true })).toBeInViewport();
      await expect
        .poll(() => full.locator(".profile-scope").evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeLessThanOrEqual(1);
      const size = await full.evaluate((el) => ({
        width: el.clientWidth,
        scrollWidth: el.scrollWidth,
        height: el.clientHeight,
      }));
      expect(size.scrollWidth).toBe(size.width);
      expect(size.height).toBeLessThan(viewport.height * 0.86);
      await full.getByRole("tab", { name: /Mutual friends/ }).click();
      await expect(full.locator(".profile-mutual-friends")).toContainText("other");
      await full.getByRole("button", { name: "Close", exact: true }).click();
      await expect(full).toHaveCount(0);
    });
  }

  test("long profiles scroll inside the card while actions remain reachable", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await openProfile(page, "profile=long");
    await page.getByRole("button", { name: "View full profile" }).click();
    const full = page.getByRole("dialog", { name: "Peer Person's profile" });
    const scope = full.locator(".profile-scope");
    await expect.poll(() => scope.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    await scope.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(full.locator(".profile-member-since")).toBeInViewport();
    await expect(full.getByRole("button", { name: "Message @peer" })).toBeInViewport();
    await expect(full.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
    // Rotating a phone still keeps the fixed controls within its usable height.
    await page.setViewportSize({ width: 568, height: 320 });
    await expect(full.getByRole("button", { name: "Message @peer" })).toBeInViewport();
    await expect(full.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
  });
});

for (const [who, query] of [
  ["the server's owner", ""],
  ["a member with Create bots who created it", "botServer=2&botCreator=me"],
])
  test(`${who} can open a bot's settings from its menu`, async ({ page }) => {
    const menu = await openBotMenu(page, query);
    // an owner manages every bot, so only a delegated creator's menu asks the server
    if (!query) expect(await botListRequests(page)).toEqual([]);
    await menu.getByRole("menuitem", { name: "Edit bot" }).click();
    const settings = page.getByRole("dialog", { name: "Server Settings" });
    await expect(settings.getByRole("heading", { name: "Edit Release bot", exact: true })).toBeVisible();
    await expect(settings.getByRole("textbox", { name: "Handle", exact: true })).toHaveValue("Release_bot");
    await expect(page.getByTestId("server")).toHaveText(query ? "2" : "1");
    // and from there, back to the server's other bots
    await settings.getByRole("button", { name: "Back to bots" }).click();
    await expect(settings.getByRole("heading", { name: "Release bot", exact: true })).toBeVisible();
  });

for (const [who, query, asks] of [
  ["a plain member", "botServer=2", false],
  ["a member with Create bots who didn't create it", "botServer=2&botCreator=other", true],
] as const)
  test(`${who} isn't offered to edit a bot`, async ({ page }) => {
    const menu = await openBotMenu(page, query);
    if (asks) await expect.poll(() => botListRequests(page)).toEqual([2]);
    await expect(menu.getByRole("menuitem", { name: "Edit bot" })).toHaveCount(0);
    if (!asks) expect(await botListRequests(page)).toEqual([]);
  });
