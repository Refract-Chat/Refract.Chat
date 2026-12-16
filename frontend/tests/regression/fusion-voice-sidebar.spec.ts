import { expect, test, type Frame, type Locator, type Page } from "./test";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { AVATAR_SHAPE_PATHS } from "@refract-chat/sdk";
import { dropOnConversation } from "./layout-drag";

const channels = (page: Page) => page.getByRole("complementary", { name: "Channels", exact: true });
const roster = (page: Page, name = "The sofa") =>
  channels(page).getByRole("list", { name: `People in ${name}`, exact: true });
const user = (page: Page, id: number, name = "The sofa") => roster(page, name).locator(`[data-voice-user-id="${id}"]`);
const people = (page: Page, name = "The sofa") => roster(page, name).locator("[data-voice-user-id]");
const ids = async (page: Page, name = "The sofa") =>
  people(page, name).evaluateAll((rows) =>
    rows.map((row) => Number(row.getAttribute("data-voice-user-id"))).sort((a, b) => a - b),
  );

/**
 * The activity's page shown in `scope`'s stage: the frame is ActivityHost's,
 * in the slot the stage's tile leaves for it, or laid over it where the
 * browser can't move a frame intact.
 */
async function expectActivityIn(page: Page, scope: Locator) {
  const slot = scope.locator("[data-activity-slot]");
  await expect(slot).toBeVisible();
  const frame = page.locator("iframe[data-activity-frame]");
  await expect(frame).toBeVisible();
  await expect
    .poll(async () => {
      const [over, under] = await Promise.all([frame.boundingBox(), slot.boundingBox()]);
      return (
        !!over &&
        !!under &&
        [over.x - under.x, over.y - under.y, over.width - under.width, over.height - under.height].every(
          (difference) => Math.abs(difference) < 1,
        )
      );
    })
    .toBe(true);
}

async function open(page: Page, query = "") {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/tests/regression/shell.html?voice&review&voiceSidebar${query}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await expect(roster(page)).toBeVisible();
  return errors;
}

// an activity's page, speaking the protocol by hand as website/src/docs/extend/activities.md describes
const chessPage = `<!doctype html><html><body style="background:#123;color:#fff">
<p id="who">waiting</p><p id="heard"></p>
<button id="move">Play e4</button><button id="close">Close</button>
<script>
const P = "refract-activity/1";
let self = null, people = [];
const show = () => (document.getElementById("who").textContent = self ? "Hello " + self.name + ", " + people.length + " here" : "waiting");
addEventListener("message", (event) => {
  if (event.source !== parent || !event.data || event.data.protocol !== P) return;
  const m = event.data;
  if (m.type === "init") { self = m.self; people = m.participants; show(); }
  else if (m.type === "participants") { people = m.participants; show(); }
  else if (m.type === "message") document.getElementById("heard").textContent = "Heard " + JSON.stringify(m.data) + " from " + m.from;
});
document.getElementById("move").onclick = () => parent.postMessage({ protocol: P, type: "broadcast", data: { move: "e4" } }, "*");
document.getElementById("close").onclick = () => parent.postMessage({ protocol: P, type: "close" }, "*");
parent.postMessage({ protocol: P, type: "ready" }, "*");
</script></body></html>`;
const activityCalls = (page: Page) => page.evaluate(() => (window as any).shellHarness.activityCalls);
const activitySends = (page: Page) =>
  page.evaluate(() =>
    (window as any).shellHarness.socketEmits.filter(([event]: [string]) => event === "activity:send"),
  );

async function openRoom(page: Page) {
  await page.route("https://chess.example.test/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: chessPage }),
  );
  const errors = await open(page);
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await expect(page.getByRole("region", { name: "The sofa call" })).toBeVisible();
  // nothing else shared, so the activity has the stage to itself
  await page.evaluate(() => (window as any).shellHarness.stream.screens(false));
  return errors;
}

test("an activity popped out into its own window has the app's title bar, whose buttons run that window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.route("https://chess.example.test/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: chessPage }),
  );
  const errors = await open(page, "&desktopPopOuts");
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await expect(page.getByRole("region", { name: "The sofa call" })).toBeVisible();
  await page.evaluate(() => (window as any).shellHarness.stream.screens(false));
  await page
    .getByRole("region", { name: "Persistent call controls" })
    .getByRole("button", { name: "Activities", exact: true })
    .click();
  await page.getByRole("dialog", { name: "Activities" }).getByRole("button", { name: /Chess/ }).click();
  const panel = page.getByRole("group", { name: "Chess activity" });
  await expectActivityIn(page, panel);

  const opening = page.waitForEvent("popup");
  await panel.getByRole("button", { name: "Pop out", exact: true }).click();
  const popOut = await opening;
  // the window has no frame of the system's, so its title and buttons are the page's to draw
  const bar = popOut.locator("[data-pop-out-title-bar]");
  await expect(bar).toContainText("Chess");
  await expect(bar.getByRole("button")).toHaveCount(3);
  const barBox = (await bar.boundingBox())!;
  expect(barBox).toMatchObject({ x: 0, y: 0, height: 32 });
  expect(barBox.width).toBe(popOut.viewportSize()!.width);
  // what it shows starts under the bar and fills the rest
  await expect(popOut.locator("[data-pop-out] iframe[data-activity-frame]")).toBeVisible();
  const stage = (await popOut.locator("[data-pop-out]").boundingBox())!;
  expect(stage.y).toBe(32);
  expect(stage.y + stage.height).toBe(popOut.viewportSize()!.height);
  // dragged by the bar, but not by its buttons
  expect(
    await bar.evaluate((element) => {
      const region = (node: Element | null) =>
        (node as HTMLElement | null)?.style.getPropertyValue("-webkit-app-region");
      return [region(element.firstElementChild), region(element.querySelector("button")!.parentElement)];
    }),
  ).toEqual(["drag", "no-drag"]);

  await bar.getByRole("button", { name: "Minimize", exact: true }).click();
  await bar.getByRole("button", { name: "Maximize", exact: true }).click();
  const calls = await page.evaluate(() => (window as any).shellHarness.popOutCalls as [string, string][]);
  expect(calls.map(([, action]) => action)).toEqual(["minimize", "maximize"]);
  // by the name the window was opened under, which is all the desktop app knows it by
  expect(calls[0][0]).toMatch(/^refract-popout-[a-z0-9]{16,32}$/);
  expect(calls[1][0]).toBe(calls[0][0]);
  expect(await popOut.evaluate(() => window.name)).toBe(calls[0][0]);

  // its close button puts the activity back in the call
  const closed = popOut.waitForEvent("close");
  await bar.getByRole("button", { name: "Close", exact: true }).click();
  await closed;
  await expectActivityIn(page, panel);
  expect(errors).toEqual([]);
});

