import { expect, test } from "./test";

test("a media handover keeps the right server conversation mounted while its own scope loads", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/regression/shell.html?voice&review&cameraFocus&privateCall=30&serverIcon");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.evaluate(() => (window as any).shellHarness.select(10, 1));
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  await expect(primary.getByText("Message 1000", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Split view", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Open in split view" })
    .getByRole("button", { name: "art-room in Sound & Signal", exact: true })
    .click();
  await expect(secondary.getByText("Message 1300", { exact: true })).toBeVisible();
  const composer = secondary.locator('[contenteditable="true"]');
  await composer.fill("Keep my server conversation draft");
  await composer.evaluate((node) => {
    (window as any).retainedServerComposer = node;
  });
  const resizer = page.getByRole("separator", { name: "Resize conversations", exact: true });
  await resizer.press("ArrowLeft");
  await expect(resizer).toHaveAttribute("aria-valuenow", "45");

  // This pane has used the main server's list so far. Its independent list
  // must now load without replacing the mounted reader with a loading screen.
  await page.evaluate(() => (window as any).shellHarness.deferServerChannels(1));
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  const more = controls.getByRole("button", { name: "More call controls", exact: true });
  if (await more.isVisible()) await more.click();
  await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const harness = (window as any).shellHarness;
        return [harness.selectedChannelId, harness.selectedServerId];
      }),
    )
    .toEqual([30, null]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingServerChannelLoads())).toContain(1);
  await expect(primary.locator('[data-stage-source="camera"] video[data-video-identity="local"]')).toBeVisible();

  const expectRetained = async () => {
    await expect(secondary.getByText("Message 1300", { exact: true })).toBeVisible();
    await expect(composer).toHaveText("Keep my server conversation draft");
    expect(await composer.evaluate((node) => node === (window as any).retainedServerComposer)).toBe(true);
    await expect(resizer).toHaveAttribute("aria-valuenow", "45");
  };
  await expectRetained();
  await page.evaluate(() => (window as any).shellHarness.releaseServerChannels(1));
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingServerChannelLoads())).toEqual([]);
  await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
  });
  await expectRetained();

  // A fresh authoritative list still removes a channel that is no longer
  // available; the handover snapshot must not keep it alive indefinitely.
  await page.evaluate(() =>
    (window as any).shellHarness.emit("server:channels:updated", { serverId: 1, channels: [], categories: [] }),
  );
  await expect(secondary.getByText("This conversation is no longer available.", { exact: true })).toBeVisible();
  await expect(composer).toHaveCount(0);
});
