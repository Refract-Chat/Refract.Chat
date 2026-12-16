import { expect, test } from "./test";

test("an administrator registers and activates approval through status checking", async ({ page }) => {
  await page.goto("/tests/regression/push-relay.html");
  const panel = page.getByRole("region", { name: "Mobile push relay" });
  await expect(panel.getByText("Not registered", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Register for pushes" }).click();
  await expect(panel.getByRole("status")).toHaveText("Awaiting relay approval");
  await expect(panel.getByRole("button", { name: "Request new approval" })).toBeDisabled();
  await panel.getByRole("button", { name: "Check status" }).click();
  await expect(panel.getByRole("status")).toHaveText("Awaiting relay approval");
  await page.evaluate(() => {
    (window as any).pushRelayProbe.approved = true;
  });
  await panel.getByRole("button", { name: "Check status" }).click();
  await expect(panel.getByRole("status")).toHaveText("Active");
  await expect(panel.getByText("30 requests and 100 target devices per minute")).toBeVisible();
  await expect(panel.getByText(/^Saved securely/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Request new approval" })).toBeEnabled();
});

test("denial displays the review reason and permits a new request; network failures retain state", async ({ page }) => {
  await page.goto("/tests/regression/push-relay.html");
  const register = page.getByRole("button", { name: "Register for pushes" });
  await expect(register).toBeEnabled();
  await register.click();
  await page.evaluate(() => {
    (window as any).pushRelayProbe.failNext = true;
  });
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(page.getByRole("alert")).toHaveText("The push relay is unavailable. Try again shortly.");
  await expect(page.getByRole("status")).toHaveText("Awaiting relay approval");
  await page.evaluate(() => {
    (window as any).pushRelayProbe.denied = true;
  });
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(page.getByRole("status")).toHaveText("Request denied");
  await expect(page.getByText("Contact the relay operator.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Request new approval" })).toBeEnabled();
});

test("busy actions disable controls and moderators do not load relay credentials", async ({ page }) => {
  await page.goto("/tests/regression/push-relay.html");
  const register = page.getByRole("button", { name: "Register for pushes" });
  await expect(register).toBeEnabled();
  await page.evaluate(() => {
    (window as any).pushRelayProbe.hold = true;
  });
  await register.click();
  await expect(register).toBeDisabled();
  await expect(page.getByRole("button", { name: "Working…" })).toBeDisabled();
  await page.evaluate(() => {
    (window as any).pushRelayProbe.release();
  });
  await expect(page.getByRole("status")).toHaveText("Awaiting relay approval");
  await page.goto("/tests/regression/push-relay.html?mod");
  await expect(page.getByRole("region", { name: "Mobile push relay" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).pushRelayProbe.calls)).toEqual([]);
});