test("an activity opened from the call panel runs in a sandboxed frame that talks through the call", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await page.evaluate(() => {
    (window as any).activityNavigation = [];
    window.addEventListener("refract:open-conversation", (event) =>
      (window as any).activityNavigation.push((event as CustomEvent).detail),
    );
  });
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "The sofa call" })).toHaveCount(0);
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await controls.getByRole("button", { name: "Activities", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Activities" });
  await expect(picker).toContainText("Two players, one board");
  await picker.getByRole("button", { name: /Chess/ }).click();
  await expect.poll(() => activityCalls(page)).toEqual([["start", 11, 1]]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(11);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedServerId)).toBe(1);
  // The incoming start callback opens the call; the retained content request
  // selects the new activity rather than leaving the orbit or another stream up.
  await expect
    .poll(() => page.evaluate(() => (window as any).activityNavigation))
    .toEqual([{ channelId: 11, preserveSplit: true }]);

  const panel = page.getByRole("group", { name: "Chess activity" });
  const frame = page.locator("iframe[data-activity-frame]");
  await expectActivityIn(page, panel);
  // Explicitly opening the current activity also leaves a previously selected orbit.
  await page.getByRole("button", { name: "Back to orbit", exact: true }).click();
  await expect(frame).toBeHidden();
  await controls.getByRole("button", { name: "Activities", exact: true }).click();
  await picker.getByRole("button", { name: /Chess/ }).click();
  await expect
    .poll(() => activityCalls(page))
    .toEqual([
      ["start", 11, 1],
      ["start", 11, 1],
    ]);
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("src", "https://chess.example.test/play");
  // its own origin's rights and nothing of the app's: no top navigation, no camera or microphone
  const sandbox = (await frame.getAttribute("sandbox"))!.split(" ");
  expect(sandbox).toEqual(expect.arrayContaining(["allow-scripts", "allow-same-origin"]));
  expect(sandbox).not.toContain("allow-top-navigation");
  expect(await frame.getAttribute("allow")).not.toMatch(/camera|microphone/);
  const page1 = page.frameLocator("iframe[data-activity-frame]");
  await expect(page1.locator("#who")).toHaveText("Hello Owner, 1 here");

  // what it broadcasts goes to the others through the socket
  await page1.getByRole("button", { name: "Play e4" }).click();
  await expect
    .poll(() => activitySends(page))
    .toEqual([["activity:send", { channelId: 11, sessionId: "session-1", data: { move: "e4" } }]]);
  // and what theirs send comes back to it, only for this session
  await page.evaluate(() => {
    const emit = (window as any).shellHarness.emit;
    emit("activity:message", { channelId: 11, sessionId: "an old one", fromUserId: 2, data: { move: "h5" } });
    emit("activity:message", { channelId: 11, sessionId: "session-1", fromUserId: 2, data: { move: "e5" } });
  });
  await expect(page1.locator("#heard")).toHaveText('Heard {"move":"e5"} from 2');
  // someone joining is passed on
  await page.evaluate(() =>
    (window as any).shellHarness.announceActivity({
      id: "session-1",
      channelId: 11,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 1,
      startedAt: 0,
      participantIds: [1, 2],
    }),
  );
  await expect(page1.locator("#who")).toHaveText("Hello Owner, 2 here");

  // the page closing itself leaves it
  await page1.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("iframe[data-activity-frame]")).toHaveCount(0);
  await expect.poll(async () => (await activityCalls(page)).at(-1)).toEqual(["leave", 11]);
  // still open for Alice: an offer to join back
  const offer = page.getByRole("group", { name: "Chess activity" });
  await expect(offer).toContainText("Alice has it open");
  expect(errors).toEqual([]);
});

test("joining an activity from another server brings its call and frame into view", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.announceActivity({
      id: "session-remote",
      channelId: 11,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 2,
      startedAt: 0,
      participantIds: [2, 4],
    });
    harness.select(20, 2);
  });
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(20);
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await controls.getByRole("button", { name: "Activities", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Activities" });
  await expect(picker).toContainText("Open in this call: join it");
  await picker.getByRole("button", { name: /Chess/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(11);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedServerId)).toBe(1);
  await expectActivityIn(page, page.getByRole("group", { name: "Chess activity" }));
  expect(errors).toEqual([]);
});

test("starting an activity replaces only the left pane and preserves the right conversation", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await page.evaluate(() => (window as any).shellHarness.select(30));
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Split view", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Open in split view" })
    .getByRole("button", { name: "Nora", exact: true })
    .click();
  await expect(secondary.getByText("Message 3100", { exact: true })).toBeVisible();
  const rightComposer = secondary.locator('[contenteditable="true"]');
  await rightComposer.fill("Keep the conversation beside the activity");
  await rightComposer.evaluate((node) => {
    (window as any).retainedRightComposer = node;
  });
  const resizer = page.getByRole("separator", { name: "Resize conversations", exact: true });
  await resizer.press("ArrowLeft");
  await expect(resizer).toHaveAttribute("aria-valuenow", "45");

  await page
    .getByRole("region", { name: "Persistent call controls" })
    .getByRole("button", { name: "Activities", exact: true })
    .click();
  await page.getByRole("dialog", { name: "Activities" }).getByRole("button", { name: /Chess/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(11);
  await expect.poll(() => activityCalls(page)).toEqual([["start", 11, 1]]);
  await expectActivityIn(page, primary);
  await expect(secondary.locator("[data-activity-slot]")).toHaveCount(0);
  await expect(secondary.getByText("Message 3100", { exact: true })).toBeVisible();
  await expect(rightComposer).toHaveText("Keep the conversation beside the activity");
  expect(await rightComposer.evaluate((node) => node === (window as any).retainedRightComposer)).toBe(true);
  await expect(resizer).toHaveAttribute("aria-valuenow", "45");
  expect(errors).toEqual([]);
});

