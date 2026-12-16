import { expect, test } from "./test";

const fixture = "/tests/regression/stream-focus.html";
const bar = "[data-call-people]";
const profiles = `${bar} [aria-label$='profile']`;

test("hiding the bottom bar takes its people and waiting shares with it, and it stays hidden after a reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(fixture);
  // First's share is on the stage; your own and Target's wait with you
  await expect(page.locator(profiles)).toHaveCount(3);
  await expect(page.locator(`${bar} [aria-label^='Show ']`)).toHaveCount(2);
  await page.getByRole("button", { name: "Hide bottom bar", exact: true }).click();
  await expect(page.locator(bar)).toHaveCount(0);
  const show = page.getByRole("button", { name: "Show bottom bar", exact: true });
  await expect(show).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(show).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(bar)).toHaveCount(0);
  // with nothing on the stage, the orbit shows everyone
  await page.evaluate(() => (window as any).streamFocusTest.screens(false));
  await expect(page.locator("[data-orbit-person]")).toHaveCount(3);
  await expect(show).toHaveCount(0);
  await page.evaluate(() => (window as any).streamFocusTest.screens(true));
  await expect(page.locator(bar)).toHaveCount(0);
  await show.click();
  await expect(page.locator(profiles)).toHaveCount(3);
});

test("people with a camera on come first in the bar, showing it, and a click shows it large", async ({ page }) => {
  await page.goto(fixture);
  await expect(page.locator(profiles).first()).toHaveAccessibleName("You's profile");
  await page.evaluate(() => (window as any).streamFocusTest.cameras(["first"]));
  const first = page.locator(profiles).first();
  await expect(first).toHaveAccessibleName("First's profile");
  await expect(first.locator("video")).toHaveAttribute("data-video-identity", "first");
  await expect(page.locator(`${profiles} video`)).toHaveCount(1);
  // a share waiting with its sharer doesn't take the place of their camera
  await page.evaluate(() => (window as any).streamFocusTest.cameras(["first", "target"]));
  await expect(page.locator(profiles).nth(1).locator("video")).toHaveAttribute("data-video-identity", "target");
  await expect(page.getByRole("button", { name: "Show Target's stream", exact: true })).toBeVisible();

  await first.click();
  const camera = page.getByRole("group", { name: "First's camera", exact: true });
  await expect(camera.locator("video")).toHaveAttribute("data-video-identity", "first");
  await camera.getByRole("button", { name: "Back to the bottom bar", exact: true }).click();
  await expect(camera).toHaveCount(0);
});

test("a hidden bottom bar stays hidden when a remote stream leaves for PiP and returns", async ({ page }) => {
  await page.goto(fixture);
  await page.getByRole("button", { name: "Hide bottom bar", exact: true }).click();
  await page.evaluate(() => (window as any).streamFocusTest.request());
  await expect(page.getByRole("group", { name: "Target's stream", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).streamFocusTest.leave());
  const pip = page.locator("[data-floating-stream]");
  await expect(pip.locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  await pip.getByRole("button", { name: "Back to the stream", exact: true }).click();
  await expect(page.getByRole("group", { name: "Target's stream", exact: true })).toBeVisible();
  await expect(page.locator(bar)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show bottom bar", exact: true })).toBeVisible();
});
