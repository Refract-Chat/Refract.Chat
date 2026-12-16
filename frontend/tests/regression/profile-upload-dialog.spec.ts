import { expect, test, type Page } from "./test";

const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);

async function openProfile(
  page: Page,
  options: { customCss?: string; beforeUpload?: () => Promise<void>; uploadError?: string } = {},
) {
  await page.route("**/api/**", (route) => route.abort());
  // profiles are fetched by GUID
  await page.route("**/user/*/profile", (route) =>
    route.fulfill({
      json: {
        profile: {
          userId: 1,
          user: { id: 1, username: "owner", guid: "owner", icon: null, banner: null, createdAt: "", updatedAt: "" },
          pronouns: null,
          bio: "Saved profile",
          primaryColor: null,
          accentColor: null,
          background: null,
          customCss: options.customCss ?? null,
          badges: [],
          mutualServers: [],
          mutualFriends: [],
        },
      },
    }),
  );
  await page.route("**/media/pending?**", async (route) => {
    await options.beforeUpload?.();
    await route.fulfill(
      options.uploadError
        ? { status: 400, json: { code: "invalid_parameters", message: options.uploadError } }
        : { json: { media: { id: 42 } } },
    );
  });
  await page.goto("/tests/regression/shell.html?ownUsername&settingsNavigation");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Profile", exact: true })
    .click();
  await expect(dialog.getByLabel(/ABOUT ME/)).toHaveValue("Saved profile");
  return dialog;
}

async function uploadPicture(page: Page, field: "profile picture" | "banner" = "profile picture") {
  await page
    .getByRole("dialog", { name: "Settings", exact: true })
    .locator('input[type="file"]')
    .nth(field === "banner" ? 1 : 0)
    .setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: picture,
    });
  const apply = page
    .getByRole("dialog", { name: `Position your ${field}` })
    .getByRole("button", { name: "Apply", exact: true });
  await expect(apply).toBeEnabled();
  await apply.click();
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1280, height: 645 },
  { width: 752, height: 645 },
  { width: 390, height: 740 },
]) {
  test(`uploading a profile picture offers a visible save action at ${viewport.width} by ${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const dialog = await openProfile(page);
    await uploadPicture(page);
    const save = dialog.getByRole("button", { name: "Save changes", exact: true });
    await expect(save).toBeEnabled();
    await expect(save).toBeInViewport({ ratio: 1 });
    await save.click();
    await expect
      .poll(() => page.evaluate(() => (window as any).shellHarness.ownUsername.calls))
      .toEqual([{ icon: 42 }]);
    await expect(save).toHaveCount(0);
  });
}

test("the save action appears while the first picture uploads, then enables when ready", async ({ page }) => {
  let finishUpload!: () => void;
  const uploading = new Promise<void>((resolve) => {
    finishUpload = resolve;
  });
  const dialog = await openProfile(page, { beforeUpload: () => uploading });
  try {
    await uploadPicture(page);
    const save = dialog.getByRole("button", { name: "Save changes", exact: true });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(save).toBeDisabled();
    await expect(dialog.getByRole("status")).toContainText(/upload/i);
    expect(await page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([]);
    finishUpload();
    await expect(save).toBeEnabled();
    await save.click();
    await expect
      .poll(() => page.evaluate(() => (window as any).shellHarness.ownUsername.calls))
      .toEqual([{ icon: 42 }]);
    await expect(save).toHaveCount(0);
  } finally {
    finishUpload();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("reset cannot discard changes while a picture upload is still completing", async ({ page }) => {
  let finishUpload!: () => void;
  const uploading = new Promise<void>((resolve) => {
    finishUpload = resolve;
  });
  const dialog = await openProfile(page, { beforeUpload: () => uploading });
  try {
    await dialog.getByLabel(/TAGLINE/).fill("Unsaved tagline");
    await uploadPicture(page);
    const reset = dialog.getByRole("button", { name: "Reset", exact: true });
    await expect(reset).toBeDisabled();
    finishUpload();
    await expect(reset).toBeEnabled();
    await reset.click();
    await expect(dialog.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel(/TAGLINE/)).toHaveValue("");
    expect(await page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([]);
  } finally {
    finishUpload();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("banner source cannot change or start another picker while its upload is completing", async ({ page }) => {
  let finishUpload!: () => void;
  const uploading = new Promise<void>((resolve) => {
    finishUpload = resolve;
  });
  const dialog = await openProfile(page, { beforeUpload: () => uploading });
  try {
    await uploadPicture(page, "banner");
    const pictureSource = dialog.getByRole("radio", { name: "Picture", exact: true });
    const coloursSource = dialog.getByRole("radio", { name: "Profile colours", exact: true });
    await expect(pictureSource).toBeDisabled();
    await expect(coloursSource).toBeDisabled();
    finishUpload();
    await expect(pictureSource).toBeEnabled();
    await expect(pictureSource).toBeChecked();
    await coloursSource.click();
    await expect(coloursSource).toBeChecked();
    await pictureSource.click();
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as any).shellHarness.ownUsername.calls))
      .toEqual([{ banner: 42 }]);
  } finally {
    finishUpload();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("edited invalid CSS explains why Save is disabled until that edit is fixed", async ({ page }) => {
  const dialog = await openProfile(page);
  await dialog
    .getByRole("textbox", { name: "Profile CSS", exact: true })
    .fill(".profile-banner { background-image: url(https://example.invalid/blocked.png); }");
  await uploadPicture(page);
  const save = dialog.getByRole("button", { name: "Save changes", exact: true });
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole("status")).toContainText("Fix the problems in your CSS");
  await dialog.getByRole("textbox", { name: "Profile CSS", exact: true }).fill("");
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([{ icon: 42 }]);
});

test("an upload failure explains why the picture cannot be saved", async ({ page }) => {
  const dialog = await openProfile(page, { uploadError: "The picture could not be uploaded. Try again." });
  await uploadPicture(page);
  await expect(dialog.getByRole("status")).toHaveText("The picture could not be uploaded. Try again.");
  await expect(dialog.getByRole("status")).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([]);
});

test("unchanged legacy CSS does not prevent saving a picture alone", async ({ page }) => {
  const dialog = await openProfile(page, {
    customCss: ".profile-banner { background-image: url(https://example.invalid/legacy.png); }",
  });
  await uploadPicture(page);
  const save = dialog.getByRole("button", { name: "Save changes", exact: true });
  await expect(save).toBeEnabled();
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.ownUsername.calls)).toEqual([{ icon: 42 }]);
  await expect(save).toHaveCount(0);
});
