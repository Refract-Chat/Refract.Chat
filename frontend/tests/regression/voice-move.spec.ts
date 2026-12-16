import { test, expect } from "./test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?voice");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(async () => {
    const c = (window as any).regression;
    await c.data.selectServer(1);
    c.voiceParticipant();
  });
});

test("dragging a voice member requests a same-server voice move; text channels reject drops", async ({ page }) => {
  const member = page.locator('[data-voice-user-id="2"]');
  await expect(member).toHaveAttribute("draggable", "true");
  await member.dragTo(page.locator('[data-voice-channel-id="12"]'));
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceMoves)).toEqual([[11, 12, 2]]);
  await member.dragTo(page.getByText("channel-10", { exact: true }));
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceMoves.length)).toBe(1);
});

test("a moved member sees the restricted destination only until temporary access is revoked", async ({ page }) => {
  await page.evaluate(() => (window as any).regression.voiceMove());
  await expect(page.getByText("Restricted voice", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([99]);
  await page.evaluate(() => (window as any).regression.voiceLeave());
  await expect(page.getByText("Restricted voice", { exact: true })).toHaveCount(0);
});

test("stale move events do not pull a client out of another call", async ({ page }) => {
  await page.evaluate(() => (window as any).regression.voiceMove(12));
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
});

test("a call ended by joining another on another device leaves and says why; another device's call is not this one's", async ({
  page,
}) => {
  const left = () => page.evaluate(() => (window as any).regression.voiceLeaves);
  const notice = page.getByText("You joined a call on another device, so this one ended.", { exact: true });
  // every device of the user hears the event: this one is in channel 11, not 12
  await page.evaluate(() => (window as any).regression.voiceDisconnected(12, "joined_elsewhere"));
  await page.evaluate(() => (window as any).regression.voiceDisconnected(11, "joined_elsewhere"));
  await expect.poll(left).toEqual([11]);
  await expect(notice).toBeVisible();
});

test("a moderator's disconnect leaves the call without the other-device notice", async ({ page }) => {
  await page.evaluate(() => (window as any).regression.voiceDisconnected(11));
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceLeaves)).toEqual([11]);
  await expect(page.getByText(/another device/)).toHaveCount(0);
});
