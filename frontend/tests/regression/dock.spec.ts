import { expect, test, type Locator, type Page } from "./test";

const dock = (page: Page) => page.getByRole("navigation", { name: "Main navigation", exact: true });
const rightClickDockBackground = async (page: Page) => {
  const box = (await dock(page).boundingBox())!;
  await dock(page).click({ button: "right", position: { x: 3, y: box.height / 2 } });
};
const open = async (page: Page) => {
  await page.goto(`/tests/regression/shell.html?voice&review`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await expect(dock(page)).toBeVisible();
  await dock(page).getByRole("button", { name: "Home", exact: true }).click();
  await expect(dock(page).getByRole("button", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
};

test("the dock starts across the top-left, beside the logo, until it is moved", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tests/regression/shell.html?voice&review&appDockDefault");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await expect(dock(page)).toHaveAttribute("data-docked", "top");
  await expect(dock(page)).toHaveAttribute("data-dock-side", "left");
  await expect(page.locator(".modern-shell")).toHaveAttribute("data-dock-placement", "top");
  await expect(page.locator(".shell-workspace")).toHaveCSS("padding-bottom", "0px");
  const header = (await page.locator(".shell-header").first().boundingBox())!;
  const brand = (await page.locator(".shell-wordmark").boundingBox())!;
  const bounds = (await dock(page).boundingBox())!;
  // right beside the logo, not out at the command
  expect(bounds.x - (brand.x + brand.width)).toBeGreaterThanOrEqual(0);
  expect(bounds.x - (brand.x + brand.width)).toBeLessThan(40);
  expect(bounds.y).toBeGreaterThanOrEqual(header.y);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(header.y + header.height);
});

// focus leaves the dock (the conversation area itself is not focusable)
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
const option = async (page: Page, label: string) => {
  if (label === "Reset position") {
    await option(page, "Unpin dock");
    await dock(page).getByRole("button", { name: "Move navigation dock", exact: true }).press("Home");
  } else {
    const pinned = label !== "Unpin dock";
    if ((await dock(page).getAttribute("data-pinned")) === String(pinned)) return;
    if (!pinned) {
      await rightClickDockBackground(page);
      await expect(page.getByRole("menuitem")).toHaveText(["Undock", "Cancel"]);
      await page.getByRole("menuitem", { name: "Undock", exact: true }).click();
      return;
    }
    await dock(page).hover();
    await dock(page)
      .getByRole("button", {
        name: "Lock navigation dock",
        exact: true,
      })
      .click();
  }
};
const move = async (page: Page, dx: number, dy: number, bottomPreview = false) => {
  const grip = (await dock(page).getByRole("button", { name: "Move navigation dock", exact: true }).boundingBox())!;
  const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  if (bottomPreview) {
    const guide = page.locator("[data-dock-bottom-guide]");
    await expect(guide).toBeVisible();
    await expect(guide).toHaveAttribute("data-active", "true");
    await expect(guide).toHaveCSS("pointer-events", "none");
    expect((await guide.boundingBox())!.width).toBe(page.viewportSize()!.width - 24);
  }
  await page.mouse.up();
  await expect(page.locator("[data-dock-bottom-guide]")).toHaveCount(0);
};
const expectPosition = async (page: Page, x: number, y: number) => {
  await expect
    .poll(async () => {
      const bounds = (await dock(page).boundingBox())!;
      return [Math.round(bounds.x), Math.round(bounds.y)];
    })
    .toEqual([Math.round(x), Math.round(y)]);
};
const expectUsable = async (control: Locator) => {
  await expect(control).toBeVisible();
  await expect(control).toBeInViewport({ ratio: 0.9 });
  // Check that the control can receive a click, allowing the layout to settle.
  // Exact header centring and spacing belong in visual review.
  await control.click({ trial: true });
};
const expectCommandUsable = (page: Page) =>
  expectUsable(page.getByRole("button", { name: "Find a person, channel or server", exact: true }));
// The header re-measures its lanes in resize/ResizeObserver callbacks, which run
// a frame after the viewport changes. Wait for them before reading the grip.
const settled = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const dragToTop = async (page: Page, side: "left" | "right" = "left", laneFraction?: number) => {
  await settled(page);
  const grip = (await dock(page).getByRole("button", { name: "Move navigation dock", exact: true }).boundingBox())!;
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y > 200 ? y - 80 : y + 100, { steps: 4 });
  const area = page.locator(`[data-dock-drop-area="${side}"]`);
  await expect(area).toBeVisible();
  await expect(page.locator(".shell-search")).toHaveCSS("outline-style", "none");
  const bounds = (await area.boundingBox())!;
  expect(bounds.width).toBeGreaterThanOrEqual(36);
  const fraction = laneFraction ?? 0.5;
  await page.mouse.move(bounds.x + 4 + (bounds.width - 8) * fraction, bounds.y + bounds.height / 2, { steps: 8 });
  await expect(dock(page)).toHaveAttribute("data-snap-preview", side);
  await page.mouse.up();
  await expect(dock(page)).toHaveAttribute("data-docked", "top");
  await expect(dock(page)).toHaveAttribute("data-dock-side", side);
  await expectCommandUsable(page);
};

test("Fusion dock unpins, drags, navigates, pins in place and remembers placement", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  await expect(dock(page)).toHaveAttribute("data-pinned", "false");
  await expect(dock(page).locator("button:not([data-dock-control])")).toHaveText([
    "Home",
    "Friends",
    /Sound & Signal$/,
  ]);
  await expect(dock(page).getByRole("button", { name: "Move navigation dock", exact: true })).toBeVisible();
  const initial = (await dock(page).boundingBox())!;
  expect(Math.round(initial.x + initial.width / 2)).toBe(640);
  expect(Math.round(initial.y + initial.height)).toBe(888);
  await option(page, "Unpin dock");
  await expect(dock(page)).toHaveAttribute("data-pinned", "false");
  const start = (await dock(page).boundingBox())!;
  await move(page, -190, -240);
  await expectPosition(page, start.x - 190, start.y - 240);
  await expect(dock(page).getByRole("button", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  const moved = (await dock(page).boundingBox())!;
  await dock(page).getByRole("button", { name: "Friends", exact: true }).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  await expectPosition(page, moved.x, moved.y);
  await page.reload();
  await expect(dock(page)).toHaveAttribute("data-pinned", "false");
  await expectPosition(page, moved.x, moved.y);
  await option(page, "Pin dock");
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
  await expect(dock(page).locator("[data-dock-control]")).toHaveCount(0);
  await expectPosition(page, moved.x, moved.y);
  const pinned = (await dock(page).boundingBox())!;
  // The grip disappears while locked; the background cannot move the dock.
  await page.mouse.move(pinned.x + 3, pinned.y + pinned.height / 2);
  await page.mouse.down();
  await page.mouse.move(pinned.x + 153, pinned.y + pinned.height / 2 - 150, { steps: 6 });
  await page.mouse.up();
  await expectPosition(page, pinned.x, pinned.y);
  await dock(page).focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("End");
  await expectPosition(page, pinned.x, pinned.y);
  await page.reload();
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
  await expectPosition(page, pinned.x, pinned.y);
  await option(page, "Reset position");
  const reset = (await dock(page).boundingBox())!;
  expect(Math.round(reset.x + reset.width / 2)).toBe(640);
  expect(Math.round(reset.y + reset.height)).toBe(888);
});

test("Fusion dock supports keyboard movement, Escape cancel, and viewport clamping", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  const grip = dock(page).getByRole("button", { name: "Move navigation dock", exact: true });
  await grip.focus();
  const before = (await dock(page).boundingBox())!;
  await page.keyboard.press("ArrowLeft");
  await expect(dock(page)).toHaveAttribute("data-docked", "bottom");
  await expect(page.locator(".shell-workspace")).toHaveCSS("padding-bottom", "90px");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(page.locator(".modern-shell")).toHaveAttribute("data-dock-placement", "floating");
  await expectPosition(page, before.x - 10, before.y - 40);
  await page.keyboard.press("Escape");
  await expectPosition(page, before.x, before.y);
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expectPosition(page, before.x, before.y - 40);
  const from = (await grip.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 150, from.y - 180, { steps: 5 });
  await expect(dock(page)).toHaveAttribute("data-dragging", "true");
  await expect(page.locator("[data-dock-bottom-guide]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-dock-bottom-guide]")).toHaveCount(0);
  await page.mouse.up();
  await expectPosition(page, before.x, before.y - 40);
  await move(page, 1800, 0);
  const right = (await dock(page).boundingBox())!;
  expect(Math.round(right.x + right.width)).toBe(1272);
  await page.setViewportSize({ width: 320, height: 568 });
  await expect
    .poll(async () => {
      const fit = (await dock(page).boundingBox())!;
      return fit.x >= 8 && fit.x + fit.width <= 312 && fit.y >= 8 && fit.y + fit.height <= 560;
    })
    .toBe(true);
  await expect(grip).toBeVisible();
  await dock(page).getByRole("button", { name: "Friends", exact: true }).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
});

test("Fusion placement survives settings refresh and reconnect", async ({ page }) => {
  await open(page);
  await option(page, "Unpin dock");
  await move(page, -100, -200);
  const moved = (await dock(page).boundingBox())!;
  await page.evaluate(() => (window as any).shellHarness.refreshSettings());
  await page.evaluate(() => (window as any).shellHarness.reconnect());
  await expect(dock(page).locator("button:not([data-dock-control])")).toHaveText([
    "Home",
    "Friends",
    /Sound & Signal$/,
  ]);
  await expect(dock(page)).toHaveAttribute("data-pinned", "false");
  await expectPosition(page, moved.x, moved.y);
});

test.describe("touch navigation", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    viewport: { width: 390, height: 760 },
  });
  test("Fusion dock accepts touch dragging without selecting a navigation item", async ({ context, page }) => {
    await page.goto("/tests/regression/shell.html?voice&review");
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
    await expect(dock(page)).toBeVisible();
    await expect(dock(page).locator("[data-dock-lock]")).toHaveCSS("opacity", "0.6");
    await expect(dock(page).locator("[data-dock-lock]")).toHaveCSS("pointer-events", "auto");
    await dock(page).getByRole("button", { name: "Home", exact: true }).tap();
    await option(page, "Unpin dock");
    await dock(page).getByRole("button", { name: "Friends", exact: true }).tap();
    await expect(page.locator(".shell-friends-page h1")).toBeVisible();
    await dock(page).getByRole("button", { name: "Home", exact: true }).tap();
    const before = (await dock(page).boundingBox())!;
    const grip = (await dock(page).getByRole("button", { name: "Move navigation dock", exact: true }).boundingBox())!;
    const session = await context.newCDPSession(page);
    const x = grip.x + grip.width / 2,
      y = grip.y + grip.height / 2;
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++) {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y - (180 * step) / 8 }],
      });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expectPosition(page, before.x, before.y - 180);
    await expect(dock(page).getByRole("button", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
    await session.detach();
    // Chromium's low-level injected drag suppresses subsequent synthetic tap
    // clicks even in plain HTML. Touch navigation is checked above; use a real
    // mouse click here to verify the drag leaves ordinary navigation available.
    await dock(page).getByRole("button", { name: "Friends", exact: true }).click();
    await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  });
});

