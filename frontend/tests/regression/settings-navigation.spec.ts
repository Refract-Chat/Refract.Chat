import { expect, test, type Page } from "./test";

async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/shell.html?ownUsername&settingsNavigation${query}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  return dialog;
}

test("settings use the requested eight-section order and retain nested account and notification tabs", async ({
  page,
}) => {
  const dialog = await open(page);
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  await expect(navigation.getByRole("button")).toHaveText([
    "Account",
    "Profile",
    "Appearance",
    "Notifications",
    "Audio and Video",
    "Typing & Input",
    "Accessibility",
    "About",
  ]);
  const account = dialog.getByRole("tablist", { name: "Account settings", exact: true });
  await account.getByRole("tab", { name: "Sessions", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
  await expect(navigation.getByRole("button", { name: "Account", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await account.getByRole("tab", { name: "Blocked Users", exact: true }).click();
  await expect(dialog.getByText(/^You haven't blocked anyone\./)).toBeVisible();
  await expect(navigation.getByRole("button", { name: "Account", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await navigation.getByRole("button", { name: "Notifications", exact: true }).click();
  const notifications = dialog.getByRole("tablist", { name: "Notification settings", exact: true });
  await expect(notifications.getByRole("tab")).toHaveText(["Preferences", "Mobile"]);
  await expect(dialog.getByRole("heading", { name: "Mobile Notifications", exact: true })).toHaveCount(0);
  await notifications.getByRole("tab", { name: "Mobile", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Mobile Notifications", exact: true })).toBeVisible();
  await expect(dialog.getByText(/^No phones yet\./)).toBeVisible();
  await expect(navigation.getByRole("button", { name: "Notifications", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await navigation.getByRole("button", { name: "Audio and Video", exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Audio settings", exact: true })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Video settings", exact: true })).toHaveCount(0);
  const mediaTabs = dialog.getByRole("tablist", { name: "Audio and video settings", exact: true });
  await expect(mediaTabs.getByRole("tab")).toHaveText(["Audio", "Video"]);
  await mediaTabs.getByRole("tab", { name: "Video", exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Video settings", exact: true })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Audio settings", exact: true })).toHaveCount(0);
  await mediaTabs.getByRole("tab", { name: "Audio", exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Audio settings", exact: true })).toBeVisible();
  await navigation.getByRole("button", { name: "Typing & Input", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Spellcheck", exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Quick reactions", exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Emoticons", exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Packs", exact: true })).toBeVisible();
  // hotkeys are the desktop app's: a browser has the typing settings alone, with no tabs to choose between
  await expect(dialog.getByRole("tablist", { name: "Typing and input settings", exact: true })).toHaveCount(0);
});

test("the desktop app's Typing & Input has a Hotkeys tab that binds the call's controls, push to talk and push to mute", async ({
  page,
}) => {
  // `pushToMute`: this account already mutes with M
  const dialog = await open(page, "&glassPreferences&desktopHotkeys&pushToMute");
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  await navigation.getByRole("button", { name: "Typing & Input", exact: true }).click();
  const tabs = dialog.getByRole("tablist", { name: "Typing and input settings", exact: true });
  await expect(tabs.getByRole("tab")).toHaveText(["Typing", "Hotkeys"]);
  await expect(dialog.getByRole("heading", { name: "Spellcheck", exact: true })).toBeVisible();
  await tabs.getByRole("tab", { name: "Hotkeys", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Spellcheck", exact: true })).toHaveCount(0);
  await expect(navigation.getByRole("button", { name: "Typing & Input", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );

  // every control, and nothing bound until someone binds it
  const controls = ["Toggle mute", "Toggle deafen", "Toggle camera", "Start stream", "End stream", "Disconnect"];
  const hotkey = (name: string) => dialog.getByRole("button", { name: `Change hotkey for ${name}`, exact: true });
  await expect(dialog.getByRole("region", { name: "Call controls" }).getByRole("heading", { level: 4 })).toHaveText(
    controls,
  );
  for (const name of controls) await expect(hotkey(name)).toHaveText("Not set");
  const listening = () => page.evaluate(() => (window as any).shellHarness.hotkeyCalls.at(-1));
  expect(await listening()).toEqual([]);

  // a combination, named by the keys pressed
  await hotkey("Toggle mute").click();
  await expect(dialog.getByRole("button", { name: "Press the keys for Toggle mute" })).toHaveText(
    "Press a key combination…",
  );
  // the modifiers on their way down are not the hotkey yet
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await expect(dialog.getByRole("button", { name: "Press the keys for Toggle mute" })).toBeVisible();
  await page.keyboard.press("KeyM");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await expect(hotkey("Toggle mute")).toHaveText("Ctrl + Shift + M");
  await expect
    .poll(listening)
    .toEqual([{ action: "toggleMute", binding: { kind: "key", code: "KeyM", ctrl: true, shift: true } }]);

  // given to another control, the same press moves to it rather than running both
  await hotkey("Toggle deafen").click();
  await page.keyboard.press("Control+Shift+KeyM");
  await expect(hotkey("Toggle deafen")).toHaveText("Ctrl + Shift + M");
  await expect(hotkey("Toggle mute")).toHaveText("Not set");

  // Escape gives up without closing the settings, and without binding anything
  await hotkey("Toggle camera").click();
  await page.keyboard.press("Escape");
  await expect(hotkey("Toggle camera")).toHaveText("Not set");
  await expect(dialog).toBeVisible();

  // a key that types is allowed, with a word about what that means
  await hotkey("Toggle camera").click();
  await page.keyboard.press("KeyG");
  await expect(hotkey("Toggle camera")).toHaveText("G");
  await expect(dialog.getByText(/^This key also types/)).toHaveCount(1);
  // a spare mouse button too; the two that click are left for clicking
  await hotkey("Disconnect").click();
  await dialog
    .getByRole("button", { name: "Press the keys for Disconnect", exact: true })
    .dispatchEvent("mousedown", { button: 3, bubbles: true });
  await expect(hotkey("Disconnect")).toHaveText("Mouse 4");

  await dialog.getByRole("button", { name: "Clear hotkey for Toggle camera", exact: true }).click();
  await expect(hotkey("Toggle camera")).toHaveText("Not set");
  await expect(dialog.getByText(/^This key also types/)).toHaveCount(0);
  await expect.poll(listening).toEqual([
    { action: "toggleDeafen", binding: { kind: "key", code: "KeyM", ctrl: true, shift: true } },
    { action: "leaveCall", binding: { kind: "mouse", button: 3 } },
  ]);
  // saved with the rest of this account's preferences
  await expect
    .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("glass-preferences-saved") ?? "{}").hotkeys))
    .toEqual({
      toggleDeafen: { kind: "key", code: "KeyM", ctrl: true, shift: true, label: "Ctrl + Shift + M" },
      leaveCall: { kind: "mouse", button: 3, label: "Mouse 4" },
    });

  // push to talk's key is here as well as with the input mode, and is the same setting
  const talk = dialog.getByRole("region", { name: "Push to talk" });
  await expect(talk.getByText("Your input mode is Voice Activity, so this key is not in use.")).toBeVisible();
  await talk.getByRole("button", { name: "Change push to talk key", exact: true }).click();
  await page.keyboard.press("KeyV");
  await talk.getByRole("button", { name: "Use Push to Talk", exact: true }).click();
  expect(await page.evaluate(() => (window as any).shellHarness.audioSettingsUpdates)).toEqual([
    { pushToTalkKey: { kind: "key", code: "KeyV", label: "V" } },
    { inputMode: "pushToTalk" },
  ]);
  // push to mute's key is beside it, and is voice activity's: the key in use here
  const mute = dialog.getByRole("region", { name: "Push to mute" });
  await expect(mute.getByText("Your input mode is Voice Activity.", { exact: true })).toBeVisible();
  const muteKey = mute.getByRole("button", { name: "Change push to mute key", exact: true });
  await expect(muteKey).toHaveText("M");
  await muteKey.click();
  await page.keyboard.press("KeyB");
  await mute.getByRole("button", { name: "Clear push to mute key", exact: true }).click();
  expect(await page.evaluate(() => (window as any).shellHarness.audioSettingsUpdates.slice(2))).toEqual([
    { pushToMuteKey: { kind: "key", code: "KeyB", label: "B" } },
    { pushToMuteKey: null },
  ]);
  // a control given the same key on its own says so, rather than that the key types
  await hotkey("Start stream").click();
  await page.keyboard.press("KeyM");
  await expect(hotkey("Start stream")).toHaveText("M");
  const startStream = dialog.getByRole("listitem").filter({ hasText: "Start stream" });
  await expect(startStream.getByText("This is also your push to mute key.", { exact: true })).toBeVisible();
  await expect(startStream.getByText(/^This key also types/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Clear hotkey for Start stream", exact: true }).click();
  await expect(dialog.getByText("This is also your push to mute key.", { exact: true })).toHaveCount(0);
  // heard everywhere here, so nothing is said about focus
  await expect(dialog.getByText(/only work while its window is focused/)).toHaveCount(0);
  await expect(dialog.getByText(/can't watch this key in other apps/)).toHaveCount(0);
  // but a key the system cannot watch says so, beside that control alone
  await hotkey("End stream").click();
  await page.keyboard.press("Pause");
  await expect(hotkey("End stream")).toHaveText("Pause");
  const unwatched = dialog.getByText(/can't watch this key in other apps/);
  await expect(unwatched).toHaveCount(1);
  await expect(dialog.getByRole("listitem").filter({ hasText: "End stream" })).toContainText(
    "it only works while Refract.Chat is focused",
  );
});

test("hotkeys say so when the system won't let the desktop app hear keys pressed in other apps", async ({ page }) => {
  const dialog = await open(page, "&glassPreferences&desktopHotkeys&noInputHook");
  await dialog
    .getByRole("navigation", { name: "Settings sections", exact: true })
    .getByRole("button", { name: "Typing & Input", exact: true })
    .click();
  await dialog.getByRole("tab", { name: "Hotkeys", exact: true }).click();
  const warning = dialog.getByText(/only work while its window is focused/);
  // nothing bound, nothing to warn about
  await expect(warning).toHaveCount(0);
  await dialog.getByRole("button", { name: "Change hotkey for Toggle mute", exact: true }).click();
  await page.keyboard.press("F9");
  await expect(dialog.getByRole("button", { name: "Change hotkey for Toggle mute", exact: true })).toHaveText("F9");
  await expect(warning).toBeVisible();
  // said once for all of them, not again beside each
  await expect(dialog.getByText(/can't watch this key in other apps/)).toHaveCount(0);
});

test("Typing & Input pins quick reactions from the emoji list, and clearing the history forgets them", async ({
  page,
}) => {
  // the real preferences provider, so what is chosen is what the row shows
  const dialog = await open(page, "&glassPreferences");
  await dialog
    .getByRole("navigation", { name: "Settings sections", exact: true })
    .getByRole("button", { name: "Typing & Input", exact: true })
    .click();
  const row = dialog.getByRole("list", { name: "Quick reactions", exact: true });
  const shown = () => row.getByRole("listitem").evaluateAll((items) => items.map((item) => item.textContent?.trim()));
  const defaults = ["😀", "😢", "😂", "👍", "❤️"];
  await expect.poll(shown).toEqual(defaults);
  await expect(row.getByRole("button", { name: /^Unpin/ })).toHaveCount(0);

  // clicking one in the list pins it to the first free slot, ahead of the rest
  const search = dialog.getByPlaceholder("search · drag onto a slot, or click to pin");
  await search.fill("fire");
  await dialog.getByRole("button", { name: "🔥", exact: true }).click();
  await expect.poll(shown).toEqual(["🔥", "😀", "😢", "😂", "👍"]);
  await expect(row.getByRole("button", { name: "Unpin 🔥", exact: true })).toBeVisible();

  // dragging one onto a slot pins it there; the second move over the slot is the dragover that accepts it
  await search.fill("party popper");
  const slot = row.getByRole("listitem").first();
  await dialog.getByRole("button", { name: "🎉", exact: true }).hover();
  await page.mouse.down();
  await dialog.getByRole("button", { name: "🎉", exact: true }).hover({ position: { x: 4, y: 4 } });
  await slot.hover();
  await slot.hover({ position: { x: 20, y: 20 } });
  await expect(slot).toHaveAttribute("data-drop-over", "true");
  await page.mouse.up();
  await expect.poll(shown).toEqual(["🎉", "🔥", "😀", "😢", "😂"]);

  await row.getByRole("button", { name: "Unpin 🔥", exact: true }).click();
  await expect.poll(shown).toEqual(["🎉", "😀", "😢", "😂", "👍"]);

  // clearing asks first, then forgets every use and every pin
  await dialog.getByRole("button", { name: "Clear emoji history", exact: true }).click();
  await page.getByRole("button", { name: "Clear history", exact: true }).click();
  await expect.poll(shown).toEqual(defaults);
  await expect(row.getByRole("button", { name: /^Unpin/ })).toHaveCount(0);
});

test("the Mobile tab shows how many phones are registered from either Notifications tab", async ({ page }) => {
  const dialog = await open(page, "&settingsPhones");
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  await navigation.getByRole("button", { name: "Notifications", exact: true }).click();
  const mobileTab = dialog
    .getByRole("tablist", { name: "Notification settings", exact: true })
    .getByRole("tab", { name: /^Mobile/ });
  await expect(mobileTab.getByText("2", { exact: true })).toBeVisible();
  await mobileTab.click();
  await expect(dialog.getByRole("heading", { name: "Mobile Notifications", exact: true })).toBeVisible();
  await expect(dialog.getByText("Pixel 8", { exact: true })).toBeVisible();
  await expect(dialog.getByText("iPhone or iPad", { exact: true })).toBeVisible();
  await navigation.getByRole("button", { name: "Profile", exact: true }).click();
  await page.evaluate(() => (window as any).shellHarness.openUserSettings("mobile"));
  await expect(mobileTab).toHaveAttribute("aria-selected", "true");
  await expect(mobileTab.getByText("2", { exact: true })).toBeVisible();
});

test("settings tabs support arrow keys, Home and End with one active panel", async ({ page }) => {
  const dialog = await open(page);
  const tabs = dialog.getByRole("tablist", { name: "Account settings", exact: true });
  const overview = tabs.getByRole("tab", { name: "Overview", exact: true });
  const sessions = tabs.getByRole("tab", { name: "Sessions", exact: true });
  const blocked = tabs.getByRole("tab", { name: "Blocked Users", exact: true });
  await overview.focus();
  await page.keyboard.press("ArrowRight");
  await expect(sessions).toBeFocused();
  await expect(sessions).toHaveAttribute("aria-selected", "true");
  await expect(overview).toHaveAttribute("tabindex", "-1");
  await expect(dialog.getByRole("tabpanel", { name: "Sessions", exact: true })).toBeVisible();
  await page.keyboard.press("End");
  await expect(blocked).toBeFocused();
  await expect(dialog.getByRole("tabpanel", { name: "Blocked Users", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(overview).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(blocked).toBeFocused();
  await page.keyboard.press("Home");
  await expect(overview).toBeFocused();
  await expect(dialog.getByRole("tabpanel")).toHaveCount(1);
});

test("Appearance has the 18+ channel switch and only Accessibility has transparency", async ({ page }) => {
  const dialog = await open(page);
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  const nsfw = dialog.getByRole("switch", { name: "Always show 18+ channels", exact: true });
  const transparency = dialog.getByRole("switch", { name: "Reduce transparency", exact: true });
  await navigation.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(nsfw).toBeVisible();
  await expect(transparency).toHaveCount(0);
  await navigation.getByRole("button", { name: "Accessibility", exact: true }).click();
  await expect(transparency).toBeVisible();
  await expect(dialog.getByRole("slider", { name: "Glass transparency", exact: true })).toBeVisible();
  await expect(nsfw).toHaveCount(0);
});

test("a short window scrolls the settings sections while Log Out and the version stay below them", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 480 });
  const dialog = await open(page);
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  const logOut = dialog.getByRole("button", { name: "Log Out", exact: true });
  const version = dialog.getByText(/^Version /);
  await expect(logOut).toBeInViewport();
  await expect(version).toBeInViewport();
  expect(await navigation.evaluate((nav) => nav.scrollHeight > nav.clientHeight)).toBe(true);
  const navBox = (await navigation.boundingBox())!;
  expect((await logOut.boundingBox())!.y).toBeGreaterThanOrEqual(navBox.y + navBox.height);
  const last = navigation.getByRole("button", { name: "Accessibility", exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  const lastBox = (await last.boundingBox())!;
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(navBox.y + navBox.height + 1);
});

test("legacy sessions, blocked users and video entry points select their new parent section", async ({ page }) => {
  const dialog = await open(page);
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  await page.evaluate(() => (window as any).shellHarness.openUserSettings("sessions"));
  await expect(dialog.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).shellHarness.openUserSettings("blocked"));
  await expect(dialog.getByText(/^You haven't blocked anyone\./)).toBeVisible();
  await expect(navigation.getByRole("button", { name: "Account", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.evaluate(() => (window as any).shellHarness.openUserSettings("video"));
  await expect(navigation.getByRole("button", { name: "Audio and Video", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(dialog.getByRole("heading", { name: "Video Settings", exact: true })).toBeInViewport();
  await expect(dialog.getByRole("tab", { name: "Video", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByRole("region", { name: "Audio settings", exact: true })).toHaveCount(0);
  // The deep link must reveal the section heading. Controls below the camera
  // preview can need a further scroll on a short viewport.
  const mirror = dialog.getByRole("switch", { name: "Mirror my camera", exact: true });
  await mirror.scrollIntoViewIfNeeded();
  await expect(mirror).toBeInViewport();
  await expect(mirror).toBeEnabled();
});

test("the desktop app gets its own Desktop App section instead of a block under Appearance", async ({ page }) => {
  const dialog = await open(page, "&desktopSettings");
  const navigation = dialog.getByRole("navigation", { name: "Settings sections", exact: true });
  // the desktop app's section sits just above About, which is always last
  await expect(navigation.getByRole("button")).toHaveText([
    "Account",
    "Profile",
    "Appearance",
    "Notifications",
    "Audio and Video",
    "Typing & Input",
    "Accessibility",
    "Desktop App",
    "About",
  ]);
  await navigation.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Updates", exact: true })).toHaveCount(0);
  await navigation.getByRole("button", { name: "Desktop App", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Desktop App", exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Updates", exact: true })).toBeVisible();
  await navigation.getByRole("button", { name: "Profile", exact: true }).click();
  await page.evaluate(() => (window as any).shellHarness.openUserSettings("desktop"));
  await expect(navigation.getByRole("button", { name: "Desktop App", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("audio settings pair all six volume controls above the microphone workflow and keep inactive voice mods compact", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 1200 });
  const dialog = await open(page);
  await dialog
    .getByRole("navigation", { name: "Settings sections", exact: true })
    .getByRole("button", { name: "Audio and Video", exact: true })
    .click();
  const audio = dialog.getByRole("region", { name: "Audio settings", exact: true });
  const inputDevice = await audio.getByRole("heading", { name: "Input device", exact: true }).boundingBox();
  const outputDevice = await audio.getByRole("heading", { name: "Output device", exact: true }).boundingBox();
  expect(inputDevice).not.toBeNull();
  expect(outputDevice).not.toBeNull();
  expect(Math.abs(inputDevice!.y - outputDevice!.y)).toBeLessThan(2);
  expect(outputDevice!.x).toBeGreaterThan(inputDevice!.x + inputDevice!.width);
  const volumeRows = [
    ["Input volume", "Output volume"],
    ["Voices", "Streams"],
    ["Soundboard", "Notifications"],
  ];
  let previousBottom = Math.max(inputDevice!.y + inputDevice!.height, outputDevice!.y + outputDevice!.height);
  for (const [leftLabel, rightLabel] of volumeRows) {
    const left = audio.getByRole("group", { name: leftLabel, exact: true });
    const right = audio.getByRole("group", { name: rightLabel, exact: true });
    await expect(left).toHaveCount(1);
    await expect(right).toHaveCount(1);
    const leftBox = (await left.boundingBox())!;
    const rightBox = (await right.boundingBox())!;
    expect(Math.abs(leftBox.y - rightBox.y)).toBeLessThan(2);
    expect(rightBox.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width);
    expect(leftBox.y).toBeGreaterThan(previousBottom);
    previousBottom = Math.max(leftBox.y + leftBox.height, rightBox.y + rightBox.height);
  }
  const micCheck = (await audio.getByRole("heading", { name: "Mic Check", exact: true }).boundingBox())!;
  expect(micCheck.y).toBeGreaterThan(previousBottom);
  await expect(audio.getByRole("heading", { name: "Playback volume", exact: true })).toHaveCount(0);
  const headings = ["Input device", "Mic Check", "Input Mode", "Sidetone", "Voice Mods", "Noise Suppression"];
  const positions: number[] = [];
  for (const name of headings) {
    const heading = audio.getByRole("heading", { name, exact: true });
    await expect(heading).toBeAttached();
    positions.push(await heading.evaluate((element) => element.getBoundingClientRect().top));
  }
  expect(positions.every((position, index) => index === 0 || position > positions[index - 1])).toBe(true);
  await expect(audio.getByRole("switch", { name: "Enable voice mods", exact: true })).not.toBeChecked();
  for (const name of ["Pitch", "Resonance", "Warmth", "Robotic effect", "Breathiness", "Quaver"]) {
    await expect(audio.getByRole("slider", { name, exact: true })).toHaveCount(0);
  }
  for (const name of ["Input volume", "Output volume", "Voices", "Streams", "Soundboard", "Notifications"]) {
    const volume = audio.getByRole("slider", { name, exact: true });
    await expect(volume).toHaveCount(1);
    await expect(volume).toHaveAttribute("aria-valuemin", "0");
    await expect(volume).toHaveAttribute("aria-valuemax", "100");
    await expect(volume).toHaveAttribute("aria-valuenow", "100");
    await expect(audio.getByRole("group", { name, exact: true }).locator("svg")).toHaveCount(0);
  }
  const screenshot = test.info().outputPath("audio-settings-top.png");
  await dialog.screenshot({ path: screenshot });
  await test.info().attach("Audio settings top", { path: screenshot, contentType: "image/png" });
});

test("a setting's explanation sits behind an info icon beside its name, not in a paragraph under it", async ({
  page,
}) => {
  const dialog = await open(page);
  // still what the field is described by, for a screen reader
  await expect(dialog.getByRole("textbox", { name: "Username", exact: true })).toHaveAccessibleDescription(
    /^Your account username is shown across this instance\./,
  );
  await dialog
    .getByRole("navigation", { name: "Settings sections", exact: true })
    .getByRole("button", { name: "Notifications", exact: true })
    .click();
  const heading = dialog.getByRole("heading", { name: "Enable In-App Popups", exact: true });
  await expect(heading).toBeVisible();
  const words = "Show a popup for messages arriving in other channels";
  // in the page, but taking up no room in it
  const hidden = await dialog.getByText(words, { exact: true }).boundingBox();
  expect(hidden!.width).toBeLessThanOrEqual(1);
  expect(hidden!.height).toBeLessThanOrEqual(1);

  const icon = heading.locator("xpath=following-sibling::button[1]");
  await expect(icon).toHaveAccessibleName("More information");
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveCount(0);
  await icon.hover();
  await expect(tooltip).toHaveText(words);
  // a click keeps it open instead of dismissing it, so a tap on a touch screen shows it
  await icon.click();
  await expect(tooltip).toHaveText(words);
  // moved away as a hand does, through the points in between: the tooltip follows the pointer's path
  await page.mouse.move(5, 5, { steps: 10 });
  await expect(tooltip).toHaveCount(0);
  // the click left the icon focused; arriving at it from the keyboard shows it again
  await icon.blur();
  await icon.focus();
  await expect(tooltip).toHaveText(words);
  await icon.blur();
  await expect(tooltip).toHaveCount(0);

  // a slider's explanation moved beside its name too
  const volume = dialog.getByText("Soundboard Volume", { exact: true });
  await volume.locator("xpath=following-sibling::button[1]").hover();
  await expect(tooltip).toHaveText("How loud soundboard sounds play in voice calls, other people's and your own.");
});