test("joining an activity on the right opens it on the left and preserves the right conversation", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.route("https://chess.example.test/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: chessPage }),
  );
  const errors = await open(page, "&privateCall=30");
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.stream.screens(false);
    harness.select(31);
  });
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(primary.getByText("Message 3100", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Split view", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Open in split view" })
    .getByRole("button", { name: "Alice", exact: true })
    .click();
  await expect(secondary.getByText("Message 3000", { exact: true })).toBeVisible();
  const rightComposer = secondary.locator('[contenteditable="true"]');
  await rightComposer.fill("Keep this call conversation on the right");
  await rightComposer.evaluate((node) => {
    (window as any).retainedRightComposer = node;
  });
  const resizer = page.getByRole("separator", { name: "Resize conversations", exact: true });
  await resizer.press("ArrowLeft");
  await expect(resizer).toHaveAttribute("aria-valuenow", "45");
  await page.evaluate(() =>
    (window as any).shellHarness.announceActivity({
      id: "session-remote",
      channelId: 30,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 2,
      startedAt: 0,
      participantIds: [2],
    }),
  );
  await secondary
    .getByRole("group", { name: "Chess activity" })
    .getByRole("button", { name: "Join", exact: true })
    .click();
  await expect.poll(() => activityCalls(page)).toEqual([["join", 30]]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
  await expectActivityIn(page, primary);
  await expect(secondary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(secondary.locator("[data-activity-slot]")).toHaveCount(0);
  await secondary.getByRole("button", { name: "Open activity", exact: true }).click();
  await expect.poll(() => activityCalls(page)).toEqual([["join", 30]]);
  await expectActivityIn(page, primary);
  await expect(rightComposer).toHaveText("Keep this call conversation on the right");
  expect(await rightComposer.evaluate((node) => node === (window as any).retainedRightComposer)).toBe(true);
  await expect(resizer).toHaveAttribute("aria-valuenow", "45");
  expect(errors).toEqual([]);
});