test("Fusion dock snaps beside the command bar, persists, and fits narrow headers", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  // New placements are unlocked and can be dragged without opening any menu.
  await dragToTop(page);
  await expect(dock(page)).toHaveAttribute("data-pinned", "false");
  const expectHeaderPlacement = async () => {
    await expect(dock(page)).toHaveAttribute("data-docked", "top");
    await expect(dock(page)).toHaveAttribute("data-dock-side", "left");
    await expect(dock(page)).toBeInViewport({ ratio: 0.9 });
    await expectUsable(dock(page).getByRole("button", { name: "Friends", exact: true }));
    await expectCommandUsable(page);
  };
  await expectHeaderPlacement();
  await page.reload();
  await expectHeaderPlacement();
  await dock(page).getByRole("button", { name: "Friends", exact: true }).click();
  await expect(page.locator(".shell-friends-page h1")).toBeVisible();
  for (const width of [900, 540, 390, 320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectHeaderPlacement();
  }
  await option(page, "Unpin dock");
  await move(page, 80, 220);
  await expect(dock(page)).not.toHaveAttribute("data-docked", "top");
  await option(page, "Reset position");
  const bottom = (await dock(page).boundingBox())!;
  expect(Math.round(bottom.x + bottom.width / 2)).toBe(720);
  expect(Math.round(bottom.y + bottom.height)).toBe(888);
});

