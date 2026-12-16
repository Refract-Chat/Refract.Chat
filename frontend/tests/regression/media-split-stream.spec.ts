import { expect, test } from "./test";
import { dropOnConversation } from "./layout-drag";

for (const call of [
  { name: "the call already on the right", query: "&privateCall=30", main: 31, right: 30, person: "Alice", id: 30 },
  { name: "the collapsed call on the right", query: "&privateCall=30", main: 31, right: 30, person: "Alice", id: 30 },
  { name: "another conversation on the right", query: "", main: 30, right: 31, person: "Nora", id: 11 },
]) {
  for (const action of ["viewing", "hosting"] as const) {
    test(`${action} a stream takes over only the left pane with ${call.name}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/tests/regression/shell.html?voice&review${call.query}`);
      await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
      await page.evaluate((channelId) => (window as any).shellHarness.select(channelId), call.main);
      const primary = page.getByRole("region", { name: "Main conversation", exact: true });
      const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
      await expect(primary.getByText(`Message ${call.main * 100}`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Split view", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Open in split view" })
        .getByRole("button", { name: call.person, exact: true })
        .click();
      await expect(secondary.getByText(`Message ${call.right * 100}`, { exact: true })).toBeVisible();
      const rightCollapsed = call.name.includes("collapsed");
      if (rightCollapsed) {
        await secondary.getByRole("button", { name: "Collapse call view", exact: true }).click();
        await expect(secondary.getByRole("button", { name: "Expand call view", exact: true })).toBeVisible();
      }
      const composer = secondary.locator('[contenteditable="true"]');
      await composer.fill("Keep the right conversation and draft");
      await composer.evaluate((node) => {
        (window as any).streamRightComposer = node;
      });
      const resizer = page.getByRole("separator", { name: "Resize conversations", exact: true });
      await resizer.press("ArrowLeft");
      await expect(resizer).toHaveAttribute("aria-valuenow", "45");

      await page.evaluate(
        async ({ action, channelId }) => {
          const harness = (window as any).shellHarness;
          if (action === "viewing") await harness.viewStream(channelId, "target");
          else harness.hostStream(channelId);
        },
        { action, channelId: call.id },
      );
      await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(call.id);
      const identity = action === "viewing" ? "target" : "local";
      const stream = primary.locator(`[data-stage-source="screen"] video[data-video-identity="${identity}"]`);
      await expect(stream).toBeVisible();
      await page.evaluate(async () => {
        for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
      });
      await expect(stream).toBeVisible();
      await expect(secondary.getByText(`Message ${call.right * 100}`, { exact: true })).toBeVisible();
      await expect(composer).toHaveText("Keep the right conversation and draft");
      expect(await composer.evaluate((node) => node === (window as any).streamRightComposer)).toBe(true);
      await expect(resizer).toHaveAttribute("aria-valuenow", "45");

      if (rightCollapsed) {
        await expect(secondary.getByRole("button", { name: "Expand call view", exact: true })).toBeVisible();
        await expect(secondary.locator("[data-call-stage]")).toHaveCount(0);
      }
      if (action === "viewing" && call.right === call.id && !rightCollapsed) {
        const targetSubscriptions = () =>
          page.evaluate(() =>
            (window as any).shellHarness.stream
              .snapshot()
              .actions.filter((entry: unknown[]) => entry[0] === "subscription" && entry[1] === "target"),
          );
        const before = await targetSubscriptions();
        await secondary.getByRole("button", { name: "Back to orbit", exact: true }).click();
        await expect(secondary.locator("[data-stage-layout]")).toHaveAttribute("data-stage-layout", "orbit");
        await expect(stream).toBeVisible();
        expect(await targetSubscriptions()).toEqual(before);
      }
    });
  }
}

test("dropping a stream's mini window on a conversation opens the call beside it on that stream", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/regression/shell.html?voice&review&floating");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
  const selected = () => page.evaluate(() => (window as any).shellHarness.selectedChannelId);
  await page.evaluate(() => (window as any).shellHarness.viewStream(11, "target"));
  await expect.poll(selected).toBe(11);
  const stream = primary.locator('[data-stage-source="screen"] video[data-video-identity="target"]');
  await expect(stream).toBeVisible();

  await page.evaluate(() => (window as any).shellHarness.select(30));
  await expect(primary.getByText("Message 3000", { exact: true })).toBeVisible();
  const player = page.locator("[data-floating-stream]");
  await expect(player.locator('video[data-video-identity="target"]')).toBeVisible();

  await dropOnConversation(page, player, primary);
  await expect.poll(selected).toBe(11);
  await expect(stream).toBeVisible();
  await expect(secondary.getByText("Message 3000", { exact: true })).toBeVisible();
  await expect(player).toHaveCount(0);
});
