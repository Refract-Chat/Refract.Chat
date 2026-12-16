import { expect, test, type Locator, type Page } from "./test";

const STORAGE_KEY = "glass-preferences-saved";
const root = (page: Page) => page.locator("html");
const navigation = (page: Page) => page.getByRole("navigation", { name: "Main navigation", exact: true });
const transparencySwitch = (page: Page) => page.getByRole("switch", { name: "Reduce transparency", exact: true });

async function open(page: Page) {
  await page.goto("/tests/regression/shell.html?voice&review&glassPreferences");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await expect(root(page)).toHaveAttribute("data-interface-layout", "fusion");
}

async function openSettings(page: Page, tab: "Appearance" | "Accessibility") {
  // Settings is in the profile menu, not the dock
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: tab, exact: true }).click();
  await expect(
    tab === "Accessibility" ? transparencySwitch(page) : dialog.getByRole("radiogroup", { name: "Theme", exact: true }),
  ).toBeVisible();
  return dialog;
}

async function savedPreferences(page: Page) {
  return page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "{}"), STORAGE_KEY);
}

async function surface(locator: Locator, pseudo: string | null = null) {
  return locator.evaluate((element, pseudo) => {
    const style = getComputedStyle(element, pseudo);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.fillStyle = style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    return {
      background: style.backgroundColor,
      rgb: [red, green, blue],
      alpha,
      blur: style.backdropFilter,
    };
  }, pseudo);
}

const cssVar = (page: Page, name: string) =>
  root(page).evaluate((element, name) => getComputedStyle(element).getPropertyValue(name).trim(), name);

async function expectOpaque(locator: Locator, pseudo: string | null = null) {
  await expect.poll(async () => (await surface(locator, pseudo)).alpha).toBe(255);
  await expect.poll(async () => (await surface(locator, pseudo)).blur).toBe("none");
}

async function systemPreference(page: Page, reduced: boolean) {
  // Drive the real browser media query and its change event, without replacing
  // ThemeProvider or the CSS that resolves the user's preference.
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: reduced ? "reduce" : "no-preference" }],
  });
  return async (next: boolean) => {
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: next ? "reduce" : "no-preference" }],
    });
  };
}