test("Fusion dock snaps by dragging and can cancel a drag out of the header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  await option(page, "Unpin dock");
  const grip = dock(page).getByRole("button", { name: "Move navigation dock", exact: true });
  // Locate the revealed target, cancel, then make one coalesced movement to it.
  const bottomGrip = (await grip.boundingBox())!;
  await page.mouse.move(bottomGrip.x + bottomGrip.width / 2, bottomGrip.y + bottomGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(bottomGrip.x, bottomGrip.y - 80);
  const target = page.locator('[data-dock-drop-area="left"]');
  await expect(target).toBeVisible();
  const targetBounds = (await target.boundingBox())!;
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.mouse.move(bottomGrip.x + bottomGrip.width / 2, bottomGrip.y + bottomGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBounds.x + targetBounds.width / 2, targetBounds.y + targetBounds.height / 2);
  await page.mouse.up();
  await expect(dock(page)).toHaveAttribute("data-docked", "top");
  await expect(dock(page)).toHaveAttribute("data-dock-side", "left");
  await option(page, "Reset position");
  await dragToTop(page);
  const snapped = (await dock(page).boundingBox())!;
  const topGrip = (await grip.boundingBox())!;
  await page.mouse.move(topGrip.x + topGrip.width / 2, topGrip.y + topGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(topGrip.x + 60, topGrip.y + 180, { steps: 8 });
  await expect(dock(page)).toHaveAttribute("data-dragging", "true");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dock(page)).toHaveAttribute("data-docked", "top");
  await expectPosition(page, snapped.x, snapped.y);
  await option(page, "Pin dock");
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(dock(page)).toHaveAttribute("data-docked", "top");
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
});

