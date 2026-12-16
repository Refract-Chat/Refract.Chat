import { expect, test, type Page } from "./test";

const favourites = (page: Page) => page.getByRole("region", { name: "Favourite servers", exact: true });

async function openServers(page: Page, extra = "") {
  await page.goto(`/tests/regression/shell.html?serverFavourites${extra}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await expect(favourites(page)).toBeVisible();
}

async function expectFirstSection(page: Page) {
  const favouriteHeading = favourites(page).getByRole("heading", { name: "Favourites", exact: true });
  await expect(favouriteHeading).toBeVisible();
  await expect(page.locator(".shell-servers-page").getByRole("heading", { level: 2 }).first()).toHaveText("Favourites");
}

const filter = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Server filters", exact: true })
    .getByRole("button", { name: new RegExp(`^${name}`) });

async function savedFavourites(page: Page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem("server-favourites-saved") ?? "{}").pinnedServerIds);
}

test("pinned servers highlight other voice users and clear when only the current user remains", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [1, 2] }));
  });
  await openServers(page);
  const pin = page.locator('[data-top-bar-server="1"]');
  await expect(pin).not.toHaveAttribute("data-voice-occupied");
  const idleBackground = await pin.evaluate((node) => getComputedStyle(node).backgroundColor);
  await page.evaluate(() => (window as any).shellHarness.replaceVoiceUsers(11, [1, 2]));
  await expect(pin).toHaveAttribute("data-voice-occupied", "true");
  expect(await pin.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe(idleBackground);
  await expect(page.locator('[data-top-bar-server="2"]')).not.toHaveAttribute("data-voice-occupied");
  await page.evaluate(() => (window as any).shellHarness.removeVoiceUser(11, 2));
  await expect(pin).not.toHaveAttribute("data-voice-occupied");
  await page.evaluate(() => (window as any).shellHarness.replaceVoiceUsers(11, [2]));
  await expect(pin).toHaveAttribute("data-voice-occupied", "true");
  await page.evaluate(() => (window as any).shellHarness.finishVoiceRoom(11));
  await expect(pin).not.toHaveAttribute("data-voice-occupied");
});

{
  test("favourite servers stay first without duplicate cards and can be removed", async ({ page }) => {
    // both servers have something unread
    await openServers(page, "&alertBadges");
    await expectFirstSection(page);
    await expect(favourites(page).locator(".shell-server-card")).toHaveCount(0);
    await expect(favourites(page).getByText("Hit the star on a server to add it to your favourites.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Pinned|Pin server|Unpin server/ })).toHaveCount(0);

    const add = page.getByRole("button", { name: "Add Game On to favourites", exact: true });
    await expect(add).toHaveAttribute("aria-pressed", "false");
    await add.click();
    const remove = favourites(page).getByRole("button", { name: "Remove Game On from favourites", exact: true });
    await expect(remove).toHaveAttribute("aria-pressed", "true");
    await expectFirstSection(page);
    await expect(page.locator(".shell-server-card")).toHaveCount(2);
    await expect(page.locator(".shell-server-card").filter({ hasText: "Game On" })).toHaveCount(1);

    // a filter keeps the favourites that pass it first, and leaves the section out when none do
    await filter(page, "Unread").click();
    await expect(remove).toBeVisible();
    await expectFirstSection(page);
    await expect(page.locator(".shell-server-entry strong")).toHaveText(["Game On", "Sound & Signal"]);
    await filter(page, "Active").click();
    await expect(favourites(page)).toHaveCount(0);
    await expect(page.locator(".shell-server-card")).toHaveCount(0);

    await filter(page, "All").click();
    await remove.click();
    await expect(favourites(page).locator(".shell-server-card")).toHaveCount(0);
    await expect(add).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".shell-server-card")).toHaveCount(2);
    await expect.poll(() => savedFavourites(page)).toEqual([]);
  });
}

test("favourites persist through the preference API and reload", async ({ page }) => {
  await openServers(page);
  await page.getByRole("button", { name: "Add Sound & Signal to favourites", exact: true }).click();
  await expect.poll(() => savedFavourites(page)).toEqual([1]);
  await page.reload();
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await expect(
    favourites(page).getByRole("button", { name: "Remove Sound & Signal from favourites", exact: true }),
  ).toBeVisible();
  await expectFirstSection(page);
  await expect(page.locator(".shell-server-card")).toHaveCount(2);
});

test("legacy saved pins become favourites and search keeps the favourites area first", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [2] }));
  });
  await openServers(page);
  await expect(
    favourites(page).getByRole("button", { name: "Remove Game On from favourites", exact: true }),
  ).toBeVisible();
  await expectFirstSection(page);
  const search = page.getByRole("textbox", { name: "Find a server", exact: true });
  await search.fill("Sound");
  await expectFirstSection(page);
  await expect(favourites(page).locator(".shell-server-card")).toHaveCount(0);
  await expect(favourites(page).getByText("No favourites match that search.", { exact: true })).toBeVisible();
  await expect(page.locator(".shell-server-card")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Add Sound & Signal to favourites", exact: true })).toBeVisible();
  await search.fill("Game");
  await expectFirstSection(page);
  await expect(favourites(page).locator(".shell-server-card")).toHaveCount(1);
  await expect(page.locator(".shell-server-card")).toHaveCount(1);
});

test("favourite servers sit beside the account actions, in an order that can be changed", async ({ page }) => {
  await openServers(page);
  const topBar = page.getByRole("group", { name: "Servers on the top bar", exact: true });
  const saved = () => savedFavourites(page);
  const favourite = async (name: string) => {
    await page.getByRole("button", { name: `Add ${name} to favourites`, exact: true }).click();
  };
  await expect(topBar).toHaveCount(0);
  await favourite("Sound & Signal");
  await favourite("Game On");
  const pins = topBar.locator("[data-top-bar-server]");
  await expect(pins).toHaveCount(2);
  const names = () => pins.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  await expect.poll(names).toEqual(["Sound & Signal", "Game On"]);
  await expect.poll(saved).toEqual([1, 2]);
  // the same list as the Home page's favourites, which now holds every server
  await expect(favourites(page).locator(".shell-server-card")).toHaveCount(2);
  await expect(page.getByRole("region", { name: "Other servers", exact: true })).toHaveCount(0);

  // the keyboard, keeping focus on the moved pin
  await topBar.getByRole("button", { name: "Game On", exact: true }).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(names).toEqual(["Game On", "Sound & Signal"]);
  await expect(topBar.getByRole("button", { name: "Game On", exact: true })).toBeFocused();
  await expect.poll(saved).toEqual([2, 1]);

  // dragging one onto the far side of another
  const target = await topBar.getByRole("button", { name: "Sound & Signal", exact: true }).boundingBox();
  await topBar
    .getByRole("button", { name: "Game On", exact: true })
    .dragTo(topBar.getByRole("button", { name: "Sound & Signal", exact: true }), {
      targetPosition: { x: target!.width - 3, y: target!.height / 2 },
    });
  await expect.poll(names).toEqual(["Sound & Signal", "Game On"]);
  await expect.poll(saved).toEqual([1, 2]);

  // and from the server's menu, which also removes it from the favourites
  await topBar.getByRole("button", { name: "Game On", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Move right in favourites", exact: true })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Move left in favourites", exact: true }).click();
  await expect.poll(names).toEqual(["Game On", "Sound & Signal"]);
  await topBar.getByRole("button", { name: "Game On", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove from favourites", exact: true }).click();
  await expect.poll(names).toEqual(["Sound & Signal"]);
  await expect.poll(saved).toEqual([1]);
  // and it is back among the other servers
  await expect(page.getByRole("region", { name: "Other servers", exact: true })).toBeVisible();

  // a pin opens its server
  await topBar.getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Channels", exact: true })).toBeVisible();
  await expect(topBar.getByRole("button", { name: "Sound & Signal", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("favourites on the top bar share the header with a dock snapped beside the command bar, and fold into a menu on phones", async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("server-favourites-saved", JSON.stringify({ pinnedServerIds: [1, 2] }));
  });
  await openServers(page);
  const topBar = page.getByRole("group", { name: "Servers on the top bar", exact: true });
  const dock = page.getByRole("navigation", { name: "Main navigation", exact: true });
  await dock.getByRole("button", { name: "Move navigation dock", exact: true }).press("Shift+End");
  await expect(dock).toHaveAttribute("data-docked", "top");
  await expect(dock).toHaveAttribute("data-dock-side", "right");
  for (const width of [1280, 820]) {
    await page.setViewportSize({ width, height: 800 });
    // The header's command width is set from resize observers, so a measurement taken
    // before the next rendering step still sees the previous width's layout.
    await expect(async () => {
      const search = (await page.locator(".shell-search").boundingBox())!;
      const docked = (await dock.boundingBox())!;
      const pins = (await topBar.boundingBox())!;
      // command bar, then the dock, then the pins, with nothing overlapping
      expect(docked.x).toBeGreaterThanOrEqual(search.x + search.width - 1);
      expect(pins.x).toBeGreaterThanOrEqual(docked.x + docked.width - 1);
      expect(pins.y).toBeLessThan(docked.y + docked.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }).toPass();
  }

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(topBar.locator("[data-top-bar-server]")).toHaveCount(0);
  await topBar.getByRole("button", { name: "Top bar servers", exact: true }).click();
  await page.getByRole("menuitem", { name: /Game On/ }).click();
  await expect(page.getByRole("complementary", { name: "Channels", exact: true })).toContainText("projects");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("the server header's menu adds to favourites, which puts the server on the top bar", async ({ page }) => {
  await openServers(page);
  await page.locator(".shell-server-card").filter({ hasText: "Game On" }).locator(".shell-server-entry").click();
  const actions = page.getByRole("button", { name: "Game On server actions", exact: true });
  const topBar = page.getByRole("group", { name: "Servers on the top bar", exact: true });

  await actions.click();
  await expect(page.getByRole("menuitem", { name: "Pin to top bar", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Add to favourites", exact: true }).click();
  await expect.poll(() => savedFavourites(page)).toEqual([2]);
  await expect(topBar.getByRole("button", { name: "Game On", exact: true })).toBeVisible();

  await actions.click();
  await page.getByRole("menuitem", { name: "Remove from favourites", exact: true }).click();
  await expect.poll(() => savedFavourites(page)).toEqual([]);
  await expect(topBar).toHaveCount(0);
});