test("the real settings switch lives only under Accessibility, is saved at once, and restores solid surfaces after reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await systemPreference(page, false);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-transparency", "glass");
  await expect(root(page)).not.toHaveAttribute("data-desktop-glass", "true");
  expect((await surface(page.locator(".shell-header"), "::before")).alpha).toBeLessThan(255);
  expect((await surface(page.locator(".shell-header"), "::before")).blur).toContain("blur(");

  const dialog = await openSettings(page, "Accessibility");
  await expect(transparencySwitch(page)).not.toBeChecked();
  await transparencySwitch(page).focus();
  await page.keyboard.press("Space");
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expect.poll(async () => (await savedPreferences(page)).reduceTransparency).toBe(true);
  await expectOpaque(dialog);
  await expectOpaque(page.locator(".shell-header"), "::before");
  for (const selector of [".shell-dock", ".modern-call-bar"]) {
    await expectOpaque(page.locator(selector));
  }
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(dialog.getByRole("radiogroup", { name: "Theme", exact: true })).toBeVisible();
  await expect(transparencySwitch(page)).toHaveCount(0);
  await expect(dialog.getByRole("slider", { name: "Glass transparency", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await navigation(page).getByRole("button", { name: "Home", exact: true }).click();
  await expectOpaque(page.locator(".shell-server-card").first());

  await page.reload();
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expectOpaque(page.locator(".shell-header"), "::before");
  await openSettings(page, "Accessibility");
  await expect(transparencySwitch(page)).toBeChecked();
  await transparencySwitch(page).click();
  await expect(root(page)).toHaveAttribute("data-transparency", "glass");
  await expect.poll(async () => (await savedPreferences(page)).reduceTransparency).toBe(false);
  await page.reload();
  await expect(root(page)).toHaveAttribute("data-transparency", "glass");
  expect(errors).toEqual([]);
});

test("the glass transparency slider clears the glass, fades your own colours, and yields to Reduce transparency", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await systemPreference(page, false);
  await open(page);
  const header = page.locator(".shell-header");
  const headerAlpha = async () => (await surface(header, "::before")).alpha;
  // Fusion's own frosted glass: 58% of the panel colour
  expect(Math.abs((await headerAlpha()) - 148)).toBeLessThanOrEqual(1);

  const dialog = await openSettings(page, "Accessibility");
  const slider = dialog.getByRole("slider", { name: "Glass transparency", exact: true });
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  await slider.focus();
  await page.keyboard.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "100");
  // clear glass: no colour left, but still the blur
  await expect.poll(headerAlpha).toBe(0);
  expect((await surface(header, "::before")).blur).toContain("blur(");
  await expect.poll(async () => (await surface(dialog)).alpha).toBe(0);
  await expect.poll(async () => (await savedPreferences(page)).glassTransparency).toBe(100);

  // halfway is half of Fusion's colour
  await page.keyboard.press("Home");
  for (let step = 0; step < 5; step++) await page.keyboard.press("PageUp");
  await expect(slider).toHaveAttribute("aria-valuenow", "50");
  await expect.poll(async () => Math.abs((await headerAlpha()) - 74) <= 1).toBe(true);

  // Reduce transparency still makes every panel solid, whatever the slider says
  await transparencySwitch(page).click();
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expect(slider).toHaveAttribute("data-disabled", "");
  await expectOpaque(page.locator(".shell-header"), "::before");
  await expectOpaque(dialog);
  await transparencySwitch(page).click();
  await expect.poll(async () => Math.abs((await headerAlpha()) - 74) <= 1).toBe(true);

  // and a surface colour of your own fades by half too
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog
    .getByRole("textbox", { name: "Your colour CSS", exact: true })
    .fill(":root { --fusion-panel: rgb(200 0 0 / 80%); }");
  await expect.poll(async () => Math.abs((await headerAlpha()) - 102) <= 1).toBe(true);
  await page.getByRole("button", { name: "Back to Fusion's colours", exact: true }).click();
  await expect.poll(async () => Math.abs((await headerAlpha()) - 74) <= 1).toBe(true);

  // the slider was saved long before; wait for the last edit, the colours put back, or the
  // reload can bring back the red panel on a slow runner
  await expect
    .poll(async () => {
      const { glassTransparency, colorCss } = await savedPreferences(page);
      return { glassTransparency, colorCss };
    })
    .toEqual({ glassTransparency: 50, colorCss: "" });
  await page.reload();
  await expect.poll(async () => Math.abs((await headerAlpha()) - 74) <= 1).toBe(true);
  await openSettings(page, "Accessibility");
  await expect(page.getByRole("slider", { name: "Glass transparency", exact: true })).toHaveAttribute(
    "aria-valuenow",
    "50",
  );
  expect(errors).toEqual([]);
});

test("cleared glass shows the desktop through the window's canvas", async ({ page }) => {
  await systemPreference(page, false);
  await page.addInitScript((storageKey) => {
    sessionStorage.setItem(storageKey, JSON.stringify({ glassTransparency: 100 }));
    (window as any).electronAPI = {
      isElectron: true,
      platform: "win32",
      minimizeWindow() {},
      maximizeWindow() {},
      closeWindow() {},
      async setWindowGlass(enabled: boolean) {
        return enabled;
      },
    };
  }, STORAGE_KEY);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-desktop-glass", "true");
  await expect.poll(async () => (await surface(page.locator(".modern-shell"))).alpha).toBe(0);
  // menus have no scrim behind them, so they keep 85% of Fusion's 88% and a heavier blur
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect.poll(async () => Math.abs((await surface(menu)).alpha - 191) <= 1).toBe(true);
  expect((await surface(menu)).blur).toContain("blur(16px)");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // the tint that keeps text readable over the desktop returns with the glass
  await page.evaluate(() => (window as any).shellHarness.refreshSettings?.());
  const dialog = await openSettings(page, "Accessibility");
  await dialog.getByRole("slider", { name: "Glass transparency", exact: true }).focus();
  await page.keyboard.press("Home");
  await expect.poll(async () => Math.abs((await surface(page.locator(".modern-shell"))).alpha - 189) <= 1).toBe(true);
});

