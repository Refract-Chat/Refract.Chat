import { expect, test, type Page } from "./test";

async function openSoundboard(page: Page, emoji: string | null = "📯") {
  let sound = {
    id: 1,
    guid: "sound:local.example:11111111-1111-4111-8111-111111111111",
    serverId: 1,
    name: "Airhorn",
    emoji,
    volume: 80,
    durationMs: 1000,
    url: "/airhorn.wav",
    createdBy: null,
    createdAt: null,
  };
  const saved: (string | null)[] = [];
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/soundboard/server/1{,/*}", async (route) => {
    if (route.request().method() === "PATCH") {
      sound = { ...sound, ...route.request().postDataJSON() };
      saved.push(sound.emoji);
      await route.fulfill({ json: { success: true, sound } });
    } else {
      await route.fulfill({ json: { success: true, sounds: [sound] } });
    }
  });
  await page.goto("/tests/regression/index.html?server&emojiPacks");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  await page.getByRole("button", { name: "Manage channels", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Server Settings", exact: true });
  await settings.getByRole("button", { name: "Soundboard", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Edit Airhorn", exact: true })).toBeVisible();
  return { settings, saved };
}

test("soundboard custom emoji persist, render in settings and entrance choices, and can be cleared", async ({
  page,
}) => {
  const { settings, saved } = await openSoundboard(page);
  await settings.getByRole("button", { name: "Edit Airhorn", exact: true }).click();
  const choose = settings.getByRole("button", { name: "Choose sound emoji", exact: true });
  await choose.click();
  const search = page.getByPlaceholder(/^search ·/);
  await search.fill("grinning_custom");
  await page.getByRole("button", { name: ":grinning_custom:", exact: true }).click();
  await expect(search).toBeHidden();
  await expect(choose.getByRole("img", { name: ":grinning_custom:", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Save sound", exact: true }).click();
  const preview = settings.getByRole("listitem", { name: "Airhorn", exact: true }).locator("[data-sound-emoji]");
  await expect(preview.getByRole("img", { name: ":grinning_custom:", exact: true })).toBeVisible();
  expect(saved).toEqual(["custom:1"]);

  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator(".shell-server-entry").filter({ hasText: "Server 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Entrance sound", exact: true }).hover();
  const entrance = page.getByRole("menuitemradio").filter({ hasText: "Airhorn" });
  await expect(entrance.getByRole("img", { name: ":grinning_custom:", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Manage channels", exact: true }).click();
  await settings.getByRole("button", { name: "Soundboard", exact: true }).click();
  await settings.getByRole("button", { name: "Edit Airhorn", exact: true }).click();
  await expect(choose.getByRole("img", { name: ":grinning_custom:", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Remove sound emoji", exact: true }).click();
  await expect(choose.locator("img")).toHaveCount(0);
  await settings.getByRole("button", { name: "Save sound", exact: true }).click();
  await expect(preview).toBeVisible();
  await expect(preview.locator("img")).toHaveCount(0);
  expect(saved).toEqual(["custom:1", null]);
});

test("soundboard uses the shared picker for standard emoji too", async ({ page }) => {
  const { settings, saved } = await openSoundboard(page, "custom:1");
  await settings.getByRole("button", { name: "Edit Airhorn", exact: true }).click();
  const choose = settings.getByRole("button", { name: "Choose sound emoji", exact: true });
  await choose.click();
  await page.getByPlaceholder(/^search ·/).fill("grinning face");
  await page.getByRole("button", { name: "😀", exact: true }).click();
  await expect(choose).toHaveText("😀");
  await expect(choose.locator("img")).toHaveCount(0);
  await settings.getByRole("button", { name: "Save sound", exact: true }).click();
  await expect(
    settings.getByRole("listitem", { name: "Airhorn", exact: true }).locator("[data-sound-emoji]"),
  ).toHaveText("😀");
  expect(saved).toEqual(["😀"]);
});

test("a removed custom emoji falls back to an icon and can be cleared", async ({ page }) => {
  const { settings, saved } = await openSoundboard(page, "custom:999");
  const preview = settings.getByRole("listitem", { name: "Airhorn", exact: true }).locator("[data-sound-emoji]");
  await expect(preview.locator("img")).toHaveCount(0);
  await expect(preview.locator("svg")).toBeVisible();
  await expect(preview).not.toContainText("custom:999");
  await settings.getByRole("button", { name: "Edit Airhorn", exact: true }).click();
  const choose = settings.getByRole("button", { name: "Choose sound emoji", exact: true });
  await expect(choose.locator("svg")).toBeVisible();
  await settings.getByRole("button", { name: "Remove sound emoji", exact: true }).click();
  await settings.getByRole("button", { name: "Save sound", exact: true }).click();
  await expect(preview).toBeVisible();
  expect(saved).toEqual([null]);
});
