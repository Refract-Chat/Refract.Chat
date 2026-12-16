import { expect, test } from "./test";

const levels = ["Input volume", "Output volume", "Voices", "Streams", "Soundboard", "Notifications"];

test("settings, menu and notification page share volume levels, limits and immediate changes", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/quiet-preferences.html?cssPreferences&volumeControls");
  await expect(page.getByTestId("ready")).toHaveText("true");
  const settings = page.getByRole("region", { name: "Settings volume controls", exact: true });
  const menu = page.getByRole("region", { name: "Menu volume controls", exact: true });
  for (const [index, label] of levels.entries()) {
    const settingsSlider = settings.getByRole("slider", { name: label, exact: true });
    await expect(settingsSlider).toHaveAttribute("aria-valuemin", "0");
    await expect(settingsSlider).toHaveAttribute("aria-valuemax", "100");
    await expect(settingsSlider).toHaveAttribute("aria-valuenow", "100");
    const menuSlider = menu.getByRole("slider", { name: label, exact: true });
    await expect(menuSlider).toHaveAttribute("min", "0");
    await expect(menuSlider).toHaveAttribute("max", "100");
    await expect(menuSlider).toHaveAttribute("step", "5");
    await expect(menuSlider).toHaveValue("100");
    const next = 20 + index * 5;
    const value = String(next);
    await settingsSlider.focus();
    await settingsSlider.press("Home");
    await expect(settingsSlider).toHaveAttribute("aria-valuenow", "0");
    await settingsSlider.press("ArrowRight");
    await expect(settingsSlider).toHaveAttribute("aria-valuenow", "5");
    for (let step = 5; step < next; step += 5) await settingsSlider.press("ArrowRight");
    await expect(menuSlider).toHaveValue(value);
    await expect(menu.getByRole("group", { name: label, exact: true }).locator("output")).toHaveText(`${value}%`);
    await menu
      .getByRole("group", { name: label, exact: true })
      .getByRole("button", { name: "Reset", exact: true })
      .click();
    await expect(settingsSlider).toHaveAttribute("aria-valuenow", "100");
  }
  const notifications = page.getByRole("region", { name: "Notifications page", exact: true });
  const notificationLevel = notifications.getByRole("slider", { name: "Notification volume", exact: true });
  await notificationLevel.focus();
  await notificationLevel.press("Home");
  await expect(menu.getByRole("slider", { name: "Notifications", exact: true })).toHaveValue("0");
  const soundboardLevel = notifications.getByRole("slider", { name: "Soundboard volume", exact: true });
  await soundboardLevel.focus();
  await soundboardLevel.press("Home");
  await expect(menu.getByRole("slider", { name: "Soundboard", exact: true })).toHaveValue("0");
});

test("legacy master boosts normalize to 100 while an individual stream retains 400", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/quiet-preferences.html?cssPreferences&volumeControls&legacyVolumes");
  await expect(page.getByTestId("ready")).toHaveText("true");
  for (const region of ["Settings volume controls", "Menu volume controls"]) {
    const section = page.getByRole("region", { name: region, exact: true });
    for (const label of levels) {
      const slider = section.getByRole("slider", { name: label, exact: true });
      if (region === "Settings volume controls") await expect(slider).toHaveAttribute("aria-valuenow", "100");
      else await expect(slider).toHaveValue("100");
    }
  }
  expect(
    await page.evaluate(() => {
      const state = (window as any).quietPreferences;
      return {
        input: state.audio.inputVolume,
        output: state.audio.outputVolume,
        voice: state.audio.voiceVolume,
        stream: state.audio.streamVolume,
        source: state.streamVolumes.remote,
      };
    }),
  ).toEqual({ input: 100, output: 100, voice: 100, stream: 100, source: 400 });
});
