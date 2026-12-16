import { expect, test } from "./test";

test("the docked player undocks with an arrow key and docks again with Home", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await page.goto("/tests/regression/modern-pip.html");
  await page.locator("[data-stage-tile]").hover();
  await page.getByRole("button", { name: "Picture in picture", exact: true }).click();
  const player = page.locator("[data-floating-stream]");
  await expect(player).toHaveAttribute("data-docked", "true");
  await player.focus();
  await page.keyboard.press("ArrowRight");
  await expect(player).not.toHaveAttribute("data-docked", "true");
  await page.keyboard.press("Home");
  await expect(player).toHaveAttribute("data-docked", "true");
});

test("explicit PiP docks only after request, drags, resizes, snaps and restores the stage", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/tests/regression/modern-pip.html");
  const stage = page.locator("[data-stage-tile]");
  const player = page.locator("[data-floating-stream]");
  await expect(stage.locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  await expect(player).toHaveCount(0);
  await stage.hover();
  await stage.getByRole("button", { name: "Picture in picture", exact: true }).click();
  await expect(stage.getByText("Playing in picture in picture")).toBeVisible();
  await expect(player).toHaveAttribute("data-docked", "true");
  const bar = (await page.getByTestId("call-bar").boundingBox())!;
  const docked = (await player.boundingBox())!;
  expect(Math.round(docked.x)).toBe(Math.round(bar.x));
  expect(Math.round(docked.y + docked.height + 8)).toBe(Math.round(bar.y));
  const centre = { x: docked.x + docked.width / 2, y: docked.y + docked.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 360, centre.y - 170, { steps: 8 });
  await page.mouse.up();
  await expect(player).not.toHaveAttribute("data-docked", "true");
  const moved = (await player.boundingBox())!;
  expect(moved.x).toBeGreaterThan(docked.x + 300);
  await player.getByRole("button", { name: "Resize picture in picture", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  const resized = (await player.boundingBox())!;
  expect(Math.round(resized.width)).toBe(Math.round(moved.width + 32));
  const from = { x: resized.x + resized.width / 2, y: resized.y + resized.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(32 + resized.width / 2, bar.y - 8 - resized.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(player).toHaveAttribute("data-docked", "true");
  await page.evaluate(() => (window as any).modernPipTest.leave());
  await expect(page.getByText("Another page")).toBeVisible();
  await expect(player).toBeVisible();
  await player.getByRole("button", { name: "Back to the stream", exact: true }).click();
  await expect(stage.locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  await expect(player).toHaveCount(0);
  const state = await page.evaluate(() => (window as any).modernPipTest.snapshot());
  expect(state.actions.filter((action: unknown[]) => action[0] === "subscription")).toEqual([]);
});

test("removing the call bar anchor restores the stage and removes docking controls", async ({ page }) => {
  await page.goto("/tests/regression/modern-pip.html");
  await page.locator("[data-stage-tile]").hover();
  await page.getByRole("button", { name: "Picture in picture", exact: true }).click();
  await expect(page.locator("[data-floating-stream]")).toBeVisible();
  await page.evaluate(() => (window as any).modernPipTest.removeAnchor());
  await expect(page.locator("[data-floating-stream]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Picture in picture", exact: true })).toHaveCount(0);
  await expect(page.locator("[data-stage-tile] [data-video-identity]")).toHaveAttribute(
    "data-video-identity",
    "target",
  );
});

test("closing explicit PiP stops watching its share on the stage without resubscribing it", async ({ page }) => {
  await page.goto("/tests/regression/modern-pip.html?multi");
  await expect(page.getByTestId("call-bar")).toBeVisible();
  await page.evaluate(() => (window as any).modernPipTest.request(11, "target"));
  const stage = page.getByRole("group", { name: "Target's stream", exact: true });
  await stage.hover();
  await stage.getByRole("button", { name: "Picture in picture", exact: true }).click();
  const player = page.locator("[data-floating-stream]");
  await expect(player).toBeVisible();
  await player.getByRole("button", { name: "Stop watching stream", exact: true }).click();
  await expect(player).toHaveCount(0);
  // its tile waits as a card to be picked again
  await expect(stage.locator("video")).toHaveCount(0);
  await expect(stage.getByRole("button", { name: "Watch stream", exact: true })).toBeVisible();
  const state = await page.evaluate(() => (window as any).modernPipTest.snapshot());
  const targetChanges = state.actions.filter(
    (action: unknown[]) => action[0] === "subscription" && action[1] === "target",
  );
  expect(targetChanges.slice(-2)).toEqual([
    ["subscription", "target", "screen_share", false],
    ["subscription", "target", "screen_share_audio", false],
  ]);
});

test("changing pages can remount the call bar without losing the explicit stream", async ({ page }) => {
  await page.goto("/tests/regression/modern-pip.html");
  const stage = page.locator("[data-stage-tile]");
  await stage.hover();
  await stage.getByRole("button", { name: "Picture in picture", exact: true }).click();
  const player = page.locator("[data-floating-stream]");
  await expect(player.locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  await page.evaluate(() => {
    const fixture = (window as any).modernPipTest;
    fixture.rememberAnotherStream();
    fixture.leave();
    fixture.removeAnchor();
  });
  await expect(page.getByText("Another page")).toBeVisible();
  await expect(player.locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  await page.evaluate(() => (window as any).modernPipTest.restoreAnchor());
  await expect(player.locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  const state = await page.evaluate(() => (window as any).modernPipTest.snapshot());
  expect(state.watched.identity).toBe("target");
  expect(state.actions.filter((action: unknown[]) => action[0] === "subscription")).toEqual([]);
});
