import { expect, test, type Page } from "./test";

const host = (page: Page) => page.locator('[data-floating-stream][data-local-preview="true"]');
const remote = (page: Page) => page.locator('[data-floating-stream]:not([data-local-preview="true"])');
const stage = (page: Page, name = "You") => page.getByRole("group", { name: `${name}'s stream`, exact: true });
/** your own share's preview, on the stage or waiting in your place among the people */
const preview = (page: Page) => page.locator('[data-video-identity="local"]').first();
const snapshot = (page: Page) =>
  page.evaluate(() => {
    const fixture = (window as any).modernPipTest ?? (window as any).streamFocusTest;
    return fixture.snapshot();
  });
const act = (page: Page, action: string, ...args: unknown[]) =>
  page.evaluate(
    ({ action, args }) => {
      const fixture = (window as any).modernPipTest ?? (window as any).streamFocusTest;
      fixture[action](...args);
    },
    { action, args },
  );
const subscriptions = async (page: Page) =>
  (await snapshot(page)).actions.filter((action: unknown[]) => action[0] === "subscription");

test("host preview follows navigation and returns to the local stream without altering publication", async ({
  page,
}) => {
  await page.goto("/tests/regression/stream-focus.html?host");
  await expect(preview(page)).toBeVisible();
  await expect(host(page)).toHaveCount(0);
  await act(page, "leave");
  await expect(host(page)).toHaveAccessibleName(/^Your stream preview, picture in picture/);
  await expect(host(page).locator("video")).toHaveJSProperty("muted", true);
  await expect(host(page).getByRole("button", { name: /mute|stop watching/i })).toHaveCount(0);
  await host(page).getByRole("button", { name: "Back to the stream", exact: true }).click();
  await expect(preview(page)).toBeVisible();
  await expect(host(page)).toHaveCount(0);
  const state = await snapshot(page);
  expect(state.isScreenSharing).toBe(true);
  expect(state.actions).toContainEqual(["open", 11]);
  expect(state.actions.some((action: unknown[]) => action[0] === "local-share")).toBe(false);
});

test("the mounted stage suppresses the host preview, which floats once the call is collapsed or left", async ({
  page,
}) => {
  await page.goto("/tests/regression/stream-focus.html?host");
  await act(page, "request", 11, "target");
  await expect(stage(page, "Target")).toBeVisible();
  await expect(host(page)).toHaveCount(0);
  // collapsed above a conversation, the call is only its people
  await act(page, "collapse");
  await expect(stage(page)).toHaveCount(0);
  await expect(host(page)).toBeVisible();
  await act(page, "expand");
  await expect(host(page)).toHaveCount(0);
  await act(page, "leave");
  await expect(host(page)).toBeVisible();
});