test("locked Fusion placement stays relative through expansion, shrinking, and reload", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await open(page);
  await option(page, "Unpin dock");
  await move(page, 120, -180);
  await option(page, "Pin dock");
  const initial = (await dock(page).boundingBox())!;
  const relative = {
    x: (initial.x - 8) / (1000 - initial.width - 16),
    y: (initial.y - 8) / (700 - initial.height - 16),
  };
  for (const { width, height } of [
    { width: 1600, height: 1100 },
    { width: 320, height: 568 },
    { width: 1000, height: 700 },
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(async () => {
        const bounds = (await dock(page).boundingBox())!;
        return Math.max(
          Math.abs(bounds.x - 8 - relative.x * (width - bounds.width - 16)),
          Math.abs(bounds.y - 8 - relative.y * (height - bounds.height - 16)),
        );
      })
      .toBeLessThan(1);
  }
  await page.reload();
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
  await expectPosition(page, initial.x, initial.y);
});

test("snapping the Fusion dock repositions the call controls and their stream anchor", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await open(page);
  const callBar = page.getByRole("region", { name: "Persistent call controls", exact: true });
  const original = (await callBar.boundingBox())!;
  await dragToTop(page);
  const snapped = (await callBar.boundingBox())!;
  expect(snapped.y).toBeGreaterThan(original.y);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { callBarAnchor } = (window as any).shellHarness;
        const bar = document.querySelector("[data-floating-call-bar]")!.getBoundingClientRect();
        return Math.abs(callBarAnchor.get().rect.top - bar.top);
      }),
    )
    .toBeLessThan(1);
  await option(page, "Reset position");
  await expect.poll(async () => (await callBar.boundingBox())!.y).toBe(original.y);
});

