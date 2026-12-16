import { expect, test, type Page } from "./test";

async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/screen-share.html${query}`);
  await page.getByRole("button", { name: "Choose share" }).click();
  await expect(page.getByRole("dialog", { name: "Share your screen" })).toBeVisible();
}

async function share(page: Page, requestId: number, audio: boolean | string) {
  await page.getByRole("tab", { name: /Screens/ }).click();
  await page.getByRole("option", { name: "Screen 1", exact: true }).click();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByTestId("answer")).toHaveText(JSON.stringify({ requestId, sourceId: "screen:1:0", audio }));
}

test("a running browser can be selected before playback, with its capture scope explained", async ({ page }) => {
  await open(page);
  const sound = page.getByRole("combobox", { name: "Sound", exact: true });
  await expect(sound).toHaveValue("auto");
  await expect(sound).toHaveAccessibleDescription(
    "Window audio follows its app automatically; a whole screen shares system audio.",
  );
  await expect(sound.locator('optgroup[label="Running apps"]')).toContainText("Google Chrome");
  await sound.selectOption({ label: "Google Chrome" });
  await share(page, 1, "app:chrome");

  await page.getByRole("button", { name: "Choose share" }).click();
  await expect(sound).toHaveValue("auto");
  await share(page, 2, true);
});

test("app-only sharing starts with no sound and supports explicit silence", async ({ page }) => {
  await open(page, "?system=0");
  const sound = page.getByRole("combobox", { name: "Sound", exact: true });
  await expect(sound).toHaveValue("none");
  await expect(sound.getByRole("option", { name: "Whole system" })).toHaveCount(0);
  await sound.selectOption({ label: "Google Chrome" });
  await sound.selectOption({ label: "No sound" });
  await share(page, 1, false);
});

test("desktop builds without app audio retain the system audio checkbox", async ({ page }) => {
  await open(page, "?legacy=1");
  await expect(page.getByRole("combobox", { name: "Sound" })).toHaveCount(0);
  const systemAudio = page.getByRole("checkbox", { name: "Share system audio" });
  await expect(systemAudio).toBeChecked();
  await systemAudio.uncheck();
  await share(page, 1, false);
});

test("selecting a window automatically shares that app's sound without another selection", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("tab").first()).toHaveAccessibleName(/Windows/);
  await expect(page.getByRole("tab", { name: /Windows/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "Quality", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Frame rate", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Encoder", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "A video - Chrome", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Sound" })).toHaveAccessibleDescription(
    "Shares Google Chrome audio automatically. Browser audio includes all tabs in that app.",
  );
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 1, sourceId: "window:25:0", audio: "app:chrome" }),
  );
});

test("quality, frame rate and encoder dropdowns are mutually exclusive", async ({ page }) => {
  await open(page);
  for (const label of ["Quality", "Frame rate", "Encoder", "Quality"]) {
    // A select's modal layer can intercept pointer input. Dispatch the next
    // trigger directly to exercise overlapping open requests as well.
    const trigger = page.getByRole("combobox", { name: label, exact: true, includeHidden: true });
    await trigger.dispatchEvent("pointerdown", { button: 0, pointerType: "mouse", ctrlKey: false });
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-slot="select-content"][data-state="open"]')).toHaveCount(1);
    for (const other of ["Quality", "Frame rate", "Encoder"].filter((value) => value !== label)) {
      await expect(page.getByRole("combobox", { name: other, exact: true, includeHidden: true })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    }
  }
  await page.getByRole("option", { name: "720P", exact: true }).click();
  await expect(page.locator('[data-slot="select-content"]')).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Quality", exact: true })).toHaveText("720P");
});

test("automatic audio follows source changes and a double-clicked window", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: /Windows/ }).click();
  await page.getByRole("option", { name: "A video - Chrome", exact: true }).click();
  await page.getByRole("tab", { name: /Screens/ }).click();
  await share(page, 1, true);
  await page.getByRole("button", { name: "Choose share" }).click();
  await page.getByRole("tab", { name: /Windows/ }).click();
  await page.getByRole("option", { name: "A video - Chrome", exact: true }).dblclick();
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 2, sourceId: "window:25:0", audio: "app:chrome" }),
  );
});

test("a window without known app audio explains the limitation and never shares the whole system", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: /Windows/ }).click();
  await page.getByRole("option", { name: "Unknown app", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Sound" })).toHaveAccessibleDescription(
    /Audio for this window is unavailable/,
  );
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 1, sourceId: "window:26:0", audio: false }),
  );
});

test("turning sound off before starting is respected when a window is selected", async ({ page }) => {
  await open(page, "?audio-off=1");
  await expect(page.getByRole("combobox", { name: "Sound" })).toHaveCount(0);
  await page.getByRole("tab", { name: /Windows/ }).click();
  await page.getByRole("option", { name: "A video - Chrome", exact: true }).dblclick();
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 1, sourceId: "window:25:0", audio: false }),
  );
});

test("an explicit no-sound override survives changing the selected source", async ({ page }) => {
  await open(page);
  await page.getByRole("combobox", { name: "Sound" }).selectOption("none");
  await page.getByRole("tab", { name: /Windows/ }).click();
  await page.getByRole("option", { name: "A video - Chrome", exact: true }).dblclick();
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 1, sourceId: "window:25:0", audio: false }),
  );
});

test("a single source asks only for its sound, with Share ready to press", async ({ page }) => {
  await open(page, "?single=1&platform=linux");
  await expect(page.getByRole("tablist", { name: "What to share" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("Screen 1");
  const sound = page.getByRole("combobox", { name: "Sound", exact: true });
  await expect(sound).toHaveValue("auto");
  await expect(sound).toHaveAccessibleDescription("Shares whole-system audio automatically.");
  const shareButton = page.getByRole("button", { name: "Share", exact: true });
  await expect(shareButton).toBeEnabled();
  await expect(shareButton).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 1, sourceId: "screen:1:0", audio: true }),
  );
});

test("on Linux an app's sound is picked from the apps playing, for a single source too", async ({ page }) => {
  await open(page, "?single=1&platform=linux");
  const sound = page.getByRole("combobox", { name: "Sound", exact: true });
  await sound.selectOption({ label: "Google Chrome" });
  await expect(sound).toHaveAccessibleDescription(
    "Apps are listed while they have sound playing. Browser audio includes all tabs in that app.",
  );
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByTestId("answer")).toHaveText(
    JSON.stringify({ requestId: 1, sourceId: "screen:1:0", audio: "app:chrome" }),
  );
});
