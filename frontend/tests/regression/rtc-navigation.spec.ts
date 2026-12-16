import { test, expect } from "./test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?rtc");
  await expect(page.getByRole("button", { name: "Select first voice" })).toBeVisible();
});

test("moderator moves do not trigger auto-join back to the selected source", async ({ page }) => {
  await page.getByRole("button", { name: "Select first voice" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(1);
  await page.evaluate(() => (window as any).regression.resolveToken(11));
  await expect(page.getByTestId("rtc-channel")).toHaveText("11");
  await page.getByRole("button", { name: "Moderator move" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(2);
  await page.evaluate(() => (window as any).regression.resolveToken(12));
  await expect(page.getByTestId("rtc-channel")).toHaveText("12");
  expect(await page.evaluate(() => (window as any).regression.rtcRequests.map((r: any) => r.channelId))).toEqual([
    11, 12,
  ]);
});

test("an initial voice selection survives Strict Mode effect replay with one request", async ({ page }) => {
  await page.goto("/tests/regression/index.html?rtc&initialVoice");
  await expect.poll(() => page.evaluate(() => (window as any).regression?.rtcRequests.length)).toBe(1);
  await page.evaluate(() => (window as any).regression.resolveToken(11));
  await expect(page.getByTestId("rtc-channel")).toHaveText("11");
  expect(await page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(1);
});

test("leaving while the token loads prevents a late reconnect", async ({ page }) => {
  await page.getByRole("button", { name: "Select first voice" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(1);
  await page.getByRole("button", { name: "Leave voice" }).click();
  await page.evaluate(() => (window as any).regression.resolveToken(11));
  await expect(page.getByTestId("rtc-channel")).toHaveText("none");
  await expect(page.getByTestId("rtc-token")).toHaveText("none");
  expect(await page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(1);
});

test("rapid channel choices keep the newest token even when requests finish out of order", async ({ page }) => {
  await page.getByRole("button", { name: "Select first voice" }).click();
  await page.getByRole("button", { name: "Select second voice" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(2);
  await page.evaluate(() => {
    const c = (window as any).regression;
    c.resolveToken(12);
    c.resolveToken(11);
  });
  await expect(page.getByTestId("rtc-channel")).toHaveText("12");
  await expect(page.getByTestId("rtc-token")).toHaveText("token-12");
});

test("another device taking over clears the old call and allows rejoining the same channel", async ({ page }) => {
  await page.getByRole("button", { name: "Select first voice" }).click();
  await page.evaluate(() => (window as any).regression.resolveToken(11));
  await page.getByRole("button", { name: "Connect room", exact: true }).click();
  await page.getByRole("button", { name: "Joined on mobile" }).click();
  await expect(page.getByTestId("rtc-channel")).toHaveText("none");
  await expect(page.getByTestId("rtc-token")).toHaveText("none");
  // Neither automatically reclaim the call nor revoke access now held by the phone.
  expect(await page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).regression.rtcReleaseRequests)).toEqual([]);
  await page.getByRole("button", { name: "Rejoin selected voice" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.rtcRequests.length)).toBe(2);
  await page.evaluate(() => (window as any).regression.resolveToken(11));
  await expect(page.getByTestId("rtc-channel")).toHaveText("11");
  await expect(page.getByTestId("rtc-token")).toHaveText("token-11");
});

test("the old room disconnecting after a channel switch cannot clear the new call", async ({ page }) => {
  await page.getByRole("button", { name: "Select first voice" }).click();
  await page.evaluate(() => (window as any).regression.resolveToken(11));
  await page.getByRole("button", { name: "Connect room", exact: true }).click();
  await page.getByRole("button", { name: "Select second voice" }).click();
  await page.evaluate(() => (window as any).regression.resolveToken(12));
  await expect(page.getByTestId("rtc-channel")).toHaveText("12");
  await page.getByRole("button", { name: "Joined on mobile" }).click();
  await expect(page.getByTestId("rtc-channel")).toHaveText("12");
  await expect(page.getByTestId("rtc-token")).toHaveText("token-12");
});