test("only a bottom-docked menu reserves a bottom bar beneath the conversation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await dock(page).getByRole("button", { name: "Friends", exact: true }).click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  const shell = page.locator(".modern-shell");
  const workspace = page.locator(".shell-workspace");
  const conversation = page.getByRole("region", { name: "Main conversation", exact: true });
  await expect(shell).toHaveAttribute("data-dock-placement", "bottom");
  await expect(workspace).toHaveCSS("padding-bottom", "90px");

  await dragToTop(page);
  await expect(shell).toHaveAttribute("data-dock-placement", "top");
  await expect(workspace).toHaveCSS("padding-bottom", "0px");
  let bounds = (await conversation.boundingBox())!;
  expect(Math.round(bounds.y + bounds.height)).toBe(900);

  await page.getByRole("button", { name: "Collapse channels", exact: true }).click();
  await expect(page.locator(".shell-sidebar-slot")).toHaveCount(0);
  // beside the call panel, at the bottom of the conversation: the window's, or the bottom dock's bar
  const expectCollapsedComposer = async (bottomBar = 0) => {
    await expect(page.locator(".shell-main")).toHaveCSS("padding-bottom", "0px");
    const composer = (await conversation.locator("[data-message-composer]").boundingBox())!;
    const call = (await page.getByRole("region", { name: "Persistent call controls", exact: true }).boundingBox())!;
    expect(Math.round(composer.y + composer.height)).toBe(900 - bottomBar);
    expect(composer.x).toBeGreaterThanOrEqual(call.x + call.width);
    expect(composer.width).toBeGreaterThan(600);
    const messageClearance = await conversation
      .locator("[data-message-scroll]")
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingBottom));
    // the end of the messages stays clear of the panel, less what of it is down beside a bottom dock's bar
    expect(messageClearance).toBeGreaterThanOrEqual(call.height - bottomBar);
  };
  await expectCollapsedComposer();

  await move(page, 120, 250);
  await expect(shell).toHaveAttribute("data-dock-placement", "floating");
  await expect(workspace).toHaveCSS("padding-bottom", "0px");
  bounds = (await conversation.boundingBox())!;
  expect(Math.round(bounds.y + bounds.height)).toBe(900);
  await expectCollapsedComposer();
  await page.reload();
  await expect(shell).toHaveAttribute("data-dock-placement", "floating");
  await expect(workspace).toHaveCSS("padding-bottom", "0px");

  const grip = (await dock(page).getByRole("button", { name: "Move navigation dock", exact: true }).boundingBox())!;
  await move(page, 720 - grip.x - grip.width / 2, 875 - grip.y - grip.height / 2);
  await expect(shell).toHaveAttribute("data-dock-placement", "bottom");
  await expect(workspace).toHaveCSS("padding-bottom", "90px");
  // The reload opened the sidebar again. Collapsed, the bar is still all a bottom dock takes:
  // the composer is not lifted over the call panel as well, but sits beside it.
  await page.getByRole("button", { name: "Collapse channels", exact: true }).click();
  await expect(page.locator(".shell-sidebar-slot")).toHaveCount(0);
  await expectCollapsedComposer(90);
});

