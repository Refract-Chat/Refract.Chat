import { expect, test, type Page } from "./test";

/**
 * Editing your own profile when what is saved arrives after the page does.
 *
 * The settings once made their draft before the saved profile loaded, then
 * took the late arrival for an edit and stopped following it. Saving anything
 * - a new picture, say - sent the empty draft with it and wiped the tagline,
 * bio, colours and CSS. The test releases the saved profile explicitly so
 * loading assertions cannot lose a race with a wall-clock delay on a busy runner.
 */
async function openSettings(page: Page, holdProfile = false, searchVisibility?: string) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(
    `/tests/regression/index.html?profileSettings${searchVisibility ? `&searchVisibility=${searchVisibility}` : ""}`,
  );
  await expect(page.getByTestId("ready")).toHaveText("true");
  if (!holdProfile) await page.evaluate(() => (window as any).regression.releaseProfile());
}

const updates = (page: Page) => page.evaluate(() => (window as any).regression.profileUpdates);
// "Who can message you?" offers the same choices
const search = (page: Page) => page.getByRole("radiogroup", { name: "Who can find you in search?" });

test("nothing can be edited until the saved profile has arrived", async ({ page }) => {
  await openSettings(page, true);
  await expect(page.getByText("Loading your profile…")).toBeVisible();
  await expect(page.getByLabel(/DISPLAY NAME/)).toBeDisabled();
  await expect(search(page).getByRole("radio", { name: "Everyone", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).regression.releaseProfile());
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
  await expect(page.getByLabel(/DISPLAY NAME/)).toBeEnabled();
  await expect(page.getByText("Loading your profile…")).toHaveCount(0);
});

test("the late profile fills the form and preview, and is not mistaken for an edit", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByLabel(/TAGLINE/)).toHaveValue("witty comment here.");
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
  await expect(page.locator(".profile .profile-bio-text")).toHaveText("saved bio");
  await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
});

test("saving one change sends only that change", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
  await page.getByLabel(/DISPLAY NAME/).fill("New Name");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => updates(page)).toEqual([{ displayName: "New Name" }]);
});

test("a change put back as it was is not saved", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
  await page.getByLabel(/TAGLINE/).fill("A different tagline");
  await expect(page.getByText("You have unsaved changes to your profile.")).toBeVisible();
  await page.getByLabel(/TAGLINE/).fill("witty comment here.");
  await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
});

for (const [label, value] of [
  ["Everyone", "everyone"],
  ["Nobody", "nobody"],
] as const) {
  test(`search privacy saves ${value} without changing profile details`, async ({ page }) => {
    await openSettings(page);
    await expect(search(page).getByRole("radio", { name: "People who share a server", exact: true })).toBeChecked();
    await search(page).getByRole("radio", { name: label, exact: true }).check();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(() => updates(page)).toEqual([{ searchVisibility: value }]);
    await expect(search(page).getByRole("radio", { name: label, exact: true })).toBeChecked();
    await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
    await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
    await search(page).getByRole("radio", { name: "People who share a server", exact: true }).check();
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(search(page).getByRole("radio", { name: label, exact: true })).toBeChecked();
  });
}

test("search privacy loads the saved private account setting", async ({ page }) => {
  await openSettings(page, false, "everyone");
  await expect(search(page).getByRole("radio", { name: "Everyone", exact: true })).toBeChecked();
  await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
  await search(page).getByRole("radio", { name: "People who share a server", exact: true }).check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => updates(page)).toEqual([{ searchVisibility: "mutual_servers" }]);
  await expect(search(page).getByRole("radio", { name: "People who share a server", exact: true })).toBeChecked();
  await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
});

test("search privacy changes can be reset or returned to the saved choice", async ({ page }) => {
  await openSettings(page);
  await search(page).getByRole("radio", { name: "Nobody", exact: true }).check();
  await expect(page.getByText("You have unsaved changes to your profile.")).toBeVisible();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(search(page).getByRole("radio", { name: "People who share a server", exact: true })).toBeChecked();
  await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
  await search(page).getByRole("radio", { name: "Everyone", exact: true }).check();
  await search(page).getByRole("radio", { name: "People who share a server", exact: true }).check();
  await expect(page.getByText("You have unsaved changes to your profile.")).toHaveCount(0);
  expect(await updates(page)).toEqual([]);
});

async function uploadBanner(page: Page) {
  await page.route("**/media/pending?**", (route) => route.fulfill({ json: { media: { id: 42 } } }));
  await page
    .locator('input[type="file"]')
    .nth(1)
    .setInputFiles({
      name: "banner.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove banner", exact: true })).toBeVisible();
}

test("trying colours keeps an uploaded banner available to switch back and save", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
  await uploadBanner(page);
  const banner = page.locator(".profile-banner");
  const image = await banner.evaluate((element) => getComputedStyle(element).backgroundImage);
  expect(image).toContain("blob:");

  await page.getByRole("radio", { name: "Profile colours", exact: true }).click();
  await expect(banner).not.toHaveCSS("background-image", image);
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Picture", exact: true }).click();
  await expect(banner).toHaveCSS("background-image", image);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => updates(page)).toEqual([{ banner: 42 }]);
});

test("removing an uploaded banner returns to colours and Picture asks for a new file", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
  await uploadBanner(page);
  await page.getByRole("button", { name: "Remove banner", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Profile colours", exact: true })).toBeChecked();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("radio", { name: "Picture", exact: true }).click();
  await chooser;
});

test("a bot's profile is edited by its manager and saved through the bot API", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?botProfileSettings");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bot bio");
  await expect(page.getByLabel(/TAGLINE/)).toHaveValue("Ships releases");
  // its name and handle are bot settings, and it has no badges or direct messages
  await expect(page.getByLabel(/DISPLAY NAME/)).toHaveCount(0);
  await expect(
    page.getByText("Its name, Release bot, and handle, @Release_bot, are changed with Edit access."),
  ).toBeVisible();
  await expect(page.getByText("Your badges")).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Who can find you in search?" })).toHaveCount(0);
  await expect(page.getByText("Panel background")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "panel" })).toHaveCount(0);
  await expect(page.locator(".profile .profile-bio-text")).toHaveText("saved bot bio");

  await page.getByLabel(/ABOUT ME/).fill("Posts each release as it ships");
  await expect(page.locator(".profile .profile-bio-text")).toHaveText("Posts each release as it ships");
  await expect(page.getByText("You have unsaved changes to the bot's profile.")).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.botProfileUpdates))
    .toEqual([[1, 7, { bio: "Posts each release as it ships" }]]);
  expect(await updates(page)).toEqual([]);
});
