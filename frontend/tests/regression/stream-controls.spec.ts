import { expect, test, type Page } from "./test";
import type { WatchingMessage } from "../../src/lib/streamViewers";

declare global {
  interface Window {
    streamViewerProbe: {
      ready(): boolean;
      sounds(): string[];
      sent(): WatchingMessage[];
      join(identity: string): void;
      report(identity: string, watching: string[], flags?: Pick<WatchingMessage, "sync" | "snapshot">): void;
      leave(identity: string): void;
      connection(connected: boolean): void;
      share(sid: string | null): void;
    };
  }
}

const fixture = "/tests/regression/stream-controls.html";
// a roomy window, so the call panel is full size with its media controls showing
test.use({ viewport: { width: 1400, height: 1000 } });
const state = async (page: Page) => JSON.parse((await page.getByTestId("state").textContent())!);

test("end stream sits above leaving the call and leaves the call connected", async ({ page }) => {
  await page.goto(fixture);
  const end = page.getByRole("button", { name: "End stream", exact: true });
  const disconnect = page.getByRole("button", { name: "Disconnect", exact: true });
  const endBounds = await end.boundingBox();
  const disconnectBounds = await disconnect.boundingBox();
  expect(endBounds!.y + endBounds!.height).toBeLessThanOrEqual(disconnectBounds!.y);
  await end.click();
  await expect(end).toBeHidden();
  await expect(disconnect).toBeVisible();
  expect((await state(page)).actions).toEqual([["stop"]]);
  expect((await state(page)).isConnected).toBe(true);
});

test("right-click end stream changes quality and frame rate without stopping or opening call settings", async ({
  page,
}) => {
  await page.goto(fixture);
  const end = page.getByRole("button", { name: "End stream", exact: true });
  await end.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Input device" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: /^Quality/ }).hover();
  await page.getByRole("menuitemradio", { name: "1440p", exact: true }).click();
  await end.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Frame rate/ }).hover();
  await page.getByRole("menuitemradio", { name: "60 FPS", exact: true }).click();
  expect((await state(page)).actions).toEqual([
    ["apply", { quality: "1440p" }],
    ["apply", { frameRate: 60 }],
  ]);
  expect((await state(page)).isScreenSharing).toBe(true);
});

test("own preview exposes profile changes and stop stream on right-click", async ({ page }) => {
  await page.goto(fixture);
  await page.locator("[data-stage-tile]").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Quality/ }).hover();
  await expect(page.getByRole("menuitemradio", { name: "1080p", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "720p", exact: true }).click();
  await page.locator("[data-stage-tile]").click({ button: "right" });
  await page.getByRole("menuitem", { name: "End stream", exact: true }).click();
  expect((await state(page)).actions).toEqual([["apply", { quality: "720p" }], ["stop"]]);
  await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
});

test("remote preview keeps viewer volume and watching controls without local publishing controls", async ({ page }) => {
  await page.goto(`${fixture}?remote`);
  const stage = page.locator("[data-stage-tile]");
  await stage.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Quality/ })).toHaveCount(0);
  // the viewer menu is modal; close it so the tile's own controls are reachable
  await page.keyboard.press("Escape");
  await stage.hover();
  await expect(stage.getByRole("button", { name: "Stream settings", exact: true })).toHaveCount(0);
  await stage.getByRole("button", { name: "Mute stream", exact: true }).click();
  // receiving it is the stage's to change (stream-focus.spec); the tile offers it back as a card
  await stage.getByRole("button", { name: "Stop watching stream", exact: true }).click();
  await expect(stage.locator("video")).toHaveCount(0);
  await stage.getByRole("button", { name: "Watch stream", exact: true }).click();
  await expect(stage.locator("video")).toHaveCount(1);
  expect((await state(page)).actions.map((action: unknown[]) => action[0])).toEqual(["volume"]);
});

test("fullscreen stream settings and nested choices remain inside the fullscreen element", async ({ page }) => {
  await page.goto(fixture);
  const tile = page.locator("[data-stage-tile]");
  // the stage goes full screen, not the tile, so its menus open inside the stage
  const stage = page.getByTestId("stage");
  await tile.hover();
  await page.getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("data-testid"))).toBe("stage");
  await tile.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Frame rate/ }).hover();
  await expect(stage.getByRole("menuitemradio", { name: "60 FPS", exact: true })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "60 FPS", exact: true }).click();
  await stage.getByRole("button", { name: "Stream settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Quality", exact: true }).click();
  await expect(stage.getByRole("option", { name: "720P", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "720P", exact: true }).click();
  await page.getByRole("button", { name: "Apply Settings", exact: true }).click();
  expect((await state(page)).screenShareSettings).toMatchObject({ quality: "720p", frameRate: 60 });
});

test("failed settings stay open and leave selected settings unchanged", async ({ page }) => {
  await page.goto(`${fixture}?fail`);
  const settings = page.getByTestId("call-bar").getByRole("button", { name: "Stream settings", exact: true });
  // the popover loads after the button draws, and until it has the button does nothing
  await expect(settings).toHaveAttribute("aria-haspopup", "dialog");
  await settings.click();
  await page.getByRole("combobox", { name: "Quality", exact: true }).click();
  await page.getByRole("option", { name: "1440P", exact: true }).click();
  await page.getByRole("button", { name: "Apply Settings", exact: true }).click();
  await expect(page.getByText("Capture settings were rejected.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply Settings", exact: true })).toBeEnabled();
  expect((await state(page)).screenShareSettings.quality).toBe("1080p");
});