test("split side by side, only the pane the call panel is over stops short of it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await dragToTop(page);
  await dock(page).getByRole("button", { name: "Friends", exact: true }).click();
  await page.locator(".shell-friend-list .shell-conversation-row").filter({ hasText: "Alice" }).click();
  await page.getByRole("button", { name: "Split view", exact: true }).click();
  await page.getByRole("dialog", { name: "Open in split view" }).getByRole("button").filter({ hasText: "Bob" }).click();
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  const bottom = async (pane: typeof primary) => {
    const composer = (await pane.locator("[data-message-composer]").boundingBox())!;
    return Math.round(composer.y + composer.height);
  };
  // with the sidebar open the panel is over that, and both conversations run to the bottom
  await expect.poll(() => bottom(secondary)).toBe(900);
  expect(await bottom(primary)).toBe(900);

  await page.getByRole("button", { name: "Collapse channels", exact: true }).click();
  await expect(page.locator(".shell-sidebar-slot")).toHaveCount(0);
  const call = (await page.getByRole("region", { name: "Persistent call controls", exact: true }).boundingBox())!;
  await expect.poll(() => bottom(primary)).toBeLessThan(call.y);
  // the second pane is clear of the panel, so its composer stays at the bottom
  expect((await secondary.boundingBox())!.x).toBeGreaterThan(call.x + call.width);
  expect(await bottom(secondary)).toBe(900);
});

test("the call panel stays opaque over covered content and never passes clicks through", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await dragToTop(page);
  const panel = page.getByRole("region", { name: "Persistent call controls", exact: true });
  const box = (await panel.boundingBox())!;
  // a server card running on beneath the panel, with a channel under it
  await page.locator(".shell-servers-page").evaluate((element, box) => {
    const card = document.createElement("div");
    card.className = "shell-server-card";
    Object.assign(card.style, {
      position: "fixed",
      left: `${box.x + 40}px`,
      top: `${box.y - 120}px`,
      width: "300px",
      height: "220px",
    });
    const channel = document.createElement("button");
    channel.textContent = "text-channel-3";
    Object.assign(channel.style, { position: "absolute", left: "10px", bottom: "20px", height: "120px" });
    channel.addEventListener("click", () => (channel.dataset.clicked = "true"));
    card.append(channel);
    element.append(card);
  }, box);
  const channel = page.getByRole("button", { name: "text-channel-3", exact: true });

  await page.mouse.move(box.x + 120, box.y - 90);
  await expect(panel).toHaveCSS("opacity", "1");
  // The panel's top padding covers the channel too; even gaps between controls
  // must take the click when approached from the overlapping card.
  await page.mouse.click(box.x + 60, box.y + 2);
  await expect(channel).not.toHaveAttribute("data-clicked");
});

test("the bottom dock slides horizontally, keeps its position on reload, and clears the call panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page);
  const initial = (await dock(page).boundingBox())!;
  await move(page, -450, 0, true);
  await expect(dock(page)).toHaveAttribute("data-docked", "bottom");
  const moved = (await dock(page).boundingBox())!;
  expect(Math.round(moved.x)).toBe(Math.round(initial.x - 450));
  expect(Math.round(moved.y + moved.height)).toBe(948);
  await expect(page.locator(".modern-shell")).toHaveAttribute("data-dock-placement", "bottom");
  await expect(page.locator(".shell-workspace")).toHaveCSS("padding-bottom", "90px");
  const call = (await page.getByRole("region", { name: "Persistent call controls", exact: true }).boundingBox())!;
  expect(call.y + call.height).toBeLessThanOrEqual(moved.y);
  await page.reload();
  await expectPosition(page, moved.x, moved.y);
  await expectCommandUsable(page);
  await move(page, 500, 0);
  await expect(dock(page)).toHaveAttribute("data-docked", "bottom");
  await expectPosition(page, moved.x + 500, moved.y);
});

