import { expect, test, type Page } from "./test";

const fixture = "/tests/regression/stream-focus.html";
const state = async (page: Page) => JSON.parse((await page.getByTestId("state").textContent())!);
/** a share on the stage */
const stage = (page: Page, name?: string) =>
  name ? page.getByRole("group", { name: `${name}'s stream`, exact: true }) : page.locator("[data-stage-tile]");
const video = (page: Page, name: string) => stage(page, name).locator("[data-video-identity]");
/** a share waiting among the people, in its sharer's place */
const waiting = (page: Page, name: string) => page.getByRole("button", { name: `Show ${name}'s stream`, exact: true });
const watched = (page: Page) => page.evaluate(() => (window as any).streamFocusTest.watched());
const request = async (page: Page, channelId = 11) =>
  page.evaluate((channelId) => (window as any).streamFocusTest.request(channelId), channelId);
/** what was done to someone's share and its sound: [source, subscribed] */
const subscriptions = async (page: Page, identity: string) =>
  (await state(page)).actions
    .filter((action: unknown[]) => action[0] === "subscription" && action[1] === identity)
    .map((action: unknown[]) => [action[2], action[3]]);
const stopWatching = (page: Page, name: string) =>
  stage(page, name).getByRole("button", { name: "Stop watching stream", exact: true }).click();
const unwatched = [
  ["screen_share", false],
  ["screen_share_audio", false],
];
const rewatched = [
  ["screen_share", true],
  ["screen_share_audio", true],
];
const backToOrbit = (page: Page) => page.getByRole("button", { name: "Back to orbit", exact: true }).click();
const expectOrbit = async (page: Page) => {
  await expect(page.locator("[data-stage-layout]")).toHaveAttribute("data-stage-layout", "orbit");
  await expect(page.locator(".modern-voice-orbit")).toBeVisible();
  await expect(page.locator("[data-orbit-person]")).toHaveCount(3);
  await expect(page.locator("[data-stage-source='screen']:visible")).toHaveCount(0);
  await expect(page.locator("[data-call-people]")).toHaveCount(0);
};