test("a failed activity start keeps the current page selected", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await page.evaluate(() => (window as any).shellHarness.failNextActivityStart());
  await page
    .getByRole("region", { name: "Persistent call controls" })
    .getByRole("button", { name: "Activities", exact: true })
    .click();
  await page.getByRole("dialog", { name: "Activities" }).getByRole("button", { name: /Chess/ }).click();
  await expect(page.getByText("This activity could not be started.", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBeNull();
  await expect(page.locator("iframe[data-activity-frame]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a delayed activity navigation cannot reopen a call after it disconnects", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await page.evaluate(() => (window as any).shellHarness.select(20, 2));
  await expect(page.getByText("Message 2000", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).shellHarness.deferServerChannels(1));
  await page
    .getByRole("region", { name: "Persistent call controls" })
    .getByRole("button", { name: "Activities", exact: true })
    .click();
  await page.getByRole("dialog", { name: "Activities" }).getByRole("button", { name: /Chess/ }).click();
  await expect.poll(() => activityCalls(page)).toEqual([["start", 11, 1]]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingServerChannelLoads())).toContain(1);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await page.evaluate(() => (window as any).shellHarness.disconnectCall());
  await expect(page.getByRole("region", { name: "Persistent call controls" })).toHaveCount(0);
  await page.evaluate(async () => {
    (window as any).shellHarness.releaseServerChannels(1);
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
  });
  await expect(page.getByLabel("Find a server")).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBeNull();
  await expect(page.locator("iframe[data-activity-frame]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("someone else's activity can be joined and left without ending it for the other participants", async ({
  page,
}) => {
  const errors = await openRoom(page);
  await page.evaluate(() =>
    (window as any).shellHarness.announceActivity({
      id: "session-2",
      channelId: 11,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 2,
      startedAt: 0,
      participantIds: [2, 4],
    }),
  );
  const offer = page.getByRole("group", { name: "Chess activity" });
  await expect(offer).toContainText("Alice and Bob have it open");
  await expect(offer.getByRole("button", { name: "Full screen", exact: true })).toBeVisible();
  await expect(offer.getByRole("button", { name: /\b(end|stop)\b/i })).toHaveCount(0);
  await offer.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page.frameLocator("iframe[data-activity-frame]").locator("#who")).toHaveText("Hello Owner, 3 here");
  await offer.getByRole("button", { name: "Leave", exact: true }).click();
  await expect
    .poll(() => activityCalls(page))
    .toEqual([
      ["join", 11],
      ["leave", 11],
    ]);
  await expect(offer).toContainText("Alice and Bob have it open");
  await expect(offer.getByRole("button", { name: "Join", exact: true })).toBeVisible();
  await expect(page.locator("iframe[data-activity-frame]")).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).shellHarness.emit("activity:session:updated", { channelId: 11, session: null }),
  );
  await expect(page.getByRole("group", { name: "Chess activity" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** a mark on the activity's frame and in its document, which loading the page again would lose */
async function markActivityPage(page: Page) {
  const frame = page.locator("iframe[data-activity-frame]");
  await frame.evaluate((node) => ((window as any).keptActivityFrame = node));
  const document = (await (await frame.elementHandle())!.contentFrame())!;
  await document.evaluate(() => ((window as any).neverReloaded = true));
  return async () => {
    expect(await frame.evaluate((node) => node === (window as any).keptActivityFrame)).toBe(true);
    expect(await document.evaluate(() => (window as any).neverReloaded)).toBe(true);
  };
}

const startChess = (page: Page) =>
  page.evaluate(() =>
    (window as any).shellHarness.announceActivity({
      id: "session-kept",
      channelId: 11,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 1,
      startedAt: 0,
      participantIds: [1, 2],
    }),
  );
const miniActivity = (page: Page) => page.getByRole("region", { name: /^Chess activity, picture in picture/ });
const selectedChannel = (page: Page) => page.evaluate(() => (window as any).shellHarness.selectedChannelId);

test("leaving the call's page keeps the activity running in a docked mini window that a click takes back to it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await startChess(page);
  const tile = page.getByRole("group", { name: "Chess activity" });
  await expectActivityIn(page, tile);
  const activity = page.frameLocator("iframe[data-activity-frame]");
  await expect(activity.locator("#who")).toHaveText("Hello Owner, 2 here");
  const unchanged = await markActivityPage(page);

  await page.evaluate(() => (window as any).shellHarness.select(30));
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(miniActivity(page)).toBeVisible();
  await expect(miniActivity(page)).toHaveAttribute("data-docked", "true");
  // docked on the call panel, as wide as it
  const panel = (await page.getByRole("region", { name: "Persistent call controls" }).boundingBox())!;
  const mini = (await miniActivity(page).boundingBox())!;
  expect(Math.abs(mini.x - panel.x)).toBeLessThan(1);
  expect(Math.abs(mini.width - panel.width)).toBeLessThan(1);
  expect(Math.abs(mini.y + mini.height + 8 - panel.y)).toBeLessThan(1);
  await unchanged();
  // still the call's: what the others send reaches it while it is small
  await page.evaluate(() =>
    (window as any).shellHarness.emit("activity:message", {
      channelId: 11,
      sessionId: "session-kept",
      fromUserId: 2,
      data: { move: "e5" },
    }),
  );
  await expect(activity.locator("#heard")).toHaveText('Heard {"move":"e5"} from 2');

  await miniActivity(page).click();
  await expect.poll(() => selectedChannel(page)).toBe(11);
  await expectActivityIn(page, tile);
  await expect(miniActivity(page)).toHaveCount(0);
  await unchanged();
  expect(errors).toEqual([]);
});

test("where a frame can't be moved intact, the page is laid over the stage and still never loads again", async ({
  page,
}) => {
  // Safari, as of writing
  await page.addInitScript(() => delete (Element.prototype as { moveBefore?: unknown }).moveBefore);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await startChess(page);
  const tile = page.getByRole("group", { name: "Chess activity" });
  await expectActivityIn(page, tile);
  await expect(tile.locator("iframe[data-activity-frame]")).toHaveCount(0);
  await expect(page.locator('[data-activity-host="stage"] iframe[data-activity-frame]')).toBeVisible();
  const unchanged = await markActivityPage(page);

  await page.evaluate(() => (window as any).shellHarness.select(30));
  await expect(miniActivity(page)).toBeVisible();
  await unchanged();
  await miniActivity(page).click();
  await expect.poll(() => selectedChannel(page)).toBe(11);
  await expectActivityIn(page, tile);
  await unchanged();
  expect(errors).toEqual([]);
});

test("dropping the activity's mini window on a conversation opens the call beside it", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await startChess(page);
  await expectActivityIn(page, page.getByRole("group", { name: "Chess activity" }));
  const unchanged = await markActivityPage(page);
  await page.evaluate(() => (window as any).shellHarness.select(30));
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(primary.locator("[data-call-drop-target]")).toHaveCount(0);

  await dropOnConversation(page, miniActivity(page), primary);
  await expect.poll(() => selectedChannel(page)).toBe(11);
  await expectActivityIn(page, primary);
  await expect(secondary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(miniActivity(page)).toHaveCount(0);
  await unchanged();
  expect(errors).toEqual([]);
});

test("dropping the call panel on a conversation opens the call beside it and leaves the panel docked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = await openRoom(page);
  await page.evaluate(() => (window as any).shellHarness.select(30));
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  const before = await controls.boundingBox();

  await dropOnConversation(page, controls.getByRole("button", { name: "Move call panel", exact: true }), primary);
  await expect.poll(() => selectedChannel(page)).toBe(11);
  await expect(primary.getByRole("region", { name: "The sofa call" })).toBeVisible();
  await expect(secondary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  expect(await controls.boundingBox()).toEqual(before);
  expect(errors).toEqual([]);
});

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  // a module script with any other type is refused
  ".mjs": "text/javascript",
  ".css": "text/css",
};

// the activities packaged with Refract, served from the app's own site as the backend serves them
async function servePackaged(page: Page) {
  await page.route(
    (url) => url.pathname.startsWith("/activities/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/\/$/, "/index.html");
      const file = resolve(process.cwd(), "../backend/public", `.${path}`);
      await route.fulfill({
        contentType: CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
        // a page in an opaque origin loads its module scripts in CORS mode
        headers: { "Access-Control-Allow-Origin": "*" },
        body: await readFile(file, "utf8"),
      });
    },
  );
}

async function openPackaged(page: Page, id: string, participantIds: number[]) {
  await page.evaluate(
    ([id, participantIds]) => {
      // nothing else shared, so the activity has the stage to itself
      (window as any).shellHarness.stream.screens(false);
      (window as any).shellHarness.announceActivity({
        id: "session-3",
        channelId: 11,
        activity: { id: 1, name: "Packaged", url: `${location.origin}/activities/${id}/` },
        startedBy: 1,
        startedAt: 0,
        participantIds,
      });
    },
    [id, participantIds] as const,
  );
  // the stage loads with the first call; until it has, the page is the mini window, which takes clicks itself
  await expect(page.locator("[data-activity-slot] iframe[data-activity-frame]")).toBeVisible();
}

const fromAlice = (page: Page, data: unknown) =>
  page.evaluate(
    (data) =>
      (window as any).shellHarness.emit("activity:message", {
        channelId: 11,
        sessionId: "session-3",
        fromUserId: 2,
        data,
      }),
    data,
  );

test("the packaged Basic activity runs without the app's rights, logs the protocol and keeps a shared count", async ({
  page,
}) => {
  await servePackaged(page);
  const errors = await open(page);
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await openPackaged(page, "basic", [1]);

  // on the app's own site, so in an opaque origin: none of its storage or session
  const frame = page.locator("iframe[data-activity-frame]");
  const sandbox = (await frame.getAttribute("sandbox"))!.split(" ");
  expect(sandbox).toContain("allow-scripts");
  expect(sandbox).not.toContain("allow-same-origin");

  const basic = page.frameLocator("iframe[data-activity-frame]");
  // the log is in the debug sidebar, out of the way until it is asked for
  await expect(basic.getByRole("list", { name: "Messages" })).toBeHidden();
  await basic.getByRole("button", { name: "Debug" }).click();
  await expect(basic.locator("#self")).toHaveText("Owner");
  await expect(basic.locator("#leader")).toHaveText("Owner (you)");
  await expect(basic.getByRole("list", { name: "Messages" })).toContainText('"type":"init"');
  // it asks to be caught up as soon as it is ready
  await expect
    .poll(() => activitySends(page))
    .toEqual([["activity:send", { channelId: 11, sessionId: "session-3", data: { type: "hello" } }]]);

  await basic.getByRole("button", { name: "Press" }).click();
  await expect(basic.locator("#count")).toHaveText("1");
  await openPackaged(page, "basic", [1, 2]);
  await expect(basic.getByRole("list", { name: "In the activity" }).getByRole("listitem")).toHaveText([
    "Owner",
    "Alice",
  ]);
  await fromAlice(page, { type: "press" });
  await expect(basic.locator("#count")).toHaveText("2");
  await expect(basic.locator("#last")).toHaveText("Alice pressed it");
  // and who pressed it how often, once the debug sidebar is out of the way
  await basic.getByRole("button", { name: "Debug" }).click();
  await expect(basic.getByRole("list", { name: "Messages" })).toBeHidden();
  await expect(basic.getByRole("list", { name: "Presses" }).getByRole("listitem")).toHaveText([
    /You\s*1$/,
    /Alice\s*1$/,
  ]);

  // Alice opened it late and asks: the leader answers her alone
  await fromAlice(page, { type: "hello" });
  const scores = [
    { id: 1, name: "Owner", count: 1 },
    { id: 2, name: "Alice", count: 1 },
  ];
  await expect
    .poll(async () => (await activitySends(page)).at(-1))
    .toEqual(["activity:send", { channelId: 11, sessionId: "session-3", data: { type: "scores", scores }, to: [2] }]);

  // what the instance refuses comes back to the broadcast that caused it
  await page.evaluate(() => {
    (window as any).shellHarness.socketAnswers["activity:send"] = { error: "The activity is sending too fast." };
  });
  await basic.getByRole("button", { name: "Press" }).click();
  await basic.getByRole("button", { name: "Debug" }).click();
  await expect(basic.getByRole("list", { name: "Messages" })).toContainText("The activity is sending too fast.");
  expect(errors).toEqual([]);
});

async function packagedFrame(page: Page): Promise<Frame> {
  const frame = await page.locator("iframe[data-activity-frame]").elementHandle();
  return (await frame!.contentFrame())!;
}

/**
 * What of an activity's page lies outside its frame: the document scrolling,
 * or any element past the frame's edges. What scrolls inside a region of its
 * own is that region's to fit.
 */
const outsideFrame = (frame: Frame) =>
  frame.evaluate(() => {
    const { innerWidth: width, innerHeight: height } = window;
    const root = document.documentElement;
    const found: string[] = [];
    if (root.scrollWidth > width || root.scrollHeight > height) {
      found.push(`the document, ${root.scrollWidth}×${root.scrollHeight} in ${width}×${height}`);
    }
    const scrolls = (element: Element) => /auto|scroll/.test(getComputedStyle(element).overflow);
    for (const element of document.body.querySelectorAll("*")) {
      const box = element.getBoundingClientRect();
      // nothing to see: collapsed to its own border (as Basic's debug sidebar is in a frame
      // too short for it, its 2px border landing on the frame's edge), or for screen readers
      const style = getComputedStyle(element);
      const borderX = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      const borderY = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      if (box.width <= borderX + 1 || box.height <= borderY + 1) continue;
      let region = element.parentElement;
      while (region && region !== document.body && !scrolls(region)) region = region.parentElement;
      if (region && region !== document.body) continue;
      if (box.left < -0.5 || box.top < -0.5 || box.right > width + 0.5 || box.bottom > height + 0.5) {
        const name = `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}`;
        found.push(
          `${name} at ${Math.round(box.left)},${Math.round(box.top)}, ${Math.round(box.width)}×${Math.round(box.height)}`,
        );
      }
    }
    return found;
  });

test("the packaged Basic activity stays inside its frame at any size", async ({ page }) => {
  await servePackaged(page);
  const errors = await open(page);
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await openPackaged(page, "basic", [1, 2]);
  const activity = page.frameLocator("iframe[data-activity-frame]");
  const frame = await packagedFrame(page);
  // the debug sidebar open, with more of the log than fits
  await activity.getByRole("button", { name: "Debug" }).click();
  for (let press = 0; press < 40; press++) await fromAlice(page, { type: "press" });
  await expect(activity.locator("#count")).toHaveText("40");

  for (const [width, height] of [
    [1400, 1000],
    [900, 560],
    [390, 760],
  ]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => outsideFrame(frame), { message: `at ${width}×${height}` }).toEqual([]);
  }
  expect(errors).toEqual([]);
});

// an activity's page with a full screen button, speaking the protocol by hand as website/src/docs/extend/activities.md describes
const fullscreenPage = `<!doctype html><html><body style="background:#123;color:#fff">
<button id="fs">Full screen</button>
<script>
const P = "refract-activity/1";
let on = false;
const button = document.getElementById("fs");
addEventListener("message", (event) => {
  if (event.source !== parent || !event.data || event.data.protocol !== P || event.data.type !== "fullscreen") return;
  on = event.data.on === true;
  button.textContent = on ? "Exit full screen" : "Full screen";
});
button.onclick = () => parent.postMessage({ protocol: P, type: "fullscreen", on: !on }, "*");
parent.postMessage({ protocol: P, type: "ready" }, "*");
</script></body></html>`;

test("an activity goes full screen by asking Refract", async ({ page }) => {
  await page.route("https://fullscreen.example.test/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: fullscreenPage }),
  );
  const errors = await open(page);
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await page.evaluate(() => {
    // nothing else shared, so the activity has the stage to itself
    (window as any).shellHarness.stream.screens(false);
    (window as any).shellHarness.announceActivity({
      id: "session-3",
      channelId: 11,
      activity: { id: 1, name: "Fullscreen", url: "https://fullscreen.example.test/play" },
      startedBy: 1,
      startedAt: 0,
      participantIds: [1],
    });
  });
  const activity = page.frameLocator("iframe[data-activity-frame]");
  const enter = activity.getByRole("button", { name: "Full screen", exact: true });
  await expect(enter).toBeVisible();
  // The page and its tile offer the same stage fullscreen control.
  await expect(
    page.getByRole("group", { name: "Fullscreen activity" }).getByRole("button", { name: "Full screen", exact: true }),
  ).toBeVisible();
  // nor can the page do it itself, sandboxed as it is
  expect(await (await packagedFrame(page)).evaluate(() => document.fullscreenEnabled)).toBe(false);

  const frameIsFullscreen = () =>
    page.evaluate(() => document.fullscreenElement?.matches("[data-call-stage]") ?? false);
  await enter.click();
  await expect.poll(frameIsFullscreen).toBe(true);
  await activity.getByRole("button", { name: "Exit full screen" }).click();
  await expect.poll(frameIsFullscreen).toBe(false);
  await expect(enter).toBeVisible();

  // leaving it some other way, as with Esc, is passed on too
  await enter.click();
  await expect.poll(frameIsFullscreen).toBe(true);
  await expect(activity.getByRole("button", { name: "Exit full screen" })).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect(enter).toBeVisible();
  expect(errors).toEqual([]);
});

test("a disconnected viewer sees a federated server's voice roster and live changes without joining", async ({
  page,
}) => {
  const errors = await open(page, "&federatedVoiceObserver");
  const connection = () => page.evaluate(() => (window as any).shellHarness.voiceConnection());
  await expect.poll(connection).toEqual({ isConnected: false, joins: [] });
  // Existing participants arrive in the server's initial API snapshot while a
  // text channel is open; there is no joined LiveKit room to supply this list.
  await expect.poll(() => ids(page)).toEqual([2, 4]);
  await expect.poll(() => ids(page, "Quiet corner")).toEqual([3]);
  await expect(user(page, 2)).toContainText("Alice");
  await expect(user(page, 4)).toContainText("Bob");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(10);
  await page.evaluate(() =>
    (window as any).shellHarness.replaceVoiceUsers(11, [2, 3, 4], "channel:participant:joined"),
  );
  await expect.poll(() => ids(page)).toEqual([2, 3, 4]);
  await page.evaluate(() => (window as any).shellHarness.removeVoiceUser(11, 2));
  await expect.poll(() => ids(page)).toEqual([3, 4]);
  await page.evaluate(() => (window as any).shellHarness.finishVoiceRoom(12));
  await expect(roster(page, "Quiet corner")).toHaveCount(0);
  await expect.poll(connection).toEqual({ isConnected: false, joins: [] });
  expect(errors).toEqual([]);
});

test("Fusion voice sidebar shows API participants and follows socket joins, leaves and room closure", async ({
  page,
}) => {
  const errors = await open(page);
  await expect.poll(() => ids(page)).toEqual([2, 4]);
  await expect.poll(() => ids(page, "Quiet corner")).toEqual([3]);
  await expect(user(page, 2)).toContainText("Alice");
  await expect(user(page, 4)).toContainText("Bob");
  await expect(user(page, 2).getByRole("button")).toHaveAttribute("aria-label", /sharing screen/i);
  await expect(user(page, 4).getByRole("button")).toHaveAttribute("aria-label", /muted/i);
  await expect(user(page, 4).getByRole("button")).toHaveAttribute("aria-label", /camera/i);
  await page.evaluate(() =>
    (window as any).shellHarness.replaceVoiceUsers(11, [1, 2, 4], "channel:participant:joined"),
  );
  await expect.poll(() => ids(page)).toEqual([1, 2, 4]);
  await page.evaluate(() => (window as any).shellHarness.removeVoiceUser(11, 4));
  await expect.poll(() => ids(page)).toEqual([1, 2]);
  await expect(user(page, 3, "Quiet corner")).toBeVisible();
  await page.evaluate(() =>
    (window as any).shellHarness.voiceUserState(11, 2, { isMuted: true, isDeaf: true, streams: [] }),
  );
  await expect(user(page, 2).getByRole("button")).toHaveAttribute("aria-label", /muted and deafened/i);
  await expect(user(page, 2).getByRole("button")).not.toHaveAttribute("aria-label", /sharing screen/i);
  // muted and deafened are separate states, so each keeps its own icon, side by side
  const mic = await user(page, 2).locator('[data-voice-status="muted"]').boundingBox();
  const headphones = await user(page, 2).locator('[data-voice-status="deafened"]').boundingBox();
  expect(mic && headphones).toBeTruthy();
  expect(Math.abs(mic!.y - headphones!.y)).toBeLessThan(1);
  expect(headphones!.x).toBeGreaterThanOrEqual(mic!.x + mic!.width);
  await page.evaluate(() => (window as any).shellHarness.finishVoiceRoom(12));
  await expect(roster(page, "Quiet corner")).toHaveCount(0);
  await expect.poll(() => ids(page)).toEqual([1, 2]);
  expect(errors).toEqual([]);
});

test("coming back after the socket was away reads every call again, so whoever left is no longer listed", async ({
  page,
}) => {
  const errors = await open(page);
  await page.evaluate(() =>
    (window as any).shellHarness.replaceVoiceUsers(11, [1, 2, 4], "channel:participant:joined"),
  );
  await expect.poll(() => ids(page)).toEqual([1, 2, 4]);
  // The computer slept: this user dropped out of the sofa's call, Nora joined it, and the
  // quiet corner's call ended. None of it was announced to a socket that was not there.
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.missedVoiceUsers(11, [2, 3, 4]);
    harness.missedVoiceUsers(12, null);
  });
  expect(await ids(page)).toEqual([1, 2, 4]);
  await expect.poll(() => ids(page, "Quiet corner")).toEqual([3]);

  await page.evaluate(() => (window as any).shellHarness.reconnect());
  await expect.poll(() => ids(page)).toEqual([2, 3, 4]);
  await expect(user(page, 1)).toHaveCount(0);
  await expect(roster(page, "Quiet corner")).toHaveCount(0);
  // what is announced afterwards is followed as before
  await page.evaluate(() => (window as any).shellHarness.removeVoiceUser(11, 4));
  await expect.poll(() => ids(page)).toEqual([2, 3]);
  expect(errors).toEqual([]);
});