test("system transparency changes apply live until explicitly overridden, and can be restored", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const setSystemPreference = await systemPreference(page, true);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expectOpaque(page.locator(".shell-header"), "::before");
  const dialog = await openSettings(page, "Accessibility");
  await expect(transparencySwitch(page)).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Use system setting", exact: true })).toHaveCount(0);
  await setSystemPreference(false);
  await expect(root(page)).toHaveAttribute("data-transparency", "glass");
  await expect(transparencySwitch(page)).not.toBeChecked();
  await transparencySwitch(page).click();
  await expect.poll(async () => (await savedPreferences(page)).reduceTransparency).toBe(true);
  await setSystemPreference(true);
  await setSystemPreference(false);
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await dialog.getByRole("button", { name: "Use system setting", exact: true }).click();
  await expect(root(page)).toHaveAttribute("data-transparency", "glass");
  await expect.poll(async () => Object.hasOwn(await savedPreferences(page), "reduceTransparency")).toBe(false);
  await setSystemPreference(true);
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await page.reload();
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
});

test("Fusion colour CSS and transparency survive settings refreshes and reload without changing the interface", async ({
  page,
}) => {
  await systemPreference(page, false);
  await open(page);
  const primary = () =>
    root(page).evaluate((element) => getComputedStyle(element).getPropertyValue("--primary").trim());
  const baseline = await primary();
  const dialog = await openSettings(page, "Appearance");
  const css = ":root { --primary: #ffbb66; } .shell-header { display: none; }";
  await dialog.getByRole("textbox", { name: "Your colour CSS", exact: true }).fill(css);
  await expect.poll(primary).toBe("#ffbb66");
  await expect(dialog.getByRole("status")).toContainText("display");
  await expect(page.locator(".shell-header")).toBeVisible();
  await expect.poll(async () => (await savedPreferences(page)).colorCss).toBe(css);
  await dialog.getByRole("button", { name: "Accessibility", exact: true }).click();
  await transparencySwitch(page).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => (window as any).shellHarness.refreshSettings());
  await expect(root(page)).toHaveAttribute("data-interface-layout", "fusion");
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expect.poll(primary).toBe("#ffbb66");
  await expectOpaque(page.locator(".shell-header"), "::before");
  await page.reload();
  await expect(root(page)).toHaveAttribute("data-interface-layout", "fusion");
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expect.poll(primary).toBe("#ffbb66");
  await openSettings(page, "Appearance");
  await page.getByRole("button", { name: "Back to Fusion's colours", exact: true }).click();
  await expect.poll(primary).toBe(baseline);
  await expect.poll(async () => (await savedPreferences(page)).colorCss).toBe("");
});

