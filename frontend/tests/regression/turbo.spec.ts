import { expect, type Locator, type Page } from "./test";
import { clockTest as test, observeTimeouts } from "./clock";

const CARD_LABEL = "Last 5 digits of your credit card";
const REASON_LABEL = "Why should you be allowed Turbo Pro Max?";
const BADGE_TOOLTIP = "Oooo Shiny";
const STORED_ACCOUNT = "turbo-regression-account";

test.use({ viewport: { width: 1280, height: 1200 } });

async function visit(page: Page, extra = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/turbo.html?cssPreferences${extra}`);
  await expect(page.getByTestId("ready")).toHaveText("true");
}

async function openTurbo(page: Page) {
  await page
    .getByRole("region", { name: "Appearance", exact: true })
    .getByRole("button", { name: "Upgrade to Turbo", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleName("Turbo PRO MAX");
  await expect(dialog).toHaveCSS("background-color", "rgb(21, 18, 13)");
  // Complete Radix's deferred autofocus before a hold, which must cancel on blur.
  await page.clock.runFor(250);
  return dialog;
}

const holdButton = (page: Page) => page.getByRole("button", { name: "Hold to drain funds", exact: true });
const processing = (page: Page) => page.getByRole("heading", { name: "Processing your application…", exact: true });

async function fillApplication(
  page: Page,
  code: string,
  reason = "I have achieved the required level of financial ugliness.",
) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(CARD_LABEL, { exact: true }).fill(code);
  await dialog.getByLabel(REASON_LABEL, { exact: true }).fill(reason);
}

async function startHolding(page: Page, button: Locator = holdButton(page)) {
  await expect(button).toBeEnabled();
  await button.hover();
  await page.mouse.down();
}

async function completeHold(page: Page) {
  await startHolding(page);
  // The threshold is 2s; the following frame may be up to 16ms later.
  await page.clock.runFor(2017);
  await page.mouse.up();
  await expect(processing(page)).toBeVisible();
}

async function finishProcessing(page: Page, milliseconds = 2017) {
  await page.clock.runFor(milliseconds);
  await expect(page.getByRole("dialog")).not.toHaveAttribute("data-stage", "processing");
  await page.clock.runFor(32);
}

async function apply(page: Page, code: string, reason?: string) {
  await fillApplication(page, code, reason);
  await page.evaluate(() => {
    Math.random = () => 0;
  });
  await completeHold(page);
  await finishProcessing(page);
}

async function advanceTo(page: Page, timestamp: number) {
  const now = await page.evaluate(() => Date.now());
  if (timestamp > now) await page.clock.runFor(timestamp - now);
}

const calls = (page: Page) => page.evaluate(() => (window as any).turboTest.calls);
const dialogCommits = (page: Page) => page.evaluate(() => (window as any).turboTest.getDialogCommits());

async function expectUpgrade(page: Page, visible: boolean) {
  const appearance = page.getByRole("region", { name: "Appearance", exact: true });
  await expect(appearance.getByRole("button", { name: "Upgrade to Turbo", exact: true })).toHaveCount(visible ? 1 : 0);
  await expect(appearance.getByText("want even more features?", { exact: true })).toHaveCount(visible ? 1 : 0);
}

test("Appearance opens a gold comparison page and bounds the pretend numeric input", async ({ page }) => {
  await visit(page, "&hiddenThemes");
  await expectUpgrade(page, true);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.clock.runFor(250);
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Upgrade to Turbo", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.clock.runFor(250);
  await expect(page.getByRole("menu")).toHaveCount(0);
  // Finding the old hidden themes cannot grant the Turbo theme.
  await expect(page.getByRole("radio", { name: "Rainbow", exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toHaveCount(0);
  const dialog = await openTurbo(page);
  await expect(dialog).toContainText("Turbo Pro Max");
  await expect(dialog).toContainText("$67,420");
  await expect(dialog).toContainText("$1,000,000,000,000 billed annually.");
  await expect(dialog.getByRole("table")).toBeVisible();
  await expect(dialog.getByRole("table")).toContainText(/poverty/i);
  const pretendDigits = dialog.getByLabel(CARD_LABEL, { exact: true });
  await expect(pretendDigits).toHaveAttribute("inputmode", "numeric");
  await expect(pretendDigits).toHaveAttribute("maxlength", "5");
  await expect(dialog.getByLabel(REASON_LABEL, { exact: true })).toHaveAttribute("required", "");
  await pretendDigits.fill("123456789");
  await expect(pretendDigits).toHaveValue("12345");
  await page.screenshot({ path: test.info().outputPath("turbo-gold-desktop.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => calls(page)).toEqual([]);
  await openTurbo(page);
  await expect(page.getByLabel(CARD_LABEL, { exact: true })).toHaveValue("");
  await expect(page.getByLabel(REASON_LABEL, { exact: true })).toHaveValue("");
});

test("typing application details does not rerender the animated dialog", async ({ page }) => {
  await visit(page, "&typingPerf");
  const dialog = page.getByRole("dialog", { name: "Turbo PRO MAX", exact: true });
  await expect(dialog).toBeVisible();
  // The actual dialog is profiled directly; unrelated menu/avatar/profile
  // lifecycles remain covered by the ordinary Appearance-flow cases.
  await page.clock.runFor(250);
  // The paused JS clock does not advance CSS animations. Let Radix finish its
  // entry animations and their presence updates before measuring input commits;
  // the offer's infinite decorative animations keep running during typing.
  await page.locator('[data-slot="dialog-overlay"], [data-slot="dialog-content"]').evaluateAll(async (elements) => {
    await Promise.all(elements.flatMap((element) => element.getAnimations().map((animation) => animation.finished)));
  });
  // Flush presence updates queued by the animation-end events before sampling.
  await page.clock.runFor(32);
  await expect(dialog.getByRole("heading", { name: "Turbo PRO MAX", exact: true })).toBeFocused();
  const reason = dialog.getByLabel(REASON_LABEL, { exact: true });
  const pretendDigits = dialog.getByLabel(CARD_LABEL, { exact: true });
  const explanation =
    "I deserve this completely unnecessary upgrade because my imaginary wealth exceeds my extremely questionable financial judgment.";

  // The Profiler counts every commit under the dialog, so an unrelated async
  // update (a provider settling on a loaded runner) can land mid-typing. A
  // rerender per key adds a commit for each one (5 for the digits), so one
  // stray commit is tolerated and a per-key regression still fails.
  const strayCommits = 1;

  await reason.focus();
  const beforeReason = await dialogCommits(page);
  expect(beforeReason).toBeGreaterThan(0);
  // Use real key events, not fill(), to catch a page-wide update on each key.
  await reason.pressSequentially(explanation);
  await expect(reason).toHaveValue(explanation);
  expect((await dialogCommits(page)) - beforeReason).toBeLessThanOrEqual(strayCommits);

  await pretendDigits.focus();
  const beforeDigits = await dialogCommits(page);
  await pretendDigits.pressSequentially("42069");
  await expect(pretendDigits).toHaveValue("42069");
  expect((await dialogCommits(page)) - beforeDigits).toBeLessThanOrEqual(strayCommits);
  expect(await calls(page)).toEqual([]);
});

test("an incorrect code gets Beam's cuteness rejection and accepting closes the modal without a request", async ({
  page,
}) => {
  await visit(page);
  const dialog = await openTurbo(page);
  await fillApplication(page, "12345", "My application should never leave this browser.");
  await page.evaluate(() => {
    Math.random = () => 0;
  });
  const schedules = await observeTimeouts(page, 2000);
  await completeHold(page);
  await expect(dialog.locator("[data-turbo-coin-burst]")).toBeVisible();
  await expect(dialog.locator(".turbo-burst-coin")).toHaveCount(28);
  await expect(dialog.getByLabel(CARD_LABEL, { exact: true })).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
  await page.clock.runFor(600);
  // Freeze the burst halfway through its flight; disabling animations would
  // fast-forward the coins to their final transparent frame.
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      const target = (animation.effect as KeyframeEffect | null)?.target;
      if (target instanceof Element && target.matches(".turbo-burst-coin")) {
        animation.pause();
        animation.currentTime = 600;
      }
    }
  });
  await page.screenshot({ path: test.info().outputPath("turbo-processing-coins.png"), animations: "allow" });
  const started = await schedules.evaluate((times) => times.at(-1)!);
  expect(started).toBeGreaterThan(0);
  await advanceTo(page, started + 1999);
  await expect(processing(page)).toBeVisible();
  await expect(dialog).not.toContainText(/too cute/i);
  await page.clock.runFor(1);
  await expect(dialog).toHaveAttribute("data-stage", "rejected");
  await page.clock.runFor(32);
  await expect(dialog).toContainText(/too cute/i);
  await expect(dialog.getByRole("heading", { name: /Sorry, we couldn't process your request/ })).toBeFocused();
  await expect(dialog.getByRole("img", { name: /Beam/i })).toBeVisible();
  await expect(dialog).toContainText("APPLICATION REJECTED");
  await expect(dialog.locator(".turbo-sparkles")).toHaveCount(0);
  await expect(dialog).not.toHaveCSS("background-color", "rgb(21, 18, 13)");
  await expect(dialog).toContainText(/uglier/i);
  await expect.poll(() => calls(page)).toEqual([]);
  await expect(dialog.getByLabel(CARD_LABEL, { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("turbo-beam-rejected.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "I accept that I'm devastatingly cute", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  const stored = await page.evaluate((key) => sessionStorage.getItem(key), STORED_ACCOUNT);
  expect(stored ?? "").not.toContain("12345");
  expect(stored ?? "").not.toContain("My application should never leave this browser.");
});

test("a mandatory explanation rejects empty or whitespace-only applications even with the secret code", async ({
  page,
}) => {
  await visit(page);
  const dialog = await openTurbo(page);
  await fillApplication(page, "42069", "");
  await holdButton(page).click();
  await page.clock.runFor(7000);
  await expect(dialog.getByLabel(REASON_LABEL, { exact: true })).toBeVisible();
  await expect.poll(() => calls(page)).toEqual([]);
  await fillApplication(page, "42069", "   ");
  await holdButton(page).click();
  await page.clock.runFor(7000);
  await expect(dialog.getByLabel(REASON_LABEL, { exact: true })).toBeVisible();
  await expect.poll(() => calls(page)).toEqual([]);
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
});

test("the secret unlocks public avatar badges and PURE GOLD, and the account retains both after reload", async ({
  page,
}) => {
  await visit(page);
  const dialog = await openTurbo(page);
  await apply(page, "42069");
  // No card digits or explanation are handed to the SDK method.
  await expect.poll(() => calls(page)).toEqual([[]]);
  await expect(dialog).toContainText(/PURE GOLD/);
  await expect(dialog.getByRole("heading", { name: "Welcome to Turbo Pro Max.", exact: true })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("turbo-success.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Flaunt my questionable decisions", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expectUpgrade(page, false);
  for (const avatar of ["own-message-avatar", "own-member-avatar", "own-friend-avatar"]) {
    await expect(page.getByTestId(avatar).locator("[data-turbo-badge]")).toBeVisible();
  }
  await expect(page.getByTestId("own-profile").locator(".profile-badges [data-turbo-badge]")).toBeVisible();
  const badge = page.getByTestId("own-message-avatar").getByRole("img", { name: "Turbo Pro Max" });
  await badge.hover();
  await page.clock.runFor(151);
  await expect(page.getByRole("tooltip")).toContainText(BADGE_TOOLTIP);
  await page.mouse.move(0, 0);
  await badge.focus();
  await page.clock.runFor(151);
  await expect(page.getByRole("tooltip")).toContainText(BADGE_TOOLTIP);
  await badge.blur();
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toBeChecked();
  await expect.poll(() => page.evaluate(() => (window as any).turboTest.preferences.colorTheme)).toBe("pure-gold");
  const goldBackground = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
  );
  await page.reload();
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expectUpgrade(page, false);
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toBeChecked();
  await expect(page.getByTestId("own-message-avatar").locator("[data-turbo-badge]")).toBeVisible();
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--background").trim()),
  ).toBe(goldBackground);
  // The unlocked theme stays available after choosing another appearance.
  await page.getByRole("radio", { name: "Fusion", exact: true }).click();
  await page.clock.runFor(801);
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)!).preferences.colorTheme, STORED_ACCOUNT))
    .toBeUndefined();
  await page.reload();
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.getByRole("radio", { name: "Fusion", exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toBeVisible();
});

test("a cached friend's badge appears from the live profile update even while callers hold an old user snapshot", async ({
  page,
}) => {
  await visit(page);
  await page.evaluate(() => (window as any).turboTest.cachePeer());
  await expect(page.getByTestId("peer-turbo")).toHaveText("false");
  await expect(page.getByTestId("peer-avatar").locator("[data-turbo-badge]")).toHaveCount(0);
  await page.evaluate(() => (window as any).turboTest.upgradePeer());
  await expect(page.getByTestId("peer-turbo")).toHaveText("true");
  await expect(page.getByTestId("peer-avatar").locator("[data-turbo-badge]")).toBeVisible();
  await page.evaluate(() => (window as any).turboTest.disablePeer());
  await expect(page.getByTestId("peer-turbo")).toHaveText("false");
  await expect(page.getByTestId("peer-avatar").locator("[data-turbo-badge]")).toHaveCount(0);
});

test("an upgrade from another session synchronizes the badge and gold appearance without reopening the application", async ({
  page,
}) => {
  await visit(page);
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).turboTest.upgradeOtherSession());
  await expect(page.getByTestId("own-member-avatar").locator("[data-turbo-badge]")).toBeVisible();
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toBeChecked();
  await expectUpgrade(page, false);
  await expect.poll(() => calls(page)).toEqual([]);
});

test("Appearance disables Turbo across profiles and avatars, restores the upgrade option, and persists after reload", async ({
  page,
}) => {
  await visit(page);
  await expect(page.getByRole("button", { name: "Disable Turbo", exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).turboTest.upgradeOtherSession());
  const appearance = page.getByRole("region", { name: "Appearance", exact: true });
  await expect(appearance.getByRole("heading", { name: "Turbo status", exact: true })).toBeVisible();
  await expect(page.getByTestId("own-profile").locator(".profile-badges [data-turbo-badge]")).toBeVisible();
  await expectUpgrade(page, false);
  const preferences = await page.evaluate(() => (window as any).turboTest.preferences);

  // The REST response must update the interface even if socket delivery is delayed.
  await page.evaluate(() => (window as any).turboTest.broadcastDisable(false));
  await appearance.getByRole("button", { name: "Disable Turbo", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).turboTest.disableCalls)).toEqual([[]]);
  await expect.poll(() => page.evaluate(() => (window as any).turboTest.account.turbo)).toBe(false);
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Disable Turbo", exact: true })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toBeChecked();
  await expectUpgrade(page, true);
  expect(await page.evaluate(() => (window as any).turboTest.preferences)).toEqual(preferences);

  await page.reload();
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toBeChecked();
  await expectUpgrade(page, true);
  expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)!).turbo, STORED_ACCOUNT)).toBe(false);
  await page.getByRole("radio", { name: "Fusion", exact: true }).click();
  await expect(page.getByRole("radio", { name: "PURE GOLD", exact: true })).toHaveCount(0);
});

test("a failed disable keeps Turbo active and the pending request disables the button until a retry succeeds", async ({
  page,
}) => {
  await visit(page);
  await page.evaluate(() => {
    (window as any).turboTest.upgradeOtherSession();
    (window as any).turboTest.failDisable(true);
    (window as any).turboTest.delayDisable(true);
  });
  const disable = page.getByRole("button", { name: "Disable Turbo", exact: true });
  await disable.click();
  // by what it says while pending: the region's other button is the info icon beside its heading
  await expect(
    page.getByRole("region", { name: "Turbo status", exact: true }).getByRole("button", { name: /^Disabl/ }),
  ).toBeDisabled();
  await expect.poll(() => page.evaluate(() => (window as any).turboTest.disableCalls.length)).toBe(1);
  await expect(page.getByTestId("own-message-avatar").locator("[data-turbo-badge]")).toBeVisible();
  await expectUpgrade(page, false);
  await page.evaluate(() => (window as any).turboTest.finishDisable());
  await expect(disable).toBeEnabled();
  await expect(page.getByText(/couldn't disable Turbo/i)).toBeVisible();
  await expect(page.getByTestId("own-message-avatar").locator("[data-turbo-badge]")).toBeVisible();
  await expectUpgrade(page, false);

  await page.evaluate(() => {
    (window as any).turboTest.failDisable(false);
    (window as any).turboTest.delayDisable(false);
  });
  await disable.click();
  await expect.poll(() => page.evaluate(() => (window as any).turboTest.disableCalls.length)).toBe(2);
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await expectUpgrade(page, true);
});

test("disabling Turbo in another session restores the Appearance upgrade button", async ({ page }) => {
  await visit(page);
  await page.evaluate(() => (window as any).turboTest.upgradeOtherSession());
  await expect(page.getByRole("button", { name: "Disable Turbo", exact: true })).toBeVisible();
  await expectUpgrade(page, false);
  await page.evaluate(() => (window as any).turboTest.disableOtherSession());
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Disable Turbo", exact: true })).toHaveCount(0);
  await expectUpgrade(page, true);
  expect(await page.evaluate(() => (window as any).turboTest.disableCalls)).toEqual([]);
});

test("a failed unlock leaves the application retryable and does not grant the theme or badge", async ({ page }) => {
  await visit(page);
  await page.evaluate(() => (window as any).turboTest.failUnlock(true));
  const dialog = await openTurbo(page);
  await apply(page, "42069");
  await expect.poll(() => calls(page)).toEqual([[]]);
  await expect(dialog.getByLabel(CARD_LABEL, { exact: true })).toBeVisible();
  await expect(holdButton(page)).toBeEnabled();
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await page.evaluate(() => (window as any).turboTest.failUnlock(false));
  await apply(page, "42069");
  await expect.poll(() => calls(page)).toEqual([[], []]);
  await expect(dialog).toContainText(/PURE GOLD/);
});

test("the application remains usable at phone width without overflowing the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page);
  const dialog = await openTurbo(page);
  await expect(dialog).toBeVisible();
  const rect = await dialog.boundingBox();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath("turbo-gold-mobile-top.png"), animations: "disabled" });
  await dialog.getByLabel(CARD_LABEL, { exact: true }).fill("42069");
  await dialog.getByLabel(REASON_LABEL, { exact: true }).fill("A small screen deserves huge imaginary wealth.");
  await expect(holdButton(page)).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath("turbo-gold-mobile.png"), animations: "disabled" });
});

for (const key of ["Space", "Enter"]) {
  test(`a continuous ${key} hold drains funds and submits once after two seconds`, async ({ page }) => {
    await visit(page);
    const dialog = await openTurbo(page);
    await fillApplication(page, "12345");
    await page.evaluate(() => {
      Math.random = () => 0;
    });
    await holdButton(page).focus();
    await page.keyboard.down(key);
    await page.clock.runFor(1999);
    await expect(dialog).toHaveAttribute("data-stage", "offer");
    await page.clock.runFor(17);
    await expect(processing(page)).toBeVisible();
    await page.keyboard.up(key);
    expect(await calls(page)).toEqual([]);
    await finishProcessing(page);
    await expect(dialog).toHaveAttribute("data-stage", "rejected");
    expect(await calls(page)).toEqual([]);
  });
}

test("the randomized processing delay can reach five seconds and grants nothing before it finishes", async ({
  page,
}) => {
  await visit(page);
  const dialog = await openTurbo(page);
  await fillApplication(page, "42069");
  await page.evaluate(() => {
    Math.random = () => 0.999999;
  });
  const schedules = await observeTimeouts(page, 5000);
  await completeHold(page);
  const started = await schedules.evaluate((times) => times.at(-1)!);
  expect(started).toBeGreaterThan(0);
  await advanceTo(page, started + 4999);
  await expect(processing(page)).toBeVisible();
  expect(await calls(page)).toEqual([]);
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await page.clock.runFor(1);
  await expect.poll(() => calls(page)).toEqual([[]]);
  await expect(dialog).toHaveAttribute("data-stage", "success");
});

test("closing during a hold or processing cancels the application without a late unlock", async ({ page }) => {
  await visit(page);
  let dialog = await openTurbo(page);
  await fillApplication(page, "42069");
  await startHolding(page);
  await page.clock.runFor(1000);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dialog).toHaveCount(0);
  await page.clock.runFor(7000);
  expect(await calls(page)).toEqual([]);

  dialog = await openTurbo(page);
  await expect(dialog.getByLabel(CARD_LABEL, { exact: true })).toHaveValue("");
  await fillApplication(page, "42069");
  await page.evaluate(() => {
    Math.random = () => 0;
  });
  await completeHold(page);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.clock.runFor(7000);
  expect(await calls(page)).toEqual([]);
  await expect(page.locator("[data-turbo-badge]")).toHaveCount(0);
  await openTurbo(page);
  await expect(page.getByLabel(CARD_LABEL, { exact: true })).toHaveValue("");
});

test("reduced motion hides the coin explosion while retaining the deliberate hold and processing", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(page);
  const dialog = await openTurbo(page);
  await expect(dialog.locator(".turbo-hero-beam > img")).toHaveCSS("animation-name", "none");
  await fillApplication(page, "12345");
  await page.evaluate(() => {
    Math.random = () => 0;
  });
  await completeHold(page);
  await expect(dialog.locator("[data-turbo-coin-burst]")).toHaveCount(1);
  await expect(dialog.locator("[data-turbo-coin-burst]")).toBeHidden();
  expect(await calls(page)).toEqual([]);
  await finishProcessing(page);
  await expect(dialog).toHaveAttribute("data-stage", "rejected");
});
