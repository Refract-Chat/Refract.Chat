import { expect, test, type Page } from "./test";

async function openConfig(page: Page) {
  await page.goto("/tests/regression/shell.html?review&instanceConfig");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "Manage instance", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Instance Management", exact: true });
  await dialog.getByRole("button", { name: "Config", exact: true }).click();
  await expect(dialog.getByLabel("Registration", { exact: true })).toBeVisible();
  return dialog;
}

/** Every tab sits on the same line. */
async function expectOneRow(tabs: ReturnType<Page["getByRole"]>) {
  const tops = await tabs
    .getByRole("tab")
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
}

const updates = (page: Page) => page.evaluate(() => (window as any).shellHarness.instanceConfig.configUpdates);

test("every catalogue page is a tab, and sections save only what changed in them", async ({ page }) => {
  const dialog = await openConfig(page);
  const tabs = dialog.getByRole("tablist", { name: "Configuration sections" });
  for (const name of ["Sign-in", "Media", "Profiles", "Voice & video", "Servers", "Federation", "Notifications"])
    await expect(tabs.getByRole("tab", { name, exact: true })).toBeVisible();
  await expectOneRow(tabs);

  await tabs.getByRole("tab", { name: "Media", exact: true }).click();
  // on by default, so this turns it off
  await dialog.getByRole("switch", { name: "GIF search", exact: true }).click();
  await dialog.getByLabel("KLIPY API key", { exact: true }).fill("config-test-key");
  await tabs.getByRole("tab", { name: "Servers", exact: true }).click();
  await dialog.getByLabel("Messages per minute", { exact: true }).fill("500");
  await tabs.getByRole("tab", { name: "Profiles", exact: true }).click();
  // on by default, so this turns it off
  await dialog.getByRole("switch", { name: "Animated pictures", exact: true }).click();
  await dialog.getByRole("button", { name: "Save profiles", exact: true }).click();
  // each setting names its key, and when and by whom it was last changed
  const profiles = dialog.getByRole("region", { name: "Profiles", exact: true });
  await expect(profiles.getByText("profiles.animatedImages", { exact: true })).toBeVisible();
  await expect(profiles.getByText(/^Last modified .+ by /)).toBeVisible();

  // drafts on other tabs survive, and saving one section does not send them
  await tabs.getByRole("tab", { name: "Media", exact: true }).click();
  await expect(dialog.getByLabel("KLIPY API key", { exact: true })).toHaveValue("config-test-key");
  await dialog.getByRole("button", { name: "Save GIF search", exact: true }).click();
  await expect(dialog.getByLabel("KLIPY API key", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("KLIPY API key", { exact: true })).toHaveAttribute(
    "placeholder",
    "Saved — enter a replacement",
  );

  await page.evaluate(() => {
    (window as any).shellHarness.instanceConfig.error = "Settings storage is unavailable";
  });
  await tabs.getByRole("tab", { name: "Servers", exact: true }).click();
  await dialog.getByRole("button", { name: "Save request limits", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Settings storage is unavailable");
  await tabs.getByRole("tab", { name: "Media", exact: true }).click();
  await tabs.getByRole("tab", { name: "Servers", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Settings storage is unavailable");
  await expect(dialog.getByLabel("Messages per minute", { exact: true })).toHaveValue("500");
  await page.evaluate(() => {
    (window as any).shellHarness.instanceConfig.error = null;
  });
  await dialog.getByRole("button", { name: "Save request limits", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  await expect
    .poll(() => updates(page))
    .toEqual([
      { values: { "profiles.animatedImages": false } },
      { values: { "gifs.enabled": false, "gifs.klipyApiKey": "config-test-key" } },
      { values: { "rateLimits.messagesPerMinute": 500 } },
    ]);
});

test("checks values before sending them, and resets a setting to its default inline", async ({ page }) => {
  const dialog = await openConfig(page);
  await dialog.getByRole("tab", { name: "Media", exact: true }).click();
  const size = dialog.getByLabel("Maximum file size (MB)", { exact: true });
  await expect(size).toHaveValue("100");
  for (const [invalid, message] of [
    ["", /whole number of at least 1/],
    ["1.5", /whole number of at least 1/],
    ["601", /upload limit of 600 MB/],
  ] as const) {
    await size.fill(invalid);
    await dialog.getByRole("button", { name: "Save uploads", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText(message);
  }
  expect(await updates(page)).toEqual([]);

  await size.fill("250");
  await dialog.getByRole("button", { name: "Save uploads", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  const uploads = dialog.getByRole("region", { name: "Uploads" });
  await uploads.getByRole("button", { name: "Reset to default" }).click();
  await expect(size).toHaveValue("100");
  await expect
    .poll(() => updates(page))
    .toEqual([{ values: { "uploads.maxFileSizeMb": 250 } }, { values: { "uploads.maxFileSizeMb": null } }]);
});

test("configuration tabs work with the keyboard and fit a narrow management dialog", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openConfig(page);
  const tabs = dialog.getByRole("tablist", { name: "Configuration sections" });
  await tabs.getByRole("tab", { name: "Sign-in", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Media", exact: true })).toBeFocused();
  await expect(dialog.getByRole("region", { name: "Uploads" })).toBeVisible();
  await page.keyboard.press("End");
  await expect(tabs.getByRole("tab", { name: "Status", exact: true })).toBeFocused();
  await expect(dialog.getByText("/data/instance-x25519.pem", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(tabs.getByRole("tab", { name: "Notifications", exact: true })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Register for pushes" })).toBeEnabled();
  await page.keyboard.press("Home");
  await expect(tabs.getByRole("tab", { name: "Sign-in", exact: true })).toBeFocused();
  await expect(dialog.getByRole("tabpanel")).toHaveCount(1);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await tabs.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expectOneRow(tabs);
});

test("configuration tab labels stay on one line, inside their own tab", async ({ page }) => {
  const dialog = await openConfig(page);
  const tabs = dialog.getByRole("tablist", { name: "Configuration sections" }).getByRole("tab");
  // 1180 is just past the width where labels replace bare icons
  for (const width of [1180, 1280, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    const measured = await tabs.evaluateAll((items) =>
      items.map((item) => {
        const label = item.querySelector("span")!;
        const box = label.getBoundingClientRect();
        const tab = item.getBoundingClientRect();
        // the span is a flex item, so only its text's own boxes show how many lines it took
        const text = document.createRange();
        text.selectNodeContents(label);
        return {
          name: label.textContent,
          lines: new Set(Array.from(text.getClientRects()).map((rect) => rect.top)).size,
          fits: box.left >= tab.left && box.right <= tab.right,
        };
      }),
    );
    for (const { name, lines, fits } of measured)
      expect({ name, width, lines, fits }).toEqual({ name, width, lines: 1, fits: true });
  }
});

test("a sign-in provider is saved whole, with its secret, and never shows the secret again", async ({ page }) => {
  const dialog = await openConfig(page);
  await dialog.getByLabel("New provider name", { exact: true }).fill("keycloak");
  await dialog.getByRole("button", { name: "Add provider" }).click();
  await dialog.getByRole("button", { name: "Save keycloak" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/Client ID can't be empty/);
  await dialog.getByLabel("Client ID", { exact: true }).fill("refract");
  await dialog.getByLabel("Client secret", { exact: true }).fill("provider-secret");
  await dialog.getByLabel("Authorization URL", { exact: true }).fill("https://sso.example.test/auth");
  await dialog.getByLabel("Token URL", { exact: true }).fill("https://sso.example.test/token");
  await dialog.getByLabel("User info URL", { exact: true }).fill("https://sso.example.test/userinfo");
  await dialog.getByRole("button", { name: "Save keycloak" }).click();
  await expect(dialog.getByLabel("Client secret", { exact: true })).toHaveValue("");
  await dialog.getByRole("button", { name: "Remove keycloak" }).click();
  await expect(dialog.getByRole("group", { name: "keycloak" })).toHaveCount(0);

  await expect
    .poll(() => updates(page))
    .toEqual([
      // its other settings keep their defaults, which the server fills in
      {
        values: {
          "auth.providers.keycloak.clientId": "refract",
          "auth.providers.keycloak.clientSecret": "provider-secret",
          "auth.providers.keycloak.authUrl": "https://sso.example.test/auth",
          "auth.providers.keycloak.tokenUrl": "https://sso.example.test/token",
          "auth.providers.keycloak.userInfoUrl": "https://sso.example.test/userinfo",
        },
      },
      { removeProviders: ["keycloak"] },
    ]);
});