test("a light colour palette turns light mode on, and only colour rules are kept", async ({ page }) => {
  await open(page);
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  const dialog = await openSettings(page, "Appearance");
  const editor = dialog.getByRole("textbox", { name: "Your colour CSS", exact: true });
  await editor.fill(":root { --background: oklch(0.97 0.01 90); --foreground: #1d2433; }");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  // derived tokens follow the base ones
  const card = await root(page).evaluate((element) => getComputedStyle(element).getPropertyValue("--card").trim());
  expect(card).toBe("oklch(0.97 0.01 90)");
  await editor.fill(
    "@keyframes spin { to { transform: rotate(1turn); } } @font-face { font-family: x; } :root { --background: #0b0d12; }",
  );
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await expect(dialog.getByRole("status")).toContainText("@font-face, @keyframes");
  await page.getByRole("button", { name: "Back to Fusion's colours", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveCount(0);
});

test("a colour theme applies in one click, tints the glass, follows the account, and sits under your own CSS", async ({
  page,
}) => {
  await systemPreference(page, false);
  await open(page);
  const baseline = await cssVar(page, "--primary");
  const dialog = await openSettings(page, "Appearance");
  const themes = dialog.getByRole("radiogroup", { name: "Theme", exact: true });
  const theme = (name: string) => themes.getByRole("radio", { name, exact: true });
  await expect(theme("Fusion")).toBeChecked();

  await theme("Coral").click();
  await expect(theme("Coral")).toBeChecked();
  await expect.poll(() => cssVar(page, "--primary")).toBe("#ff8a65");
  await expect.poll(async () => (await savedPreferences(page)).colorTheme).toBe("coral");
  // the glass takes the theme's red rather than Fusion's blue, and so do the solid surfaces
  const header = page.locator(".shell-header");
  const [red, , blue] = (await surface(header, "::before")).rgb;
  expect(red).toBeGreaterThan(blue);
  await dialog.getByRole("button", { name: "Accessibility", exact: true }).click();
  await transparencySwitch(page).click();
  await expectOpaque(header, "::before");
  const [solidRed, , solidBlue] = (await surface(header, "::before")).rgb;
  expect(solidRed).toBeGreaterThan(solidBlue);
  await transparencySwitch(page).click();
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();

  // arrow keys pick as clicks do. Radix moves focus after the keydown and picks only while the
  // key is still held, so it is held as a person's would be rather than pressed in an instant
  await theme("Coral").focus();
  await page.keyboard.down("ArrowRight");
  await expect(theme("Camel")).toBeChecked();
  await page.keyboard.up("ArrowRight");
  await expect.poll(() => cssVar(page, "--primary")).toBe("#e8a64c");
  await theme("Daylight").click();
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await theme("Coral").click();
  await expect(root(page)).toHaveAttribute("data-theme", "dark");

  // your own colour CSS starts from the theme's colours and applies over it
  await dialog.getByRole("button", { name: "Start from Coral's colours", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "Your colour CSS", exact: true });
  await expect(editor).toHaveValue(/--background: #2d1211;/);
  await editor.fill(":root { --primary: #ffbb66; }");
  await expect.poll(() => cssVar(page, "--primary")).toBe("#ffbb66");
  await expect(dialog.getByText("Your colours below still apply over the theme.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Back to Coral's colours", exact: true }).click();
  await expect.poll(() => cssVar(page, "--primary")).toBe("#ff8a65");

  // these picks are saved after a pause, so wait for the last one before reloading
  await expect
    .poll(async () => {
      const { colorTheme, colorCss } = await savedPreferences(page);
      return { colorTheme, colorCss };
    })
    .toEqual({ colorTheme: "coral", colorCss: "" });
  await page.reload();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await expect.poll(() => cssVar(page, "--primary")).toBe("#ff8a65");
  const reopened = await openSettings(page, "Appearance");
  await reopened.getByRole("radio", { name: "Fusion", exact: true }).click();
  await expect.poll(() => cssVar(page, "--primary")).toBe(baseline);
  await expect.poll(async () => "colorTheme" in (await savedPreferences(page))).toBe(false);
});

test("native desktop glass turns off with Reduce transparency and survives an instance refresh", async ({ page }) => {
  await systemPreference(page, false);
  await page.addInitScript(() => {
    (window as any).glassNativeCalls = [];
    (window as any).electronAPI = {
      isElectron: true,
      platform: "win32",
      minimizeWindow() {},
      maximizeWindow() {},
      closeWindow() {},
      async setWindowGlass(enabled: boolean) {
        (window as any).glassNativeCalls.push(enabled);
        return enabled;
      },
    };
  });
  await open(page);
  await expect(root(page)).toHaveAttribute("data-desktop-glass", "true");
  await expect.poll(() => page.evaluate(() => (window as any).glassNativeCalls.at(-1))).toBe(true);
  const dialog = await openSettings(page, "Accessibility");
  await transparencySwitch(page).click();
  await expect(root(page)).toHaveAttribute("data-transparency", "reduced");
  await expect(root(page)).not.toHaveAttribute("data-desktop-glass", "true");
  await expect.poll(() => page.evaluate(() => (window as any).glassNativeCalls.at(-1))).toBe(false);
  await expectOpaque(page.locator(".shell-header"), "::before");
  await transparencySwitch(page).click();
  await expect(root(page)).toHaveAttribute("data-desktop-glass", "true");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => (window as any).shellHarness.refreshSettings());
  await expect(root(page)).toHaveAttribute("data-interface-layout", "fusion");
  await expect(root(page)).toHaveAttribute("data-desktop-glass", "true");
  await expect.poll(() => page.evaluate(() => (window as any).glassNativeCalls.at(-1))).toBe(true);
});

test("native desktop glass follows OS accessibility changes even with a saved glass preference", async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  const setSystemAccessibility = (reducedTransparency: boolean, forcedColors: boolean) =>
    session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-reduced-transparency", value: reducedTransparency ? "reduce" : "no-preference" },
        { name: "forced-colors", value: forcedColors ? "active" : "none" },
      ],
    });
  await setSystemAccessibility(false, false);
  await page.addInitScript((storageKey) => {
    sessionStorage.setItem(storageKey, JSON.stringify({ reduceTransparency: false }));
    (window as any).glassNativeCalls = [];
    (window as any).electronAPI = {
      isElectron: true,
      platform: "win32",
      minimizeWindow() {},
      maximizeWindow() {},
      closeWindow() {},
      async setWindowGlass(enabled: boolean) {
        (window as any).glassNativeCalls.push(enabled);
        return enabled;
      },
    };
  }, STORAGE_KEY);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-desktop-glass", "true");
  for (const [reducedTransparency, forcedColors, nativeGlass] of [
    [true, false, false],
    [false, false, true],
    [false, true, false],
    [false, false, true],
  ]) {
    await setSystemAccessibility(reducedTransparency, forcedColors);
    await expect.poll(() => page.evaluate(() => (window as any).glassNativeCalls.at(-1))).toBe(nativeGlass);
    if (nativeGlass) await expect(root(page)).toHaveAttribute("data-desktop-glass", "true");
    else await expect(root(page)).not.toHaveAttribute("data-desktop-glass", "true");
    // Disabling the native compositor must not overwrite the user's saved choice.
    await expect(root(page)).toHaveAttribute("data-transparency", "glass");
    expect((await savedPreferences(page)).reduceTransparency).toBe(false);
  }
});

for (const failure of ["unsupported", "rejected"] as const) {
  test(`native desktop ${failure} falls back to a visible web canvas`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await systemPreference(page, false);
    await page.addInitScript((failure) => {
      (window as any).electronAPI = {
        isElectron: true,
        platform: "win32",
        minimizeWindow() {},
        maximizeWindow() {},
        closeWindow() {},
        async setWindowGlass() {
          if (failure === "rejected") throw new Error("Native backdrop unavailable");
          return false;
        },
      };
    }, failure);
    await open(page);
    await expect(root(page)).toHaveAttribute("data-transparency", "glass");
    await expect(root(page)).not.toHaveAttribute("data-desktop-glass", "true");
    await expect(page.locator('.modern-shell[data-layout="fusion"]')).toBeVisible();
    // The fallback canvas must not leave a transparent application window.
    const canvas = await surface(page.locator(".modern-shell"));
    expect(canvas.alpha).toBe(255);
    expect(errors).toEqual([]);
  });
}
