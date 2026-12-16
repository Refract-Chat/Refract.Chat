import { expect, test, type Page } from "./test";
import { installPausedClock } from "./clock";

async function floatingBeam(page: Page) {
  await installPausedClock(page);
  await page.goto("/tests/regression/beam.html");
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
  await page.clock.runFor(1600);
  await expect(page.getByRole("button", { name: "Say hello to Beam" })).toBeVisible();
}

async function dragBeam(page: Page, dx: number, dy: number) {
  const character = (await page.getByRole("button", { name: "Say hello to Beam" }).boundingBox())!;
  const start = { x: character.x + character.width / 2, y: character.y + character.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 8 });
  await page.mouse.up();
}

test("floating Beam drags away from activities, remembers placement and still responds to clicks", async ({ page }) => {
  await floatingBeam(page);
  const dock = page.locator(".beam-dock");
  const character = page.getByRole("button", { name: "Say hello to Beam" });
  const initial = (await dock.boundingBox())!;
  await dragBeam(page, -320, -180);
  const moved = (await dock.boundingBox())!;
  expect(moved.x).toBeCloseTo(initial.x - 320, 0);
  expect(moved.y).toBeCloseTo(initial.y - 180, 0);
  await expect(character).toHaveAttribute("data-poked", "false");
  await expect(dock).toHaveAttribute("data-dragging", "false");
  await expect(character).toHaveAttribute("title", /Drag to move/);
  await character.click();
  await expect(character).toHaveAttribute("data-poked", "true");

  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(true));
  await expect(dock).toHaveAttribute("data-floating", "false");
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
  expect((await dock.boundingBox())!.x).toBeCloseTo(moved.x, 0);

  await page.reload();
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
  await page.clock.runFor(1600);
  const restored = (await dock.boundingBox())!;
  expect(restored.x).toBeCloseTo(moved.x, 0);
  expect(restored.y).toBeCloseTo(moved.y, 0);
  await page.getByRole("button", { name: "Dismiss Beam for 30 minutes" }).click();
  await expect(dock).toHaveCount(0);
});

test("floating Beam stays reachable after resizing, compacting and dragging past the edges", async ({ page }) => {
  await floatingBeam(page);
  await dragBeam(page, -3000, -3000);
  const dock = page.locator(".beam-dock");
  const topLeft = (await dock.boundingBox())!;
  expect(topLeft.x).toBeCloseTo(0, 0);
  expect(topLeft.y).toBeCloseTo(0, 0);
  await dragBeam(page, 3000, 3000);
  await page.setViewportSize({ width: 600, height: 500 });
  await expect(dock).toHaveAttribute("data-compact", "false");
  await expect(dock).toBeVisible();
  await page.clock.runFor(61_000);
  await expect(dock).toHaveAttribute("data-compact", "true");
  const compact = (await dock.boundingBox())!;
  expect(compact.x).toBeGreaterThanOrEqual(0);
  expect(compact.y).toBeGreaterThanOrEqual(0);
  expect(compact.x + compact.width).toBeLessThanOrEqual(601);
  expect(compact.y + compact.height).toBeLessThanOrEqual(501);
  await expect(page.getByRole("button", { name: "Dismiss Beam for 30 minutes" })).toBeVisible();
});

test("floating Beam supports keyboard movement and resetting to his corner", async ({ page }) => {
  await floatingBeam(page);
  const dock = page.locator(".beam-dock");
  const character = page.getByRole("button", { name: "Say hello to Beam" });
  const initial = (await dock.boundingBox())!;
  await character.focus();
  await character.press("ArrowLeft");
  await character.press("Shift+ArrowUp");
  const moved = (await dock.boundingBox())!;
  expect(moved.x).toBeCloseTo(initial.x - 16, 0);
  expect(moved.y).toBeCloseTo(initial.y - 40, 0);
  await character.press("Home");
  const reset = (await dock.boundingBox())!;
  expect(reset.x).toBeCloseTo(initial.x, 0);
  expect(reset.y).toBeCloseTo(initial.y, 0);
  expect(await page.evaluate(() => localStorage.getItem("refract-beam-position"))).toBeNull();
  await character.press("Enter");
  await expect(character).toHaveAttribute("data-poked", "true");
});

test("a moved Beam keeps his center when the original minute ends", async ({ page }) => {
  await floatingBeam(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() =>
    (window as any).beamTest.setWeather({
      weatherCode: 3,
      isDay: true,
      observedAt: Date.now(),
      temperatureC: 18,
      windKmh: 30,
      gustKmh: 40,
      precipitationMm: 0,
      location: "Perth",
    }),
  );
  await dragBeam(page, -320, -180);
  const dock = page.locator(".beam-dock");
  await page.clock.runFor(57_000);
  await expect(dock).toHaveAttribute("data-compact", "false");
  const before = (await dock.locator(".beam-body").boundingBox())!;
  await page.clock.runFor(1600);
  await expect(dock).toHaveAttribute("data-compact", "true");
  await expect
    .poll(async () => {
      const after = (await dock.locator(".beam-body").boundingBox())!;
      return Math.hypot(
        before.x + before.width / 2 - after.x - after.width / 2,
        before.y + before.height / 2 - after.y - after.height / 2,
      );
    })
    .toBeLessThan(3);
});