test("locking removes both controls and the context menu restores them in place", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page);
  const lock = dock(page).locator("[data-dock-lock]");
  const grip = dock(page).getByRole("button", { name: "Move navigation dock", exact: true });
  await blur(page);
  await page.mouse.move(1100, 300);
  await expect(lock).toHaveCSS("opacity", "0");
  await dock(page).hover();
  await expect(lock).toHaveCSS("opacity", "0.6");
  await lock.hover();
  await expect(lock).toHaveCSS("opacity", "1");
  await lock.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(lock).toBeFocused();
  await expect(lock).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
  await expect(dock(page).locator("[data-dock-grip]")).toHaveCount(0);
  await expect(lock).toHaveCount(0);
  await expect(dock(page).getByRole("button")).toHaveText(["Home", "Friends", /Sound & Signal$/]);
  const locked = (await dock(page).boundingBox())!;
  const first = (await dock(page).getByRole("button").first().boundingBox())!;
  const last = (await dock(page).getByRole("button").last().boundingBox())!;
  expect(Math.abs(first.x - locked.x - (locked.x + locked.width - last.x - last.width))).toBeLessThan(1);
  await page.mouse.move(locked.x + 3, locked.y + locked.height / 2);
  await page.mouse.down();
  await page.mouse.move(locked.x + 153, locked.y + locked.height / 2 - 160, { steps: 8 });
  await page.mouse.up();
  await dock(page).focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("End");
  await page.mouse.dblclick(locked.x + 3, locked.y + locked.height / 2);
  await expectPosition(page, locked.x, locked.y);
  await expect(page.locator("[data-dock-drop-area]")).toHaveCount(0);
  await rightClickDockBackground(page);
  await expect(page.getByRole("menuitem")).toHaveText(["Undock", "Cancel"]);
  await page.getByRole("menuitem", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
  await expectPosition(page, locked.x, locked.y);
  await dock(page).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem")).toHaveText(["Undock", "Cancel"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(dock(page)).toBeFocused();
  await expect(dock(page)).toHaveAttribute("data-pinned", "true");
  await expectPosition(page, locked.x, locked.y);
  await page.keyboard.press("ContextMenu");
  await expect(page.getByRole("menuitem")).toHaveText(["Undock", "Cancel"]);
  await page.getByRole("menuitem", { name: "Undock", exact: true }).click();
  await expect(dock(page)).toHaveAttribute("data-pinned", "false");
  await expect(dock(page)).toHaveAttribute("data-docked", "bottom");
  await expect(dock(page).locator("[data-dock-control]")).toHaveCount(2);
  await expect(grip).toHaveAttribute("aria-disabled", "false");
  await expect(grip).toBeVisible();
  const unlocked = (await dock(page).boundingBox())!;
  expect(unlocked.x + unlocked.width / 2).toBe(locked.x + locked.width / 2);
  expect(unlocked.y).toBe(locked.y);
  await move(page, 120, -180);
  await expectPosition(page, unlocked.x + 120, unlocked.y - 180);
});

test("overshooting a lane onto the logo or the account actions docks at that end of it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  await dragToTop(page, "left", 0.5);
  const relativeLeft = async () => {
    const side = await dock(page).getAttribute("data-dock-side");
    const lane = (await page.locator(`[data-fusion-dock-slot="${side}"]`).boundingBox())!;
    const menu = (await dock(page).boundingBox())!;
    return (menu.x - lane.x) / Math.max(1, lane.width - menu.width);
  };
  const logo = (await page.locator(".shell-brand-icon").boundingBox())!;
  const profile = (await page.locator(".shell-header-actions").boundingBox())!;
  for (const [x, side, end] of [
    [logo.x + logo.width / 2, "left", 0],
    [profile.x + profile.width - 10, "right", 1],
  ] as const) {
    const grip = (await dock(page).getByRole("button", { name: "Move navigation dock", exact: true }).boundingBox())!;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(grip.x + grip.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 12 });
    await expect(dock(page)).toHaveAttribute("data-snap-preview", side);
    await page.mouse.up();
    await expect(dock(page)).toHaveAttribute("data-docked", "top");
    await expect(dock(page)).toHaveAttribute("data-dock-side", side);
    await expect.poll(relativeLeft).toBeCloseTo(end, 2);
    await expectCommandUsable(page);
  }
});