test("explicit host PiP works with and without a call bar anchor while keeping the stage reversible", async ({
  page,
}) => {
  for (const withoutAnchor of [false, true]) {
    await page.goto(`/tests/regression/modern-pip.html?host${withoutAnchor ? "&withoutAnchor" : ""}`);
    await stage(page).hover();
    await stage(page).getByRole("button", { name: "Picture in picture", exact: true }).click();
    await expect(host(page)).toBeVisible();
    await expect(host(page).locator("video")).toHaveJSProperty("muted", true);
    await expect(stage(page).getByRole("button", { name: "Return stream here", exact: true })).toBeVisible();
    await expect(stage(page).locator("video")).toHaveCount(0);
    if (!withoutAnchor) await expect(host(page)).toHaveAttribute("data-docked", "true");
    const initial = (await host(page).boundingBox())!;
    await host(page).focus();
    await page.keyboard.press("ArrowRight");
    await expect(host(page)).not.toHaveAttribute("data-docked", "true");
    const moved = (await host(page).boundingBox())!;
    expect(Math.round(moved.x)).toBe(
      Math.round(Math.min(initial.x + 16, page.viewportSize()!.width - initial.width - 16)),
    );
    await host(page).getByRole("button", { name: "Resize picture in picture", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    expect(Math.round((await host(page).boundingBox())!.width)).toBe(Math.round(moved.width + 32));
    await stage(page).getByRole("button", { name: "Return stream here", exact: true }).click();
    await expect(host(page)).toHaveCount(0);
    await expect(stage(page).locator('[data-video-identity="local"]')).toBeVisible();
    expect(await subscriptions(page)).toEqual([]);
    expect((await snapshot(page)).isScreenSharing).toBe(true);
  }
});

test("hiding the away preview leaves sharing active until returning to the call restores preview", async ({ page }) => {
  await page.goto("/tests/regression/stream-focus.html?host");
  await act(page, "leave");
  await expect(host(page)).toBeVisible();
  const before = await subscriptions(page);
  await host(page).getByRole("button", { name: "Hide preview", exact: true }).click();
  await expect(host(page)).toHaveCount(0);
  await act(page, "request", 11, "local");
  await expect(host(page)).toHaveCount(0);
  expect((await snapshot(page)).isScreenSharing).toBe(true);
  expect(await subscriptions(page)).toEqual(before);
  await act(page, "back");
  await expect(preview(page)).toBeVisible();
  await act(page, "leave");
  await expect(host(page)).toBeVisible();
});

test("host preview ends with capture or disconnect and new publications clear prior dismissal", async ({ page }) => {
  await page.goto("/tests/regression/modern-pip.html?host");
  await act(page, "leave");
  await expect(host(page)).toBeVisible();
  await host(page).getByRole("button", { name: "Hide preview", exact: true }).click();
  await expect(host(page)).toHaveCount(0);
  await act(page, "localShare", false);
  await expect(host(page)).toHaveCount(0);
  await act(page, "localShare", true);
  await expect(host(page)).toBeVisible();
  await act(page, "localShare", false);
  await expect(host(page)).toHaveCount(0);
  await act(page, "localShare", true);
  await expect(host(page)).toBeVisible();
  await act(page, "connect", null);
  await expect(host(page)).toHaveCount(0);
  expect(await subscriptions(page)).toEqual([]);
});

test("local PiP preserves the watched remote stream and both remain usable away from the channel", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/regression/modern-pip.html?host&multi");
  await act(page, "request", 11, "target");
  await expect(stage(page, "Target")).toBeVisible();
  // the request puts Target on the stage; your own share, waiting in your place, is brought up to reach its controls
  await page.getByRole("button", { name: "Show You's stream", exact: true }).click();
  await expect(stage(page)).toBeVisible();
  await stage(page).hover();
  await stage(page).getByRole("button", { name: "Picture in picture", exact: true }).click();
  await expect(host(page)).toBeVisible();
  // focusing your own share keeps the remote one as the stream that follows you
  expect((await snapshot(page)).watched.identity).toBe("target");
  const before = await subscriptions(page);
  const ofTarget = (actions: unknown[][]) => actions.filter((action) => action[1] === "target");
  await act(page, "leave");
  await expect(remote(page).locator('[data-video-identity="target"]')).toBeVisible();
  await expect(host(page).locator('[data-video-identity="local"]')).toBeVisible();
  const hostBox = (await host(page).boundingBox())!;
  const remoteBox = (await remote(page).boundingBox())!;
  expect(hostBox.x >= remoteBox.x + remoteBox.width || hostBox.y + hostBox.height <= remoteBox.y).toBe(true);
  await host(page).getByRole("button", { name: "Hide preview", exact: true }).click();
  await expect(host(page)).toHaveCount(0);
  await expect(remote(page)).toBeVisible();
  // the watched stream carries on untouched; the other window's stream is let go with the page
  const after = await subscriptions(page);
  expect(ofTarget(after)).toEqual(ofTarget(before));
  expect(after.slice(before.length)).toEqual([
    ["subscription", "first", "screen_share", false],
    ["subscription", "first", "screen_share_audio", false],
  ]);
  expect((await snapshot(page)).isScreenSharing).toBe(true);
  expect((await snapshot(page)).watched.identity).toBe("target");
});