test("orbit lives in the channel header and each tile owns its fullscreen control", async ({ page }) => {
  await page.goto(fixture);
  const header = page.locator("[data-channel-header]");
  const orbit = header.getByRole("button", { name: "Back to orbit", exact: true });
  await expect(orbit).toBeVisible();
  await expect(orbit).toHaveAttribute("title", "Back to orbit");
  await expect(orbit).toHaveText("");
  await expect(header.getByRole("button")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Full screen", exact: true })).toHaveCount(1);
  await expect(header.getByRole("button", { name: "Full screen", exact: true })).toHaveCount(0);
  const hide = (await page.getByRole("button", { name: "Hide bottom bar", exact: true }).boundingBox())!;
  const people = (await page.locator("[data-call-people]").boundingBox())!;
  expect(people.y - (hide.y + hide.height)).toBeGreaterThanOrEqual(7);

  await orbit.click();
  await expectOrbit(page);
  await expect(orbit).toHaveCount(0);
  await waiting(page, "First").click();
  await expect(orbit).toBeVisible();

  // With one stream, returning to orbit no longer needs an extra toolbar row.
  await page.evaluate(() => {
    (window as any).streamFocusTest.only(["first"]);
    (window as any).streamFocusTest.arrive();
  });
  await expect(page.locator("[data-call-stage]").getByRole("toolbar", { name: "Stage layout" })).toHaveCount(0);
  await expect(orbit).toBeVisible();
});

test("fullscreen remains escapable after stopping a stream or returning to orbit", async ({ page }) => {
  await page.goto(fixture);
  const fullscreen = () => page.evaluate(() => !!document.fullscreenElement?.hasAttribute("data-call-stage"));
  await stage(page, "First").getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(fullscreen).toBe(true);
  await stopWatching(page, "First");
  await expect(stage(page, "First").getByRole("button", { name: "Watch stream", exact: true })).toBeVisible();
  await stage(page, "First").getByRole("button", { name: "Exit full screen", exact: true }).click();
  await expect.poll(fullscreen).toBe(false);

  await stage(page, "First").getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(fullscreen).toBe(true);
  await backToOrbit(page);
  await expectOrbit(page);
  await page.getByRole("button", { name: "Exit full screen", exact: true }).click();
  await expect.poll(fullscreen).toBe(false);
});

test("only the first stream is watched until another is picked, and a request shows its share", async ({ page }) => {
  await page.goto(fixture);
  // the first stream on the stage; your own preview and the next share wait among the people
  await expect(stage(page)).toHaveCount(1);
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
  await expect(waiting(page, "You").locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "local");
  await expect(waiting(page, "Target")).toContainText("Watch");
  await expect(waiting(page, "Target").locator("video")).toHaveCount(0);
  expect(await subscriptions(page, "target")).toEqual(unwatched);
  expect(await subscriptions(page, "first")).toEqual([]);
  expect((await watched(page)).identity).toBe("first");

  // asked for by name, it is watched as well and takes the stage
  await request(page);
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await expect(stage(page)).toHaveCount(1);
  await expect(waiting(page, "First").locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "first");
  expect(await subscriptions(page, "target")).toEqual([...unwatched, ...rewatched]);
  expect((await watched(page)).identity).toBe("target");
  expect((await state(page)).requestedStream).toBeNull();
});

test("request waits for the selected share publication to arrive", async ({ page }) => {
  await page.goto(`${fixture}?deferred`);
  await request(page);
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
  expect((await state(page)).requestedStream?.identity).toBe("target");
  await page.evaluate(() => (window as any).streamFocusTest.arrive());
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  expect((await state(page)).requestedStream).toBeNull();
});

test("request does not select the target in another channel", async ({ page }) => {
  await page.goto(fixture);
  await request(page, 22);
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
  await expect(waiting(page, "Target").locator("video")).toHaveCount(0);
  expect((await state(page)).requestedStream?.channelId).toBe(22);
  await page.evaluate(() => (window as any).streamFocusTest.connect(22));
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
});

test("compact call leaves its target pending for the expanded stage", async ({ page }) => {
  await page.goto(`${fixture}?compact`);
  await request(page);
  await expect(stage(page)).toHaveCount(0);
  expect((await state(page)).requestedStream?.identity).toBe("target");
  await page.evaluate(() => (window as any).streamFocusTest.expand());
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
});

test("stopping watching leaves a card that stays stopped, and picking it resumes its video and audio", async ({
  page,
}) => {
  await page.goto(fixture);
  await request(page);
  await stopWatching(page, "Target");
  // still there to pick again, but no longer received
  await expect(video(page, "Target")).toHaveCount(0);
  await expect(stage(page, "Target").getByRole("button", { name: "Watch stream", exact: true })).toBeVisible();
  expect(await subscriptions(page, "target")).toEqual([...unwatched, ...rewatched, ...unwatched]);

  // the first stream stopped too: nothing is watched again without being asked
  await waiting(page, "First").click();
  await stopWatching(page, "First");
  await expect(video(page, "First")).toHaveCount(0);
  await page.evaluate(() => (window as any).streamFocusTest.arrive());
  await expect(page.locator("[data-video-identity]")).toHaveCount(1);

  // asked for by name, or picked, it plays again
  await request(page);
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  expect(await subscriptions(page, "target")).toEqual([...unwatched, ...rewatched, ...unwatched, ...rewatched]);
  await waiting(page, "First").click();
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
});

test("each share gets a place as sharing starts, waiting to be picked while another is watched", async ({ page }) => {
  await page.goto(`${fixture}?deferred`);
  await expect(waiting(page, "Target")).toHaveCount(0);
  await page.evaluate(() => (window as any).streamFocusTest.arrive());
  await expect(waiting(page, "Target")).toContainText("Watch");
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
});

test("a stopped single stream can return to orbit and reopen with the bottom bar hidden on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture);
  await page.evaluate(() => {
    (window as any).streamFocusTest.only(["first"]);
    (window as any).streamFocusTest.arrive();
  });
  await expect(stage(page)).toHaveCount(1);
  await stopWatching(page, "First");
  await expect(stage(page, "First").getByRole("button", { name: "Watch stream", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Hide bottom bar", exact: true }).click();

  await backToOrbit(page);
  await expectOrbit(page);
  expect(await subscriptions(page, "first")).toEqual(unwatched);
  expect(await watched(page)).toBeNull();
  await expect(page.locator("[data-floating-stream]")).toHaveCount(0);

  await waiting(page, "First").click();
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
  await expect(page.locator("[data-orbit-person]")).toHaveCount(0);
  expect(await subscriptions(page, "first")).toEqual([...unwatched, ...rewatched]);
  await expect(page.getByRole("button", { name: "Show bottom bar", exact: true })).toBeVisible();
});

test("orbit stops remote playback and stays selected when another stream arrives", async ({ page }) => {
  await page.goto(`${fixture}?deferred`);
  await expect(video(page, "First")).toHaveAttribute("data-video-identity", "first");
  await backToOrbit(page);
  await expectOrbit(page);
  expect(await subscriptions(page, "first")).toEqual(unwatched);
  expect(await watched(page)).toBeNull();
  await expect(page.locator("[data-floating-stream]")).toHaveCount(0);

  await page.evaluate(() => (window as any).streamFocusTest.arrive());
  await expect(waiting(page, "Target")).toBeVisible();
  await expectOrbit(page);
  expect(await subscriptions(page, "target")).toEqual(unwatched);
  await expect(page.locator("[data-video-identity]")).toHaveCount(0);

  await waiting(page, "Target").click();
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  expect(await subscriptions(page, "target")).toEqual([...unwatched, ...rewatched]);
  expect(await subscriptions(page, "first")).toEqual(unwatched);
  await backToOrbit(page);
  await expectOrbit(page);
  expect(await subscriptions(page, "target")).toEqual([...unwatched, ...rewatched, ...unwatched]);
  await page.evaluate(() => (window as any).streamFocusTest.leave());
  await expect(page.getByText("Another channel")).toBeVisible();
  await expect(page.locator("[data-floating-stream]")).toHaveCount(0);
});

test("an explicit stream request or a camera click brings media back from orbit", async ({ page }) => {
  await page.goto(fixture);
  await backToOrbit(page);
  await expectOrbit(page);
  await request(page);
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await expect(page.locator("[data-orbit-person]")).toHaveCount(0);
  expect((await state(page)).requestedStream).toBeNull();
  expect(await subscriptions(page, "first")).toEqual(unwatched);

  await backToOrbit(page);
  await page.evaluate(() => (window as any).streamFocusTest.cameras(["target"]));
  await expectOrbit(page);
  const person = page.locator('[data-orbit-person][aria-label^="Target,"]');
  await expect(person.locator("video")).toHaveAttribute("data-video-identity", "target");
  await person.click();
  await expect(page.getByRole("group", { name: "Target's camera", exact: true })).toBeVisible();
  await expect(page.locator("[data-orbit-person]")).toHaveCount(0);
  expect(
    (await state(page)).actions.filter((action: unknown[]) => action[0] === "subscription" && action[2] === "camera"),
  ).toEqual([]);
});

test("returning to orbit hides your preview while your outgoing stream keeps running", async ({ page }) => {
  await page.goto(`${fixture}?host`);
  await waiting(page, "You").click();
  await expect(video(page, "You")).toHaveAttribute("data-video-identity", "local");
  await backToOrbit(page);
  await expectOrbit(page);
  expect((await state(page)).isScreenSharing).toBe(true);
  expect(await subscriptions(page, "local")).toEqual([]);
  expect((await state(page)).actions.filter((action: unknown[]) => action[0] === "local-share")).toEqual([]);
  await expect(page.locator("[data-floating-stream]")).toHaveCount(0);

  await waiting(page, "You").click();
  await expect(video(page, "You")).toHaveAttribute("data-video-identity", "local");
  expect((await state(page)).isScreenSharing).toBe(true);
  expect(await subscriptions(page, "first")).toEqual(unwatched);
});

test("a share is picked from among the people, and Tiles lays every share out alike", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(fixture);
  const layout = page.locator("[data-stage-layout]");
  await expect(layout).toHaveAttribute("data-stage-layout", "focus");

  await waiting(page, "Target").click();
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await expect(stage(page)).toHaveCount(1);
  await expect.poll(() => watched(page).then((stream) => stream?.identity)).toBe("target");
  // fitted to the picture beneath its title bar: inside the stage, the picture 16:9
  await expect
    .poll(async () => {
      const area = (await layout.boundingBox())!;
      const big = (await stage(page, "Target").boundingBox())!;
      const bar = (await stage(page, "Target").getByRole("toolbar").boundingBox())!;
      const picture = (await video(page, "Target").boundingBox())!;
      return {
        fitsWidth: big.width <= area.width + 1,
        fitsHeight: big.height <= area.height + 1,
        aspectRatio: Math.abs(big.width / (big.height - 36) - 16 / 9) < 0.05,
        controlsAbovePicture: bar.y + bar.height <= picture.y + 1,
      };
    })
    .toEqual({ fitsWidth: true, fitsHeight: true, aspectRatio: true, controlsAbovePicture: true });

  const toolbar = page.getByRole("toolbar", { name: "Stage layout" });
  await toolbar.getByRole("button", { name: "Tiles" }).click();
  await expect(layout).toHaveAttribute("data-stage-layout", "tiles");
  await expect(stage(page)).toHaveCount(3);
  await expect(waiting(page, "First")).toHaveCount(0);
  // all one size, as large as the stage allows
  await expect
    .poll(async () => {
      const sizes = await stage(page).evaluateAll((tiles) =>
        tiles.map((tile) => `${Math.round(tile.clientWidth)}x${Math.round(tile.clientHeight)}`),
      );
      return new Set(sizes).size;
    })
    .toBe(1);

  // a click, or Enter, shows one alone
  await stage(page, "You").focus();
  await page.keyboard.press("Enter");
  await expect(layout).toHaveAttribute("data-stage-layout", "focus");
  await expect(stage(page)).toHaveCount(1);
  await expect(stage(page, "You")).toBeVisible();
  await toolbar.getByRole("button", { name: "Tiles" }).click();
  await video(page, "Target").evaluate((node) => {
    (window as any).targetVideo = node;
  });
  await stage(page, "Target").locator("video").click();
  await expect(stage(page)).toHaveCount(1);
  // moved between layouts, never mounted again
  expect(await video(page, "Target").evaluate((node) => node === (window as any).targetVideo)).toBe(true);
});

test("full screen takes the whole stage, so another share can be picked there", async ({ page }) => {
  await page.goto(fixture);
  await stage(page, "First").getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.hasAttribute("data-call-stage"))).toBe(true);
  await waiting(page, "Target").click();
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  expect(await page.evaluate(() => document.fullscreenElement?.hasAttribute("data-call-stage"))).toBe(true);
  await stage(page, "Target").getByRole("button", { name: "Exit full screen", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
});

test("full screen with the bottom bar hidden shows only the share and restores controls on exit", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(fixture);
  const fullscreen = () => page.evaluate(() => !!document.fullscreenElement?.hasAttribute("data-call-stage"));
  await stage(page, "First").getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(fullscreen).toBe(true);
  await page.getByRole("button", { name: "Hide bottom bar", exact: true }).click();
  // nothing but the share: no bottom bar, no layout buttons, no title bar
  await expect(page.locator("[data-call-people]")).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Stage layout" })).toHaveCount(0);
  await expect(stage(page, "First").locator("[data-tile-bar]")).toBeHidden();
  await expect
    .poll(async () => {
      const tile = (await stage(page, "First").boundingBox())!;
      return [tile.x, tile.y, tile.width, tile.height].map(Math.round);
    })
    .toEqual([0, 0, 1280, 720]);

  await expect(page.getByRole("button", { name: "Show bottom bar", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back to orbit", exact: true })).toHaveCount(0);
  // Native Escape/browser exit remains available without a permanent overlay.
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(fullscreen).toBe(false);
  await expect(page.getByRole("button", { name: "Show bottom bar", exact: true })).toBeVisible();
  // out of full screen, the stage keeps its own controls with the bar hidden
  await expect(page.getByRole("toolbar", { name: "Stage layout" })).toBeVisible();
  await expect(stage(page, "First").locator("[data-tile-bar]")).toBeVisible();
});

const player = (page: Page) => page.locator("[data-floating-stream]");
const fixtureControl = async (page: Page, action: "leave" | "back" | "collapse") =>
  page.evaluate((action) => (window as any).streamFocusTest[action](), action);

test("leaving the call's page keeps the watched stream in a floating player, which goes back to it", async ({
  page,
}) => {
  await page.goto(fixture);
  await request(page);
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await expect(player(page)).toHaveCount(0);

  await fixtureControl(page, "leave");
  await expect(player(page).locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
  await expect(player(page)).toHaveAccessibleName(/^Target's stream, picture in picture/);

  await player(page).getByRole("button", { name: "Back to the stream", exact: true }).click();
  // the stage shows the same share again, not whichever it would pick first
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await expect(stage(page)).toHaveCount(1);
  await expect(player(page)).toHaveCount(0);
  expect((await state(page)).actions).toContainEqual(["open", 11]);
});

test("coming back to the call another way keeps the floating player's stream on the stage", async ({ page }) => {
  await page.goto(fixture);
  await request(page);
  await fixtureControl(page, "leave");
  await expect(player(page)).toBeVisible();

  await fixtureControl(page, "back");
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await expect(stage(page)).toHaveCount(1);
  await expect(player(page)).toHaveCount(0);
  expect((await state(page)).actions).not.toContainEqual(["open", 11]);
});

test("the floating player drags within the window, remembers where it was, and can stop watching", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto(fixture);
  await request(page);
  await fixtureControl(page, "leave");
  const start = (await player(page).boundingBox())!;
  // it starts in the bottom right corner, above where the composer is
  expect(Math.round(1000 - start.x - start.width)).toBe(16);
  expect(Math.round(700 - start.y - start.height)).toBe(96);

  const centre = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x - 150, centre.y - 100, { steps: 5 });
  await page.mouse.up();
  const moved = (await player(page).boundingBox())!;
  expect(Math.round(moved.x)).toBe(Math.round(start.x - 150));
  expect(Math.round(moved.y)).toBe(Math.round(start.y - 100));

  // dragged past the top left corner, it stops at the margin
  await page.mouse.move(moved.x + 20, moved.y + 20);
  await page.mouse.down();
  await page.mouse.move(-500, -500, { steps: 5 });
  await page.mouse.up();
  const cornered = (await player(page).boundingBox())!;
  expect(Math.round(cornered.x)).toBe(16);
  expect(Math.round(cornered.y)).toBe(16);

  // arrow keys move it too
  await player(page).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  const nudged = (await player(page).boundingBox())!;
  expect(Math.round(nudged.x)).toBe(32);
  expect(Math.round(nudged.y)).toBe(80);

  await page.reload();
  await request(page);
  await fixtureControl(page, "leave");
  const remembered = (await player(page).boundingBox())!;
  expect(Math.round(remembered.x)).toBe(32);
  expect(Math.round(remembered.y)).toBe(80);

  await player(page).getByRole("button", { name: "Stop watching stream", exact: true }).click();
  await expect(player(page)).toHaveCount(0);
  expect(await subscriptions(page, "target")).toEqual([...unwatched, ...rewatched, ...unwatched]);
});

test("no floating player for your own share or a stream you stopped watching; a collapsed call floats it", async ({
  page,
}) => {
  // only your own share is left watched once the first stream is stopped
  await page.goto(fixture);
  await stopWatching(page, "First");
  await fixtureControl(page, "leave");
  await expect(page.getByText("Another channel")).toBeVisible();
  await expect(player(page)).toHaveCount(0);

  await page.goto(fixture);
  await request(page);
  await stopWatching(page, "Target");
  await waiting(page, "First").click();
  await stopWatching(page, "First");
  await fixtureControl(page, "leave");
  await expect(page.getByText("Another channel")).toBeVisible();
  await expect(player(page)).toHaveCount(0);

  // collapsed above a conversation, the call is its people; the stream being watched floats
  await page.goto(fixture);
  await request(page);
  await expect(video(page, "Target")).toHaveAttribute("data-video-identity", "target");
  await fixtureControl(page, "collapse");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator("[data-call-people] [aria-label$='profile']")).toHaveCount(3);
  await expect(player(page).locator("[data-video-identity]")).toHaveAttribute("data-video-identity", "target");
});

const turnOnCameras = (page: Page, identities: string[]) =>
  page.evaluate((identities) => (window as any).streamFocusTest.cameras(identities), identities);
const orbitPerson = (page: Page, name: string) => page.locator(`[data-orbit-person][aria-label^="${name},"]`);

test("cameras stay in the orbit, mirrored only for your own, until one is clicked to show it large", async ({
  page,
}) => {
  await page.goto(fixture);
  await page.evaluate(() => (window as any).streamFocusTest.screens(false));
  await turnOnCameras(page, ["local", "target"]);
  // nothing shared: a camera doesn't take the stage on its own
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator("[data-orbit-person] video")).toHaveCount(2);
  await expect(orbitPerson(page, "You").locator("video")).toHaveClass(/-scale-x-100/);
  await expect(orbitPerson(page, "Target").locator("video")).not.toHaveClass(/-scale-x-100/);

  await orbitPerson(page, "Target").click();
  const camera = page.getByRole("group", { name: "Target's camera", exact: true });
  await expect(camera.locator("video")).toHaveAttribute("data-video-identity", "target");
  // the people are beneath it, the camera still with its person
  await expect(page.locator('[data-call-people] [aria-label="Target\'s profile"] video')).toHaveCount(1);
  await camera.getByRole("button", { name: "Back to the bottom bar", exact: true }).click();
  await expect(page.locator("[data-orbit-person]")).toHaveCount(3);
  // cameras are never unsubscribed by the stage
  expect(
    (await state(page)).actions.filter((action: unknown[]) => action[0] === "subscription" && action[2] === "camera"),
  ).toEqual([]);

  await page.goto(`${fixture}?unmirrored`);
  await page.evaluate(() => (window as any).streamFocusTest.screens(false));
  await turnOnCameras(page, ["local"]);
  await expect(orbitPerson(page, "You").locator("video")).not.toHaveClass(/-scale-x-100/);
});