test("the people in a channel's activity are listed first beneath it, at everyone's level", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() =>
    (window as any).shellHarness.replaceVoiceUsers(11, [2, 3, 4], "channel:participant:joined"),
  );
  await expect.poll(() => ids(page)).toEqual([2, 3, 4]);
  const left = async (id: number, name = "The sofa") => Math.round((await user(page, id, name).boundingBox())!.x);
  const order = () =>
    people(page).evaluateAll((rows) => rows.map((row) => Number(row.getAttribute("data-voice-user-id"))));
  // with no activity, everyone in a call sits at the same level, here as in any other channel
  const level = await left(2);
  expect(await left(3)).toBe(level);
  expect(await left(4)).toBe(level);
  expect(await left(3, "Quiet corner")).toBe(level);
  expect(await order()).toEqual([2, 3, 4]);

  // Bob starts a game: he alone moves up beneath it, first in the list, without being indented
  await page.evaluate(() =>
    (window as any).shellHarness.announceActivity({
      id: "session-remote",
      channelId: 11,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 4,
      startedAt: 0,
      participantIds: [4],
    }),
  );
  const entry = channels(page).getByRole("button", { name: /: Chess$/ });
  await expect(entry).toBeVisible();
  await expect(user(page, 4)).toHaveAttribute("data-in-activity", "true");
  await expect(user(page, 2)).not.toHaveAttribute("data-in-activity", "true");
  expect(await order()).toEqual([4, 2, 3]);
  expect(await left(4)).toBe(level);
  expect(await left(2)).toBe(level);
  expect(await left(3)).toBe(level);
  const [game, bob, alice] = await Promise.all([
    entry.boundingBox(),
    user(page, 4).boundingBox(),
    user(page, 2).boundingBox(),
  ]);
  expect(bob!.y).toBeGreaterThanOrEqual(game!.y + game!.height);
  // a gap, not an indent, sets him apart from the rest of the call
  expect(alice!.y).toBeGreaterThan(bob!.y + bob!.height);
  expect(Math.round(bob!.width)).toBe(Math.round(alice!.width));

  // Alice joins him, and moves up beside him
  await page.evaluate(() =>
    (window as any).shellHarness.announceActivity({
      id: "session-remote",
      channelId: 11,
      activity: { id: 1, name: "Chess", url: "https://chess.example.test/play" },
      startedBy: 4,
      startedAt: 0,
      participantIds: [4, 2],
    }),
  );
  await expect(user(page, 2)).toHaveAttribute("data-in-activity", "true");
  expect(await order()).toEqual([2, 4, 3]);
  expect(await left(2)).toBe(level);
  expect(await left(4)).toBe(level);
  expect(await left(3)).toBe(level);

  // the game over, everyone is back where they were
  await page.evaluate(() => (window as any).shellHarness.announceActivity(null));
  await expect(entry).toHaveCount(0);
  await expect(user(page, 4)).not.toHaveAttribute("data-in-activity", "true");
  expect(await left(4)).toBe(level);
  expect(await order()).toEqual([2, 3, 4]);
  expect(errors).toEqual([]);
});

