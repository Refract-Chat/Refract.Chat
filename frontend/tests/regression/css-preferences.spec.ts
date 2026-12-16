import { expect, test, type Page } from "./test";

const avatar = (page: Page, id: string) => page.getByTestId(id).locator(".profile-avatar");
const peerSurfaces = ["server-one-card", "server-one-call", "server-two-card", "private-panel", "private-full"];

async function openFixture(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?cssPreferences&server&profile=styled");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(avatar(page, "private-panel")).toHaveCSS("outline-width", "7px");
}

async function toggleMenu(page: Page, name: string, checked: boolean) {
  await page.getByRole("button", { name, exact: true }).click({ button: "right" });
  const checkbox = page.getByRole("menuitemcheckbox", { name: "Disable custom CSS", exact: true });
  await expect(checkbox).toBeChecked({ checked: !checked });
  await checkbox.click();
  await page.keyboard.press("Escape");
}

async function expectCss(page: Page, id: string, enabled: boolean) {
  if (enabled) {
    await expect(avatar(page, id)).toHaveCSS("outline-width", "7px");
    await expect(avatar(page, id)).toHaveCSS("outline-color", "rgb(1, 2, 3)");
  } else {
    // The browser reports the default medium outline width even with no
    // outline drawn; compare against the custom rule rather than that default.
    await expect(avatar(page, id)).not.toHaveCSS("outline-width", "7px");
    await expect(avatar(page, id)).not.toHaveCSS("outline-color", "rgb(1, 2, 3)");
  }
}

test("server CSS disable applies immediately without leaking from the same user in another surface", async ({
  page,
}) => {
  await openFixture(page);
  await toggleMenu(page, "Server 1 menu", true);
  await expectCss(page, "server-one-card", false);
  await expectCss(page, "server-one-call", false);
  for (const id of ["server-two-card", "private-panel", "private-full"]) await expectCss(page, id, true);
  await expect(page.getByTestId("server-one-card").locator(".profile")).toHaveAttribute("data-themed", "true");
  await toggleMenu(page, "Server 1 menu", false);
  await expectCss(page, "server-one-card", true);
  await expectCss(page, "server-one-call", true);
});

test("members can disable CSS for a server and the setting survives saving and reloading", async ({ page }) => {
  await openFixture(page);
  // Server 2 belongs to the peer; the viewer has no server management permission.
  await toggleMenu(page, "Server 2 menu", true);
  await expectCss(page, "server-two-card", false);
  await expectCss(page, "private-panel", true);
  await expect
    .poll(() => page.evaluate(() => (window as any).cssPreferences.saves.at(-1)?.disabledProfileStylesForServers))
    .toEqual([2]);
  await page.reload();
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expectCss(page, "server-two-card", false);
  await expectCss(page, "server-one-card", true);
  await page.getByRole("button", { name: "Server 2 menu", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: "Disable custom CSS", exact: true })).toBeChecked();
});

test("a friends profile stays styled while a disabled server is selected", async ({ page }) => {
  await openFixture(page);
  await toggleMenu(page, "Server 1 menu", true);
  await page.getByRole("button", { name: "Select server 1", exact: true }).click();
  await expect(page.getByTestId("selected-server")).toHaveText("1");
  await page.getByRole("button", { name: "Open peer profile", exact: true }).click();
  const popover = page.getByRole("dialog", { name: "peer's profile" });
  await expect(popover.locator(".profile-display-name")).toHaveCSS("color", "rgb(1, 2, 3)");
  await expectCss(page, "server-one-call", false);
  await popover.getByRole("button", { name: "View full profile", exact: true }).click();
  await expect(page.getByRole("dialog").locator(".profile-display-name")).toHaveCSS("color", "rgb(1, 2, 3)");
});

test("user CSS disable applies across servers and private profiles while other users stay styled", async ({ page }) => {
  await openFixture(page);
  await toggleMenu(page, "Peer CSS menu", true);
  for (const id of peerSurfaces) await expectCss(page, id, false);
  await expectCss(page, "own-profile", true);
  await expectCss(page, "own-preview", true);
  await expect
    .poll(() => page.evaluate(() => (window as any).cssPreferences.saves.at(-1)?.disabledProfileStylesForUsers))
    .toEqual([2]);
  await toggleMenu(page, "Peer CSS menu", false);
  for (const id of peerSurfaces) await expectCss(page, id, true);
});

test("global CSS disable covers the viewer's own profile while their editing preview remains usable", async ({
  page,
}) => {
  await openFixture(page);
  await page.getByRole("button", { name: "CSS settings", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Show custom profile CSS", exact: true });
  await expect(toggle).toBeChecked();
  await toggle.click();
  for (const id of [...peerSurfaces, "own-profile"]) await expectCss(page, id, false);
  await expectCss(page, "own-preview", true);
  await expect
    .poll(() => page.evaluate(() => (window as any).cssPreferences.saves.at(-1)?.showProfileStyles))
    .toBe(false);
  await toggle.click();
  for (const id of [...peerSurfaces, "own-profile", "own-preview"]) await expectCss(page, id, true);
});

test("restoring a narrower preference cannot override a disabled server or global setting", async ({ page }) => {
  await openFixture(page);
  await toggleMenu(page, "Server 1 menu", true);
  await toggleMenu(page, "Peer CSS menu", true);
  await toggleMenu(page, "Peer CSS menu", false);
  await expectCss(page, "server-one-card", false);
  await expectCss(page, "private-panel", true);
  await page.getByRole("button", { name: "CSS settings", exact: true }).click();
  await page.getByRole("switch", { name: "Show custom profile CSS", exact: true }).click();
  await page.keyboard.press("Escape");
  await toggleMenu(page, "Server 1 menu", false);
  for (const id of peerSurfaces) await expectCss(page, id, false);
  await expectCss(page, "own-profile", false);
  await expectCss(page, "own-preview", true);
});