test("change window is offered from the stream's right-click menu and its settings", async ({ page }) => {
  await page.goto(fixture);
  const end = page.getByRole("button", { name: "End stream", exact: true });
  await end.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Change window", exact: true }).click();
  await expect.poll(async () => (await state(page)).actions).toEqual([["switch"]]);
  await page.getByTestId("call-bar").getByRole("button", { name: "Stream settings", exact: true }).click();
  await page.getByRole("button", { name: "Change window", exact: true }).click();
  // the popover gets out of the way of the picker
  await expect(page.getByRole("button", { name: "Apply Settings", exact: true })).toHaveCount(0);
  expect((await state(page)).actions).toEqual([["switch"], ["switch"]]);
  expect((await state(page)).isScreenSharing).toBe(true);
});

test("stream audience cues announce new viewers and departures without duplicate or other-stream sounds", async ({
  page,
}) => {
  await page.goto(`${fixture}?viewers`);
  await expect.poll(() => page.evaluate(() => window.streamViewerProbe?.ready())).toBe(true);
  const sounds = () => page.evaluate(() => window.streamViewerProbe.sounds());
  await page.evaluate(() => {
    const probe = window.streamViewerProbe;
    probe.report("existing", ["host"], { snapshot: true });
  });
  expect(await sounds()).toEqual([]);
  await expect.poll(async () => (await state(page)).streamViewers).toEqual({ host: ["existing"] });

  await page.evaluate(() => {
    const probe = window.streamViewerProbe;
    probe.join("new-viewer");
    // A new participant can already be watching when their first packet arrives.
    probe.report("new-viewer", ["host"], { sync: true });
    probe.report("new-viewer", ["host"]);
    probe.report("new-viewer", ["host"], { sync: true });
  });
  expect(await sounds()).toEqual(["streamJoin"]);
  expect(await page.evaluate(() => window.streamViewerProbe.sent().at(-1))).toMatchObject({ snapshot: true });
  await expect.poll(async () => (await state(page)).streamViewers.host).toEqual(["existing", "new-viewer"]);

  await page.evaluate(() => {
    const probe = window.streamViewerProbe;
    probe.report("new-viewer", ["existing"]);
    probe.report("new-viewer", []);
    probe.leave("new-viewer");
    probe.leave("existing");
  });
  expect(await sounds()).toEqual(["streamJoin", "streamLeave", "streamLeave"]);
  await expect.poll(async () => (await state(page)).streamViewers).toEqual({});
});

test("reconnect and capture replacement restore audience silently, and ending a stream has no departure burst", async ({
  page,
}) => {
  await page.goto(`${fixture}?viewers`);
  await expect.poll(() => page.evaluate(() => window.streamViewerProbe?.ready())).toBe(true);
  const sounds = () => page.evaluate(() => window.streamViewerProbe.sounds());
  await page.evaluate(() => {
    const probe = window.streamViewerProbe;
    probe.report("existing", ["host"], { snapshot: true });
    probe.join("new-viewer");
    probe.report("new-viewer", ["host"]);
    probe.connection(false);
    probe.connection(true);
    // Older clients may omit the snapshot flag; the reconnect baseline is quiet too.
    probe.report("existing", ["host"]);
    probe.report("new-viewer", ["host"], { snapshot: true });
  });
  expect(await sounds()).toEqual(["streamJoin"]);
  await expect.poll(async () => (await state(page)).streamViewers.host).toEqual(["existing", "new-viewer"]);

  const sentBefore = await page.evaluate(() => window.streamViewerProbe.sent().length);
  await page.evaluate(() => window.streamViewerProbe.share("replacement"));
  expect(await page.evaluate(() => window.streamViewerProbe.sent().length)).toBe(sentBefore + 1);
  expect(await page.evaluate(() => window.streamViewerProbe.sent().at(-1))).toMatchObject({ sync: true });
  await page.evaluate(() => {
    const probe = window.streamViewerProbe;
    probe.report("existing", ["host"], { snapshot: true });
    probe.report("new-viewer", ["host"], { snapshot: true });
  });
  await expect.poll(async () => (await state(page)).streamViewers.host).toEqual(["existing", "new-viewer"]);
  expect(await sounds()).toEqual(["streamJoin"]);

  await page.evaluate(() => {
    const probe = window.streamViewerProbe;
    probe.share(null);
    probe.report("existing", []);
    probe.leave("new-viewer");
    probe.share("next-share");
    probe.join("next-viewer");
    probe.report("next-viewer", ["host"]);
  });
  expect(await sounds()).toEqual(["streamJoin", "streamJoin"]);
});

test("your own stream shows what it sends against what you chose, and flags a share held back", async ({ page }) => {
  await page.goto(`${fixture}?stats&cpu`);
  const badge = page.getByRole("button", { name: "60 frames per second, 6.0 Mb/s, held back", exact: true });
  await expect(badge).toBeVisible();
  await badge.hover();
  const details = page.locator("[data-stream-stats]");
  await expect(details).toContainText("Sending");
  await expect(details).toContainText("1920×1080");
  await expect(details).toContainText("H264");
  await expect(details).toContainText("Hardware (MediaFoundationVideoEncodeAccelerator)");
  await expect(details).toContainText("1080p · 30 fps");
  await expect(details).toContainText("Held back by the processor.");
});

test("a stream being watched shows what is received", async ({ page }) => {
  await page.goto(`${fixture}?stats&remote`);
  const badge = page.getByRole("button", { name: "60 frames per second, 6.0 Mb/s", exact: true });
  await expect(badge).toBeVisible();
  await badge.focus();
  const details = page.locator("[data-stream-stats]");
  await expect(details).toContainText("Receiving");
  await expect(details).toContainText("Hardware (D3D11VideoDecoder)");
  await expect(details).toContainText("Packet loss");
  await expect(details).not.toContainText("Chosen");
});