test("right-clicking the call panel's microphone also chooses between voice activity and push to talk", async ({
  page,
}) => {
  const errors = await open(page, "&pushToTalk&pushToMute");
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await expect(page.getByRole("region", { name: "The sofa call" })).toBeVisible();
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  const menu = page.getByRole("menu").first();

  // anywhere else on the panel: the call's devices and volumes, the settings screen, and the panel's own options
  await controls.getByRole("button", { name: /^Return to/ }).click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Input device",
    "Output device",
    "Volume controls",
    "Voice settings",
    "Call panel",
  ]);
  await expect(menu.getByRole("menuitemradio")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // on the microphone: how it is sent, between the volumes and the settings screen
  await controls.getByRole("button", { name: /microphone$/ }).click({ button: "right" });
  await expect(menu.getByText("Voice input mode", { exact: true })).toBeVisible();
  const modes = menu.getByRole("menuitemradio");
  // each names the key held with it: voice activity's mutes, push to talk's talks
  await expect(modes).toHaveText([/^Voice activity\s*Hold M to mute$/, /^Push to talk\s*Hold V$/]);
  await expect(modes.nth(1)).toBeChecked();
  await expect(modes.nth(0)).not.toBeChecked();
  const [volumes, voiceActivity, pushToTalk, settings] = await Promise.all(
    [
      menu.getByRole("menuitem", { name: "Volume controls" }),
      modes.nth(0),
      modes.nth(1),
      menu.getByRole("menuitem", { name: "Voice settings" }),
    ].map(async (item) => (await item.boundingBox())!.y),
  );
  expect(volumes).toBeLessThan(voiceActivity);
  expect(voiceActivity).toBeLessThan(pushToTalk);
  expect(pushToTalk).toBeLessThan(settings);
  await modes.nth(0).click();
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.audioSettingsUpdates)).toEqual([
    { inputMode: "voiceActivity" },
  ]);
  expect(errors).toEqual([]);
});

