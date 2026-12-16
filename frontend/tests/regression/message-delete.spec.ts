import { expect, test } from "./test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?chat");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(async () => {
    const control = (window as any).regression;
    control.ownHistory();
    await control.data.selectChannel(30, { refreshHistory: true });
  });
});

test("delete always asks first, and only a shift-click skips the prompt", async ({ page }) => {
  const deleted = () => page.evaluate(() => [...(window as any).regression.deletedMessages]);
  const row = (id: number) => page.locator(`[data-message-id="${id}"]`);
  const clickDelete = async (id: number, modifiers: "Shift"[] = []) => {
    await row(id).hover();
    await row(id).getByTitle("Delete Message").click({ modifiers });
  };
  const dialog = page.getByRole("dialog");

  await clickDelete(6000);
  await expect(dialog).toContainText("Delete message?");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(6000)).toHaveCount(1);
  expect(await deleted()).toEqual([]);

  await clickDelete(6000);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row(6000)).toHaveCount(0);
  expect(await deleted()).toEqual([6000]);

  await clickDelete(6001, ["Shift"]);
  await expect(row(6001)).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(await deleted()).toEqual([6000, 6001]);

  // the right-click menu honours shift the same way as the toolbar
  await row(6002).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete Message" }).click({ modifiers: ["Shift"] });
  await expect(row(6002)).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(await deleted()).toEqual([6000, 6001, 6002]);

  // a shift-click is a one-off, not a remembered choice
  await row(6003).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete Message" }).click();
  await expect(dialog).toContainText("Delete message?");
  expect(await deleted()).toEqual([6000, 6001, 6002]);
});
