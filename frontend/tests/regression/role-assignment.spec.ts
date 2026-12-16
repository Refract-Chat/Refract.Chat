import { test, expect, type Page } from "./test";

async function openRoles(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?review&roleAssignment");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
}

test("role menus block stronger grants and allow removing a stronger role below the moderator", async ({ page }) => {
  await openRoles(page);
  await page.getByRole("button", { name: "Peer roles", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Roles", exact: true }).hover();
  for (const name of ["Owner", "Moderator", "Channel manager"]) {
    await expect(page.getByRole("menuitemcheckbox", { name, exact: true })).toBeDisabled();
  }
  await expect(page.getByRole("menuitemcheckbox", { name: "Member", exact: true })).toBeEnabled();
  const admin = page.getByRole("menuitemcheckbox", { name: "Administrator", exact: true });
  await expect(admin).toBeChecked();
  await expect(admin).toBeEnabled();
  await admin.click();
  await expect(admin).not.toBeChecked();
  await expect(admin).toBeDisabled();
  expect(await page.evaluate(() => (window as any).regression.roleChanges)).toEqual([[1, 2, 7, false]]);
});

test("member role editing blocks stronger grants while preserving and removing existing roles", async ({ page }) => {
  await openRoles(page);
  await page
    .getByRole("button")
    .filter({ has: page.getByText("Moderator", { exact: true }) })
    .click();
  const available = page.getByRole("listbox", { name: "Roles", exact: true });
  await expect(available.getByRole("option", { name: "Administrator", exact: true })).toBeDisabled();
  await expect(available.getByRole("option", { name: "Channel manager", exact: true })).toBeDisabled();
  await available.getByRole("option", { name: "Member", exact: true }).dblclick();
  await page.getByRole("button", { name: "Save roles", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.roleChanges)).toEqual([[1, 1, [5, 6]]]);

  await page.getByRole("button", { name: "Back to members", exact: true }).click();
  await page
    .getByRole("button")
    .filter({ has: page.getByText("peer", { exact: true }) })
    .click();
  await expect(
    page.getByRole("listbox", { name: "Has", exact: true }).getByRole("option", { name: "Administrator" }),
  ).toBeEnabled();
  await page
    .getByRole("listbox", { name: "Roles", exact: true })
    .getByRole("option", { name: "Member", exact: true })
    .dblclick();
  await page.getByRole("button", { name: "Save roles", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.roleChanges)).toContainEqual([1, 2, [7, 6]]);
  await page
    .getByRole("listbox", { name: "Has", exact: true })
    .getByRole("option", { name: "Administrator" })
    .dblclick();
  await page.getByRole("button", { name: "Save roles", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.roleChanges)).toContainEqual([1, 2, [6]]);
});

test("role member editing blocks new administrator holders but allows removing existing holders", async ({ page }) => {
  await openRoles(page);
  await page.getByRole("button", { name: "Edit administrator members", exact: true }).click();
  await page.getByRole("tab", { name: "Members", exact: true }).click();
  const available = page.getByRole("listbox", { name: "Members", exact: true });
  await expect(available.getByRole("option").filter({ has: page.getByText("owner", { exact: true }) })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Add all listed to Have Administrator", exact: true })).toBeDisabled();
  const holders = page.getByRole("listbox", { name: "Have Administrator", exact: true });
  const peer = holders.getByRole("option").filter({ has: page.getByText("peer", { exact: true }) });
  await expect(peer).toBeEnabled();
  await peer.dblclick();
  await page.getByRole("button", { name: "Save members", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.roleChanges)).toEqual([[1, 7, []]]);
});
