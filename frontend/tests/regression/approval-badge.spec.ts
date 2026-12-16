import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

const open = async (page: Page, role = "ADMIN") => {
  await page.goto(
    `/tests/regression/shell.html?approvals${role === "ADMIN" ? "&review" : ""}${role === "MOD" ? "&approvalRole=MOD" : ""}`,
  );
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
};
const badge = (page: Page, count: number) =>
  page
    .getByRole("button", { name: "Manage instance", exact: true, includeHidden: true })
    .locator(`[aria-label="${count} pending account approvals"]`);
const requests = (page: Page) => page.evaluate(() => (window as any).shellHarness.approvals.requests());

{
  test("pending approvals badge follows approvals and denials", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await open(page);
    await expect(badge(page, 2)).toBeVisible();
    {
      await page.evaluate(() => {
        (window as any).shellHarness.approvals.deferNext();
        window.dispatchEvent(new Event("focus"));
      });
      await expect.poll(() => page.evaluate(() => (window as any).shellHarness.approvals.isDeferred())).toBe(true);
    }
    await page.getByRole("button", { name: "Manage instance", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Instance Management" });
    await dialog.getByRole("button", { name: /^Approval/ }).click();
    await expect(dialog.getByLabel("2 pending account approvals")).toHaveText("2");
    await dialog.getByRole("button", { name: "approve", exact: true }).first().click();
    await expect(dialog.getByLabel("1 pending account approvals")).toHaveText("1");
    await expect(badge(page, 1)).toHaveText("1");
    {
      // An older background response must not undo an approval made in the dialog.
      await page.evaluate(() => (window as any).shellHarness.approvals.release());
      await expect(badge(page, 1)).toHaveText("1");
    }
    await dialog.getByRole("button", { name: "deny", exact: true }).click();
    await expect(dialog.getByText("no pending approvals", { exact: true })).toBeVisible();
    await expect(dialog.locator('[aria-label$="pending account approvals"]')).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("button", { name: "Manage instance", exact: true })).toBeVisible();
    await expect(page.locator('[aria-label$="pending account approvals"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).shellHarness.approvals.roleUpdates)).toEqual([
      { userId: 100, role: "USER" },
      { userId: 101, role: "DENIED" },
    ]);
    expect(errors).toEqual([]);
  });
}

clockTest(
  "approval badge refreshes on reconnect, focus and visible polling without losing a count on errors",
  async ({ page }) => {
    await open(page);
    await expect(badge(page, 2)).toBeVisible();
    await page.evaluate(() => {
      (window as any).shellHarness.approvals.setCount(3);
      (window as any).shellHarness.reconnect();
    });
    await expect(badge(page, 3)).toBeVisible();
    const before = await requests(page);
    await page.evaluate(() => {
      (window as any).shellHarness.approvals.setCount(0);
      (window as any).shellHarness.approvals.failNext();
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(() => requests(page)).toBe(before + 1);
    await expect(badge(page, 3)).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator('[aria-label$="pending account approvals"]')).toHaveCount(0);
    await page.evaluate(() => (window as any).shellHarness.approvals.setCount(1));
    await page.clock.fastForward(30_001);
    await expect(badge(page, 1)).toBeVisible();
  },
);

clockTest(
  "moderators receive approvals; a late response cannot restore the badge after access is removed",
  async ({ page }) => {
    await open(page, "MOD");
    await expect(badge(page, 2)).toBeVisible();
    await page.evaluate(() => {
      (window as any).shellHarness.approvals.setCount(4);
      (window as any).shellHarness.approvals.deferNext();
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.approvals.isDeferred())).toBe(true);
    await page.evaluate(() => (window as any).shellHarness.approvals.role("USER"));
    await expect(page.getByRole("button", { name: "Manage instance", exact: true })).toHaveCount(0);
    const before = await requests(page);
    await page.evaluate(() => {
      (window as any).shellHarness.approvals.release();
      (window as any).shellHarness.reconnect();
      window.dispatchEvent(new Event("focus"));
    });
    await page.clock.fastForward(60_001);
    expect(await requests(page)).toBe(before);
    expect(await page.evaluate(() => (window as any).shellHarness.pendingApprovalCount)).toBe(0);
    await page.evaluate(() => (window as any).shellHarness.approvals.role("MOD"));
    await expect(badge(page, 4)).toBeVisible();
  },
);

clockTest("ordinary users never request admin approval data", async ({ page }) => {
  await open(page, "USER");
  await page.evaluate(() => {
    (window as any).shellHarness.reconnect();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(60_001);
  expect(await requests(page)).toBe(0);
  await expect(page.getByRole("button", { name: "Manage instance", exact: true })).toHaveCount(0);
  await expect(page.locator('[aria-label$="pending account approvals"]')).toHaveCount(0);
});

test("editing a pending user's role also updates the shared badge", async ({ page }) => {
  await open(page, "MOD");
  await expect(badge(page, 2)).toBeVisible();
  await page.getByRole("button", { name: "Manage instance", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Instance Management" });
  await dialog.getByRole("button", { name: "Users", exact: true }).click();
  const row = dialog.getByRole("listitem").filter({ has: page.getByText("applicant-1", { exact: true }) });
  await row.getByRole("button", { name: "Manage applicant-1", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Manage applicant-1", exact: true });
  await editor.getByRole("combobox", { name: "Instance role", exact: true }).click();
  await page.getByRole("option", { name: "User", exact: true }).click();
  await editor.getByRole("button", { name: "Save role", exact: true }).click();
  await expect(badge(page, 1)).toHaveText("1");
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: /^Approval/ }).click();
  await expect(dialog.getByLabel("1 pending account approvals")).toHaveText("1");
  await expect(dialog.getByText("applicant-1", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("applicant-2", { exact: true })).toBeVisible();
});
