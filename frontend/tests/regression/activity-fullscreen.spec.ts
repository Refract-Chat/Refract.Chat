import { expect, test, type Page } from "./test";

const activityPage = `<!doctype html><html><body style="background:#123;color:#fff">
<button id="fullscreen">Full screen</button>
<button id="keep">Keep full screen</button>
<button id="ready">Refresh host state</button>
<script>
const protocol = "refract-activity/1";
let on = false;
const button = document.getElementById("fullscreen");
const send = (message) => parent.postMessage({ protocol, ...message }, "*");
addEventListener("message", (event) => {
  if (event.source !== parent || event.data?.protocol !== protocol || event.data.type !== "fullscreen") return;
  on = event.data.on;
  button.textContent = on ? "Exit full screen" : "Full screen";
});
button.onclick = () => send({ type: "fullscreen", on: !on });
document.getElementById("keep").onclick = () => send({ type: "fullscreen", on: true });
document.getElementById("ready").onclick = () => {
  on = false;
  button.textContent = "Waiting for host";
  send({ type: "ready" });
};
send({ type: "ready" });
</script></body></html>`;

async function openActivity(page: Page, participantIds = [1]) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://fullscreen.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: activityPage }),
  );
  await page.goto("/tests/regression/shell.html?voice&review&voiceSidebar");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await page
    .getByRole("complementary", { name: "Channels", exact: true })
    .locator("button.shell-channel")
    .filter({ hasText: "The sofa" })
    .click();
  await page.evaluate((participantIds) => {
    (window as any).shellHarness.stream.screens(false);
    (window as any).shellHarness.announceActivity({
      id: "fullscreen-session",
      channelId: 11,
      activity: { id: 1, name: "Fullscreen", url: "https://fullscreen.example.test/play" },
      startedBy: participantIds[0],
      startedAt: 0,
      participantIds,
    });
  }, participantIds);
  return errors;
}

const tile = (page: Page) => page.getByRole("group", { name: "Fullscreen activity", exact: true });
const inStageFullscreen = (page: Page) =>
  page.evaluate(() => document.fullscreenElement?.matches("[data-call-stage]") ?? false);

test("activity header and page share fullscreen state, including repeated requests and browser exits", async ({
  page,
}) => {
  const errors = await openActivity(page);
  const activity = page.frameLocator("iframe[data-activity-frame]");
  const enter = activity.getByRole("button", { name: "Full screen", exact: true });
  const exit = activity.getByRole("button", { name: "Exit full screen", exact: true });
  await expect(enter).toBeVisible();

  await tile(page).getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => inStageFullscreen(page)).toBe(true);
  await expect(exit).toBeVisible();
  await expect(tile(page).locator("[data-tile-bar]")).toBeHidden();
  await exit.click();
  await expect.poll(() => inStageFullscreen(page)).toBe(false);
  await expect(tile(page).getByRole("button", { name: "Full screen", exact: true })).toBeVisible();

  await enter.click();
  await expect.poll(() => inStageFullscreen(page)).toBe(true);
  await expect(exit).toBeVisible();
  await activity.getByRole("button", { name: "Keep full screen", exact: true }).click();
  await activity.getByRole("button", { name: "Refresh host state", exact: true }).click();
  await expect(exit).toBeVisible();
  expect(await inStageFullscreen(page)).toBe(true);

  // The same fullscreenchange event as Escape updates both sets of controls.
  await page.evaluate(() => document.exitFullscreen());
  await expect(enter).toBeVisible();
  await expect(tile(page).getByRole("button", { name: "Full screen", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const barHidden of [false, true]) {
  for (const fallback of [false, true]) {
    test(`activity fullscreen removes Refract overlays and restores the layout (hidden=${barHidden}, fallback=${fallback})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      if (fallback)
        await page.addInitScript(() => {
          Object.defineProperty(Element.prototype, "moveBefore", { value: undefined, configurable: true });
        });
      const errors = await openActivity(page);
      const frame = page.locator("iframe[data-activity-frame]");
      const activity = page.frameLocator("iframe[data-activity-frame]");
      await expect(activity.getByRole("button", { name: "Full screen", exact: true })).toBeVisible();
      await frame.evaluate((node) => {
        (window as any).originalActivityFrame = node;
      });
      if (barHidden) {
        await page.getByRole("button", { name: "Hide bottom bar", exact: true }).click();
        await activity.getByRole("button", { name: "Full screen", exact: true }).click();
      } else {
        await tile(page).getByRole("button", { name: "Full screen", exact: true }).click();
      }
      await expect.poll(() => inStageFullscreen(page)).toBe(true);
      await expect(tile(page).locator("[data-tile-bar]")).toBeHidden();
      await expect(page.locator("[data-call-people]")).toHaveCount(0);
      await expect(page.locator("[data-floating-call-bar]")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Show bottom bar", exact: true })).toHaveCount(0);
      await expect(page.locator("[data-activity-overlay]").getByRole("button")).toHaveCount(0);
      await expect
        .poll(async () => {
          const box = (await frame.boundingBox())!;
          return [box.x, box.y, box.width, box.height].map(Math.round);
        })
        .toEqual([0, 0, 1280, 720]);
      if (fallback) await page.evaluate(() => document.exitFullscreen());
      else await activity.getByRole("button", { name: "Exit full screen", exact: true }).click();
      await expect.poll(() => inStageFullscreen(page)).toBe(false);
      await expect(tile(page).locator("[data-tile-bar]")).toBeVisible();
      await expect(page.locator("[data-floating-call-bar]")).toBeVisible();
      if (barHidden) {
        await expect(page.getByRole("button", { name: "Show bottom bar", exact: true })).toBeVisible();
      } else {
        await expect(page.locator("[data-call-people]")).toBeVisible();
      }
      expect(await frame.evaluate((node) => node === (window as any).originalActivityFrame)).toBe(true);
      expect(errors).toEqual([]);
    });
  }
}

test("an activity invitation can use the same fullscreen control before joining", async ({ page }) => {
  const errors = await openActivity(page, [2]);
  await expect(tile(page).getByRole("button", { name: "Join", exact: true })).toBeVisible();
  await expect(page.locator("iframe[data-activity-frame]")).toHaveCount(0);
  await tile(page).getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => inStageFullscreen(page)).toBe(true);
  await expect(tile(page).getByRole("button", { name: "Join", exact: true })).toBeVisible();
  await tile(page).getByRole("button", { name: "Exit full screen", exact: true }).click();
  await expect.poll(() => inStageFullscreen(page)).toBe(false);
  expect(errors).toEqual([]);
});
