import { expect, test } from "./test";

test("typing from a federated person is shown before their profile has loaded", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.getByTestId("typing-indicator")).toBeVisible();
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:typing", {
      channelId: 10,
      typing: [{ userId: 9876, userGuid: "user:remote.example:known", username: "remote-person" }],
      timestamp: Date.now(),
    }),
  );
  await expect(page.getByTestId("typing-indicator")).toHaveText("remote-person is typing...");
  await page.evaluate(() =>
    (window as any).regression.deliver("channel:typing", {
      channelId: 10,
      typing: [],
      timestamp: Date.now(),
    }),
  );
  await expect(page.getByTestId("typing-indicator")).toBeEmpty();
});