test("hotkeys run the call's controls from this window and from the desktop app, and leave typing alone", async ({
  page,
}) => {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "glass-preferences-saved",
      JSON.stringify({
        hotkeys: {
          toggleCamera: { kind: "key", code: "KeyC", label: "C" },
          leaveCall: { kind: "key", code: "KeyL", ctrl: true, alt: true, label: "Ctrl + Alt + L" },
          // saved by something else: not a control, and never listened for
          selfDestruct: { kind: "key", code: "KeyX", label: "X" },
        },
      }),
    ),
  );
  const errors = await open(page, "&glassPreferences&desktopHotkeys");
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await expect(page.getByRole("region", { name: "The sofa call" })).toBeVisible();
  const harness = <T>(read: string) => page.evaluate(`window.shellHarness.${read}`) as Promise<T>;

  // the desktop app is told what to listen for while its window is elsewhere: the press, never its label
  await expect
    .poll(() => harness("hotkeyCalls.at(-1)"))
    .toEqual([
      { action: "toggleCamera", binding: { kind: "key", code: "KeyC" } },
      { action: "leaveCall", binding: { kind: "key", code: "KeyL", ctrl: true, alt: true } },
    ]);

  // pressed in this window
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("KeyC");
  await expect.poll(() => harness("camera.attempts")).toEqual([true]);
  // with something else held, it is another press altogether
  await page.keyboard.press("Shift+KeyC");
  await page.keyboard.press("Control+KeyC");
  expect(await harness("camera.attempts")).toEqual([true]);

  // a key that types is left to the text box that has the keyboard
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog").getByRole("textbox");
  await search.pressSequentially("cc");
  await expect(search).toHaveValue("cc");
  expect(await harness("camera.attempts")).toEqual([true]);
  // a combination is a shortcut wherever the keyboard is
  await page.keyboard.press("Control+Alt+KeyL");
  await expect.poll(() => harness("voiceLeaves")).toEqual([11]);
  await page.keyboard.press("Escape");

  // pressed while another app had the keyboard: the desktop app names the control
  await page.evaluate(() => (window as any).shellHarness.desktopHotkey("toggleCamera"));
  await expect.poll(() => harness("camera.attempts")).toEqual([true, false]);
  await page.evaluate(() => (window as any).shellHarness.desktopHotkey("leaveCall"));
  await expect.poll(() => harness("voiceLeaves")).toEqual([11, 11]);
  // anything else it might say is not a control
  await page.evaluate(() => (window as any).shellHarness.desktopHotkey("selfDestruct"));
  expect(await harness("voiceLeaves")).toEqual([11, 11]);
  expect(errors).toEqual([]);
});

test("Fusion voice sidebar uses the current call roster and live speaking state only for its channel", async ({
  page,
}) => {
  const errors = await open(page);
  await page.evaluate(() =>
    (window as any).shellHarness.setConnectedParticipants([
      { id: 1 },
      { id: 2, isSpeaking: true, isMicrophoneEnabled: true, hasScreenShare: true },
    ]),
  );
  await expect.poll(() => ids(page)).toEqual([1, 2]);
  // Bob remains in the API snapshot but is absent from the connected room.
  await expect(user(page, 4)).toHaveCount(0);
  await expect(user(page, 2).getByRole("button")).toHaveAttribute("aria-label", /speaking/i);
  await expect(user(page, 2).getByRole("button")).toHaveAttribute("aria-label", /sharing screen/i);
  await expect.poll(() => ids(page, "Quiet corner")).toEqual([3]);
  await expect(user(page, 2, "Quiet corner")).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).shellHarness.setConnectedParticipants([
      { id: 1 },
      { id: 2, isSpeaking: false, isMicrophoneEnabled: false, hasScreenShare: false, hasCamera: true },
    ]),
  );
  await expect(user(page, 2).getByRole("button")).toHaveAttribute("aria-label", /muted/i);
  await expect(user(page, 2).getByRole("button")).toHaveAttribute("aria-label", /camera/i);
  await expect(user(page, 2).getByRole("button")).not.toHaveAttribute("aria-label", /speaking|sharing screen/i);
  // A connected participant leaves before the backend presence webhook arrives.
  await page.evaluate(() => (window as any).shellHarness.setConnectedParticipants([{ id: 1 }]));
  await expect.poll(() => ids(page)).toEqual([1]);
  await expect.poll(() => ids(page, "Quiet corner")).toEqual([3]);
  expect(errors).toEqual([]);
});

