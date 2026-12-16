import { expect, test, type Page } from "./test";

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/regression/shell.html?voice&review&voiceSidebar&userDrag");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await expect(page.locator('[data-member-user-id="4"]')).toBeVisible();
  return errors;
}
const main = (page: Page) => page.getByRole("region", { name: "Main conversation", exact: true });
const second = (page: Page) => page.getByRole("region", { name: "Second conversation", exact: true });

test("opening a split beside Home preserves its search and page instance", async ({ page }) => {
  await open(page);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  const home = page.getByRole("region", { name: "Main page", exact: true });
  const search = home.getByRole("textbox", { name: "Find a server", exact: true });
  await search.fill("Sound");
  await search.evaluate((node) => {
    (window as any).homeSearch = node;
  });
  await page.getByRole("button", { name: "Split view", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Open in split view", exact: true })
    .getByRole("button", { name: "Alice", exact: true })
    .click();
  await expect(second(page).getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(search).toHaveValue("Sound");
  expect(await search.evaluate((node) => node === (window as any).homeSearch)).toBe(true);
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(null);
});

test("the user context menu opens and replaces only the right conversation", async ({ page }) => {
  await open(page);
  const composer = main(page).locator('[contenteditable="true"]');
  await composer.fill("Keep the left draft");
  await composer.evaluate((node) => {
    (window as any).leftComposer = node;
  });
  for (const [userId, messageId] of [
    [4, 3300],
    [3, 3100],
  ]) {
    await page.locator(`#shell-channels [data-voice-user-id="${userId}"] button`).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in split view", exact: true }).click();
    await expect(second(page).getByText(`Message ${messageId}`, { exact: true })).toBeVisible();
    await expect(main(page).getByText("Message 1000", { exact: true })).toBeVisible();
    await expect(composer).toHaveText("Keep the left draft");
    expect(await composer.evaluate((node) => node === (window as any).leftComposer)).toBe(true);
    expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(10);
  }
});

{
  test("dragging member avatars or message authors opens their chat beside the current channel", async ({ page }) => {
    const errors = await open(page);
    await expect(page.locator('[data-member-user-id="1"]')).toHaveAttribute("draggable", "false");
    const member = page.locator('[data-member-user-id="4"]');
    await expect(member).toHaveAttribute("draggable", "true");
    await member.locator("img").dragTo(main(page).getByText("Message 1000", { exact: true }));
    await expect(second(page).getByText("Message 3300", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(10);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Close split view", exact: true }).click();
    const message = main(page).locator('[data-message-id="1000"]');
    await expect(message).not.toHaveAttribute("draggable", "true");
    const authorName = message.locator('span[draggable="true"]');
    await expect(authorName).toContainText("Alice");
    await authorName.dragTo(main(page).locator('[contenteditable="true"]'));
    await expect(second(page).getByText("Message 3000", { exact: true })).toBeVisible();
    await expect(main(page).getByText("Message 1000", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).shellHarness.voiceMoves)).toEqual([]);
    expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("dragging a voice participant avatar creates a DM beside the stream without moving the call", async ({ page }) => {
  const errors = await open(page);
  const channels = page.getByRole("complementary", { name: "Channels", exact: true });
  await channels.locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await page.evaluate(() => (window as any).shellHarness.stream.request());
  const video = main(page).locator('[data-video-identity="target"]');
  await expect(video).toBeVisible();
  await video.evaluate((node) => {
    (window as any).dragOriginalVideo = node;
  });
  const source = channels.locator('[data-voice-user-id="4"] img');
  await source.dragTo(video);
  await expect(second(page).getByText("Message 3300", { exact: true })).toBeVisible();
  expect(await video.evaluate((node) => node === (window as any).dragOriginalVideo)).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(11);
  await second(page).locator('[contenteditable="true"]').fill("Hello beside the stream");
  await second(page).locator('[contenteditable="true"]').press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).shellHarness.sentMessages))
    .toContainEqual({ channelId: 33, content: "Hello beside the stream" });
  expect(await page.evaluate(() => (window as any).shellHarness.voiceMoves)).toEqual([]);
  expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("voice participant drags distinguish opening a chat from moving a member", async ({ page }) => {
  const errors = await open(page);
  const channels = page.getByRole("complementary", { name: "Channels", exact: true });
  await channels.locator('[data-voice-user-id="2"] img').dragTo(main(page).getByText("Message 1000", { exact: true }));
  await expect(second(page).getByText("Message 3000", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.voiceMoves)).toEqual([]);
  await page.getByRole("button", { name: "Close split view", exact: true }).click();

  await channels.locator('[data-voice-user-id="4"] img').dragTo(channels.locator('button[data-voice-channel-id="12"]'));
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.voiceMoves)).toEqual([[11, 12, 4]]);
  await expect(second(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(10);
  expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("double-clicking someone in the member list or a voice channel opens your direct message with them", async ({
  page,
}) => {
  const errors = await open(page);
  const selected = () => page.evaluate(() => (window as any).shellHarness.selectedChannelId);
  const composer = main(page).locator('[contenteditable="true"]');
  await page.locator('[data-member-user-id="3"]').dblclick();
  await expect.poll(selected).toBe(31);
  await expect(composer).toBeFocused();
  await expect(page.locator("[data-radix-popper-content-wrapper]")).toHaveCount(0);

  // a friend with no conversation yet gets one
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await page.locator('#shell-channels [data-voice-user-id="4"] button').dblclick();
  await expect.poll(selected).toBe(33);
  await expect(composer).toBeFocused();
  // the call carries on
  expect(await page.evaluate(() => (window as any).shellHarness.voiceLeaves)).toEqual([]);
  expect(errors).toEqual([]);
});
