import { test, expect, Page } from "./test";

async function openReview(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?review");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
}

test("friend requests show in the Fusion dock and lead the friends home until answered", async ({ page }) => {
  await openReview(page);
  const friends = page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: /^Friends/ });
  const request = page
    .getByRole("region", { name: "Friend requests", exact: true })
    .getByRole("listitem", { name: "Friend request from peer", exact: true });
  await expect(friends.getByLabel("1 unread", { exact: true })).toBeVisible();
  await expect(request).toBeVisible();
  await expect(request.getByRole("button", { name: "Accept & chat", exact: true })).toBeVisible();
  await page.evaluate(async () => {
    (window as any).regression.incomingRequests = [];
    await (window as any).regression.data.loadFriendRequests();
  });
  await expect(friends.getByLabel("1 unread", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Friend requests", exact: true })).toHaveCount(0);
});

test("kicking from a message opens the shared confirmation instead of silently doing nothing", async ({ page }) => {
  await openReview(page);
  await page.getByRole("button", { name: "Review message", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Kick User", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Kick peer" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("roles toggle independently and keep the menu open", async ({ page }) => {
  await openReview(page);
  await page.getByRole("button", { name: "Review member" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Roles", exact: true }).hover();
  await expect(page.getByRole("menuitemcheckbox", { name: "Owner", exact: true })).toBeDisabled();
  for (const name of ["Moderator", "Member"]) {
    const item = page.getByRole("menuitemcheckbox", { name, exact: true });
    await item.click();
    await expect(item).toBeChecked();
    await expect(item).toBeEnabled();
  }
  const moderator = page.getByRole("menuitemcheckbox", { name: "Moderator", exact: true });
  await moderator.click();
  await expect(moderator).not.toBeChecked();
  await expect(page.getByRole("menuitemcheckbox", { name: "Member", exact: true })).toBeChecked();
  expect(await page.evaluate(() => (window as any).regression.roleChanges)).toEqual([
    [1, 2, 5, true],
    [1, 2, 6, true],
    [1, 2, 5, false],
  ]);
});

test("message search closes with the button and Escape", async ({ page }) => {
  await openReview(page);
  await page.getByRole("button", { name: "Close message search" }).click();
  await expect(page.getByRole("button", { name: "Close message search" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open message search" }).click();
  await page.getByRole("textbox", { name: "Search messages", exact: true }).last().press("Escape");
  await expect(page.getByRole("button", { name: "Close message search" })).toHaveCount(0);
});

test("message search asks the server for this channel's history and picks a result", async ({ page }) => {
  await openReview(page);
  await page.getByRole("textbox", { name: "Search messages", exact: true }).last().fill("message-1001");
  const result = page.getByRole("button", { name: /message-1001/ });
  await expect(result).toBeVisible();
  await expect(result.locator("mark")).toHaveText("message-1001");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.searchRequests.at(-1)))
    .toEqual({ scope: 10, query: "message-1001", offset: 0 });

  await result.click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.searchJumps)).toEqual([1001]);
});

test("instance settings save a write-only key, and a development instance shows the audio panel", async ({ page }) => {
  await openReview(page);
  await expect(page.getByRole("button", { name: /Audio Test Panel/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Media", exact: true }).click();
  await page.getByRole("switch", { name: "GIF search", exact: true }).click();
  await page.getByLabel("KLIPY API key", { exact: true }).fill("review-test-key");
  await page.getByRole("button", { name: "Save GIF search", exact: true }).click();
  await expect(page.getByLabel("KLIPY API key", { exact: true })).toHaveValue("");
  // whether it is one comes from the instance's NODE_ENV, with its details
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.instanceSettings.developerMode = true;
    control.deliver("instance:settings:changed", {});
  });
  await expect(page.getByRole("button", { name: /Audio Test Panel/ })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.data.gifSettings.enabled)).toBe(true);
});

test("instance file limits validate whole MB within the server's limit, then save", async ({ page }) => {
  await openReview(page);
  await page.getByRole("tab", { name: "Media", exact: true }).click();
  const size = page.getByRole("spinbutton", { name: "Maximum file size (MB)" });
  await expect(size).toHaveValue("100");
  for (const invalid of ["", "0", "1.5", "601"]) {
    await size.fill(invalid);
    await page.getByRole("button", { name: "Save uploads", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(/whole number of at least 1|upload limit of 600 MB/);
  }
  expect(await page.evaluate(() => (window as any).regression.settingsUpdates.length)).toBe(0);
  await size.fill("2");
  await page.getByRole("button", { name: "Save uploads", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.data.uploadLimits.maxFileSizeBytes))
    .toBe(2 * 1024 * 1024);
  expect(await page.evaluate(() => (window as any).regression.settingsUpdates[0])).toEqual({
    values: { "uploads.maxFileSizeMb": 2 },
  });
});

test("incoming instance changes immediately update shared file selection and upload preflight", async ({ page }) => {
  await openReview(page);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.instanceSettings.uploads.maxFileSizeMb = 1;
    control.deliver("instance:settings:changed", {});
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.data.uploadLimits.maxFileSizeBytes))
    .toBe(1024 * 1024);
  const rejected = await page.evaluate(async () => {
    const control = (window as any).regression;
    const file = new File([new Uint8Array(1024 * 1024 + 1)], "too-large.png", { type: "image/png" });
    const errors: string[] = [];
    for (const upload of [
      () => control.data.uploadUserIcon(file),
      () => control.data.uploadUserBanner(file),
      () => control.data.uploadServerIcon(1, file),
      () => control.data.uploadServerBanner(1, file),
    ]) {
      try {
        await upload();
        errors.push("unexpected success");
      } catch (error: any) {
        errors.push(error.message);
      }
    }
    return { selection: control.selectFiles([file]), errors };
  });
  expect(rejected.selection.accepted).toEqual([]);
  expect(rejected.selection.message).toContain("maximum 1 MB per file");
  expect(rejected.errors).toHaveLength(4);
  rejected.errors.forEach((message) => expect(message).toContain("exceeds the 1 MB limit per file"));
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.instanceSettings.uploads.maxFileSizeMb = 3;
    control.deliver("instance:settings:changed", {});
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.data.uploadLimits.maxFileSizeBytes))
    .toBe(3 * 1024 * 1024);
  expect(
    await page.evaluate(() =>
      (window as any).regression.selectFiles([new File([new Uint8Array(2 * 1024 * 1024)], "accepted.png")]),
    ),
  ).toEqual({ accepted: ["accepted.png"], message: null });
});

test("a banned invite join explains how to resolve the ban", async ({ page }) => {
  await openReview(page);
  await page.getByRole("button", { name: "Review join" }).click();
  await page.getByRole("textbox", { name: "Invite link", exact: true }).fill("abcd1234");
  await page.getByRole("button", { name: "Join server", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("A server moderator must lift the ban");
});

test("a committed password change logs out and shows its pending voice disconnection warning", async ({ page }) => {
  await openReview(page);
  const warning = "Your password changed, but voice disconnection is pending. The server will retry automatically.";
  const outcome = await page.evaluate(async (warningText) => {
    const control = (window as any).regression;
    control.passwordChangeResponse = { success: true, voiceDisconnectPending: true, warning: warningText };
    await control.data.changePassword("current-test-password", "replacement-test-password");
    return "resolved";
  }, warning);
  expect(outcome).toBe("resolved");
  expect(await page.evaluate(() => (window as any).regression.authActions)).toEqual(["logout"]);
  await expect(page.locator('[data-sonner-toast][data-type="warning"]')).toHaveText(warning);
});

test("a rejected password change preserves the session and does not report success", async ({ page }) => {
  await openReview(page);
  const outcome = await page.evaluate(async () => {
    const control = (window as any).regression;
    control.passwordChangeError = { code: "invalid_credentials", message: "Your current password is incorrect." };
    try {
      await control.data.changePassword("incorrect-test-password", "replacement-test-password");
      return { resolved: true };
    } catch (error: any) {
      return { resolved: false, message: error.message };
    }
  });
  expect(outcome).toEqual({ resolved: false, message: "Your current password is incorrect." });
  expect(await page.evaluate(() => (window as any).regression.authActions)).toEqual([]);
  await expect(
    page.locator('[data-sonner-toast][data-type="success"], [data-sonner-toast][data-type="warning"]'),
  ).toHaveCount(0);
});