test("Fusion voice sidebar stays visible when profiles around the stream are hidden", async ({ page }) => {
  const errors = await open(page);
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  const stage = page.getByRole("region", { name: "Main conversation", exact: true });
  await expect(stage.locator("[data-channel-header]")).toContainText("The sofa");
  await stage.getByRole("button", { name: "Show members", exact: true }).click();
  await expect(stage.getByRole("button", { name: "Hide members", exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await stage.getByRole("button", { name: "Hide members", exact: true }).click();
  await expect(stage.locator(".modern-voice-heading")).toHaveCount(0);
  await expect(stage.getByRole("toolbar", { name: "Voice room controls" })).toHaveCount(0);
  await expect(stage.getByRole("button", { name: /People in this call/ })).toHaveCount(0);
  await expect(stage.getByText(/You're here/)).toHaveCount(0);
  const profiles = stage.locator("[data-call-people] [aria-label$='profile']");
  await expect(profiles.first()).toBeVisible();
  await stage.getByRole("button", { name: "Hide bottom bar", exact: true }).click();
  await expect(profiles).toHaveCount(0);
  await expect(user(page, 2)).toBeVisible();
  await expect(user(page, 4)).toBeVisible();
  await expect(user(page, 3, "Quiet corner")).toBeVisible();
  await user(page, 2).getByRole("button").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "View Profile", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Message", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("button", { name: "Sound & Signal", exact: true }).click();
  await channels(page).locator("button.shell-channel").filter({ hasText: "The sofa" }).click();
  await expect(stage.getByRole("button", { name: "Show bottom bar", exact: true })).toBeVisible();
  await expect(user(page, 2)).toBeVisible();
  await expect(user(page, 3, "Quiet corner")).toBeVisible();
  expect(errors).toEqual([]);
});

test("speaking outlines follow live avatar shape changes and stay outside the picture mask", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    (window as any).shellHarness.setConnectedParticipants([{ id: 1 }, { id: 2, isSpeaking: true }]),
  );
  const avatar = user(page, 2).locator("[data-avatar-shape]");
  const ring = avatar.locator("[data-avatar-activity]");
  const compactAvatar = page.locator('.modern-call-peer[title="Alice"] [data-avatar-shape]');
  const compactRing = compactAvatar.locator("[data-avatar-activity]");
  for (const [shape, path] of Object.entries(AVATAR_SHAPE_PATHS)) {
    await page.evaluate((avatarShape) => {
      (window as any).shellHarness.emit("user:profile:updated", {
        userId: 2,
        user: { id: 2, username: "alice", displayName: "Alice", avatarShape },
      });
    }, shape);
    await expect(avatar).toHaveAttribute("data-avatar-shape", shape);
    await expect(ring).toHaveAttribute("data-avatar-activity", shape);
    await expect(ring.locator("path")).toHaveAttribute("d", path);
    await expect(compactRing.locator("path")).toHaveAttribute("d", path);
    const compactBounds = (await compactAvatar.boundingBox())!;
    const compactRingBounds = (await compactRing.boundingBox())!;
    expect(compactBounds.width).toBe(compactBounds.height);
    expect(compactRingBounds.width).toBe(compactRingBounds.height);
    const peerBounds = (await page.locator(".modern-call-peers").boundingBox())!;
    expect(compactRingBounds.y).toBeGreaterThanOrEqual(peerBounds.y);
    expect(compactRingBounds.y + compactRingBounds.height).toBeLessThanOrEqual(peerBounds.y + peerBounds.height);
    await expect(ring.locator("path")).toHaveAttribute("vector-effect", "non-scaling-stroke");
    await expect(ring).toHaveCSS("mask-image", "none");
    await expect(ring).toHaveCSS("overflow", "visible");
    await expect(avatar).toHaveCSS("outline-style", "none");
    const pictureBounds = (await avatar.locator('[data-slot="avatar"]').boundingBox())!;
    const ringBounds = (await ring.boundingBox())!;
    expect(ringBounds.x).toBeLessThan(pictureBounds.x);
    expect(ringBounds.y).toBeLessThan(pictureBounds.y);
    expect(ringBounds.width).toBeGreaterThan(pictureBounds.width);
    expect(ringBounds.height).toBeGreaterThan(pictureBounds.height);
  }
  await page.evaluate(() => (window as any).shellHarness.setConnectedParticipants([{ id: 1 }, { id: 2 }]));
  await expect(ring).toHaveCount(0);
});

test("an entrance sound lights its muted owner's profile only while the intro plays", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    (window as any).shellHarness.setConnectedParticipants([
      { id: 1 },
      { id: 2, isMicrophoneEnabled: false, isSpeaking: false, isEntranceSoundPlaying: true },
    ]),
  );
  const person = user(page, 2).getByRole("button");
  await expect(person).toHaveAttribute("data-speaking", "true");
  await expect(person).toHaveAttribute("aria-label", /Playing entrance sound/i);
  await expect(person.locator("[data-avatar-activity]")).toBeVisible();
  await page.evaluate(() =>
    (window as any).shellHarness.setConnectedParticipants([
      { id: 1 },
      { id: 2, isMicrophoneEnabled: false, isSpeaking: false, isEntranceSoundPlaying: false },
    ]),
  );
  await expect(person).not.toHaveAttribute("data-speaking");
  await expect(person).not.toHaveAttribute("aria-label", /Playing entrance sound/i);
  await expect(person.locator("[data-avatar-activity]")).toHaveCount(0);
});

test("Fusion voice participant list fits desktop and narrow channel drawers", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await open(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(user(page, 2)).toBeVisible();
  await expect(user(page, 4)).toBeVisible();
  await expect(user(page, 3, "Quiet corner")).toBeVisible();
  const bounds = (await roster(page).boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
