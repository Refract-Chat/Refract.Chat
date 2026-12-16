import { expect, test, type Locator, type Page } from "./test";

const management = (page: Page) => page.getByRole("dialog", { name: "Instance Management" });
const row = (page: Page, username: string) =>
  management(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: `Manage ${username}`, exact: true }) });
const manage = async (page: Page, username: string) => {
  await row(page, username)
    .getByRole("button", { name: `Manage ${username}`, exact: true })
    .click();
  return page.getByRole("dialog", { name: `Manage ${username}`, exact: true });
};
// the app's selects open a list of options; these pick from one and read one
const choose = async (page: Page, scope: Locator, label: string, option: string) => {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};
const optionsOf = async (page: Page, scope: Locator, label: string) => {
  const select = scope.getByRole("combobox", { name: label, exact: true });
  const current = ((await select.textContent()) ?? "").trim();
  await select.click();
  await expect(page.getByRole("option").first()).toBeVisible();
  const names = await page.getByRole("option").allTextContents();
  // choosing what is already chosen closes the list; Escape would close the dialog under it as well, because
  // the select package carries its own copy of the layer stack that dialogs use
  await page.getByRole("option", { name: current, exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(0);
  return names;
};
const calls = (page: Page) => page.evaluate(() => (window as any).shellHarness.adminUsers.calls);
const listed = (page: Page) => management(page).getByRole("listitem").locator("p.font-semibold").allTextContents();
const open = async (page: Page, role = "ADMIN") => {
  await page.goto(`/tests/regression/shell.html?adminUsers&${role === "MOD" ? "approvalRole=MOD" : "review"}`);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "Manage instance", exact: true }).click();
  await management(page).getByRole("button", { name: "Users", exact: true }).click();
  await expect(row(page, "alice")).toBeVisible();
};

test("single deletion requires confirmation and excludes the current account", async ({ page }) => {
  await open(page);
  await expect(management(page)).toHaveAccessibleDescription("Manage instance members, shared content and settings.");
  await expect(management(page).getByRole("checkbox", { name: "Select owner", exact: true })).toBeDisabled();
  // your own account opens for a look, with nothing to change about it
  const self = await manage(page, "owner");
  await expect(self.getByText("This is your account", { exact: true })).toBeVisible();
  await expect(self.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(self.getByLabel("Instance role")).toHaveCount(0);
  await self.getByRole("button", { name: "Done", exact: true }).click();

  let editor = await manage(page, "alice");
  await editor.getByRole("button", { name: "Delete", exact: true }).click();
  let confirm = page.getByRole("dialog", { name: "Delete alice?", exact: true });
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await calls(page)).toEqual([]);
  // cancelling leaves her editor open; the list behind it is hidden from assistive technology until it closes
  editor = page.getByRole("dialog", { name: "Manage alice", exact: true });
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "Delete", exact: true }).click();
  confirm = page.getByRole("dialog", { name: "Delete alice?", exact: true });
  await confirm.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await expect(row(page, "alice")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Manage alice", exact: true })).toHaveCount(0);
  expect(await calls(page)).toEqual([{ method: "delete", ids: [2] }]);
});

test("filtered bulk role edits update the users, approval badge and approval list together", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  await choose(page, dialog, "Show users with this role", "Awaiting approval");
  await dialog.getByRole("checkbox", { name: "Select visible users", exact: true }).check();
  await expect(dialog.getByText("2 selected", { exact: true })).toBeVisible();
  await choose(page, dialog, "Role for selected users", "User");
  await dialog.getByRole("button", { name: "Change selected roles", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Change 2 selected users' roles?", exact: true });
  await confirm.getByRole("button", { name: "Change roles", exact: true }).click();
  await expect(dialog.getByText("0 selected", { exact: true })).toBeVisible();
  await expect(dialog.getByText("no users match those filters", { exact: true })).toBeVisible();
  expect(await calls(page)).toEqual([{ method: "roles", ids: [100, 101], value: "USER" }]);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingApprovalCount)).toBe(0);
  // an admin's activity page is the analytics dashboard, which brings its own totals
  expect(await page.evaluate(() => (window as any).shellHarness.adminUsers.reads.stats)).toBe(0);
  await dialog.getByRole("button", { name: /^Approval/ }).click();
  await expect(dialog.getByText("no pending approvals", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Users", exact: true }).click();
  await choose(page, dialog, "Show users with this role", "User");
  await expect(row(page, "applicant-1").getByText("User", { exact: true })).toBeVisible();
});

test("bulk deletion retains selected users after failure and allows a confirmed retry", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  await choose(page, dialog, "Show users with this role", "Awaiting approval");
  await dialog.getByRole("checkbox", { name: "Select visible users", exact: true }).check();
  await page.evaluate(() =>
    (window as any).shellHarness.adminUsers.failNext("Transfer server ownership before deleting these users."),
  );
  await dialog.getByRole("button", { name: "Delete selected", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete 2 users?", exact: true })
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toHaveText("Transfer server ownership before deleting these users.");
  await expect(dialog.getByText("2 selected", { exact: true })).toBeVisible();
  await expect(row(page, "applicant-1")).toBeVisible();
  await dialog.getByRole("button", { name: "Delete selected", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete 2 users?", exact: true })
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(dialog.getByText("0 selected", { exact: true })).toBeVisible();
  await expect(row(page, "applicant-1")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.pendingApprovalCount)).toBe(0);
  expect(await calls(page)).toEqual([
    { method: "deleteMany", ids: [100, 101] },
    { method: "deleteMany", ids: [100, 101] },
  ]);
});

test("moderators can mass edit ordinary accounts but cannot rename, delete or select admins", async ({ page }) => {
  await open(page, "MOD");
  const dialog = management(page);
  await expect(dialog.getByRole("button", { name: /Delete/ })).toHaveCount(0);
  await expect(dialog.getByRole("checkbox", { name: "Select other-admin", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("checkbox", { name: "Select owner", exact: true })).toBeDisabled();
  // when someone was last seen is for admins only
  expect(await optionsOf(page, dialog, "Sort users by")).not.toContain("Seen recently");
  const editor = await manage(page, "alice");
  await expect(editor.getByLabel("Username", { exact: true })).toHaveCount(0);
  // memberships and addresses are personal data
  await expect(editor.getByRole("tab")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "IP ban" })).toHaveCount(0);
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await choose(page, dialog, "Show users from this origin", "This instance");
  await dialog.getByRole("checkbox", { name: "Select visible users", exact: true }).check();
  await expect(dialog.getByText("4 selected", { exact: true })).toBeVisible();
  expect(await optionsOf(page, dialog, "Role for selected users")).not.toContain("Instance admin");
  await choose(page, dialog, "Role for selected users", "Moderator");
  await dialog.getByRole("button", { name: "Change selected roles", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Change 4 selected users' roles?", exact: true })
    .getByRole("button", { name: "Change roles", exact: true })
    .click();
  await expect(dialog.getByText("0 selected", { exact: true })).toBeVisible();
  const [change] = await calls(page);
  expect(change).toMatchObject({ method: "roles", value: "MOD" });
  expect([...change.ids].sort((a: number, b: number) => a - b)).toEqual([2, 3, 100, 101]);
});

test("bulk operations block duplicate actions and keep an actionable refresh error", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  await dialog.getByRole("checkbox", { name: "Select alice", exact: true }).check();
  await page.evaluate(() => {
    (window as any).shellHarness.adminUsers.holdNext();
    (window as any).shellHarness.adminUsers.failRefresh();
  });
  await dialog.getByRole("button", { name: "Delete selected", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete alice?", exact: true })
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(dialog.getByText("Updating users...", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Delete selected", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("checkbox", { name: "Select nora", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).shellHarness.adminUsers.release());
  await expect(row(page, "alice")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toContainText("Couldn't refresh the user list.");
  await expect(row(page, "nora")).toBeVisible();
  await dialog.getByRole("button", { name: "Refresh users", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(await calls(page)).toEqual([{ method: "delete", ids: [2] }]);
});

test("changing filters clears selection and bulk selection caps requests at 100 users", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  await dialog.getByRole("checkbox", { name: "Select alice", exact: true }).check();
  await dialog.getByRole("searchbox").fill("nora");
  await expect(dialog.getByText("0 selected", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Delete selected", exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).shellHarness.adminUsers.addUsers(101));
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Manage instance", exact: true }).click();
  await dialog.getByRole("button", { name: "Users", exact: true }).click();
  await dialog.getByRole("searchbox").fill("extra-");
  await dialog.getByRole("checkbox", { name: "Select first 100 visible users", exact: true }).check();
  await expect(dialog.getByText("100 selected", { exact: true })).toBeVisible();
  // a page holds a hundred; the next one starts with the account that missed the cap
  await expect(dialog.getByRole("checkbox", { name: "Select extra-100", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Show 1 more (1 left)", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "Select extra-100", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Clear selection", exact: true }).click();
  await expect(dialog.getByText("0 selected", { exact: true })).toBeVisible();
});

test("filters narrow the list by where an account is from, bans and blocks, and clear again", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  await choose(page, dialog, "Show users from this origin", "Other instances");
  await expect(row(page, "bob@remote.example")).toBeVisible();
  await expect(row(page, "carol@far.example")).toBeVisible();
  await expect(row(page, "alice")).toHaveCount(0);
  await expect(dialog.getByText("2 of 8 users", { exact: true })).toBeVisible();
  await choose(page, dialog, "Show users from this origin", "From far.example");
  await expect(row(page, "bob@remote.example")).toHaveCount(0);
  await expect(row(page, "carol@far.example")).toBeVisible();
  await dialog.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(dialog.getByText("8 users", { exact: true })).toBeVisible();

  await choose(page, dialog, "Show users with bans or blocks", "With server bans");
  await expect.poll(() => listed(page)).toEqual(["nora"]);
  await choose(page, dialog, "Show users with bans or blocks", "Blocked by others");
  await expect.poll(() => listed(page)).toEqual(["nora"]);
  await dialog.getByRole("button", { name: "Clear filters", exact: true }).click();
  await dialog.getByRole("searchbox").fill("far.example");
  await expect.poll(() => listed(page)).toEqual(["carol"]);
});

test("sorting orders by a count or by name in either direction", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  // counts start with the most
  await choose(page, dialog, "Sort users by", "Most server bans");
  await expect.poll(async () => (await listed(page))[0]).toBe("nora");
  await choose(page, dialog, "Sort users by", "Name A–Z");
  await expect.poll(async () => (await listed(page))[0]).toBe("alice");
  await choose(page, dialog, "Sort users by", "Name Z–A");
  await expect.poll(async () => (await listed(page))[0]).toBe("owner");
});

test("people from other instances can only be allowed or denied", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  // their origin shows as a globe, and its name slides out when pointed at
  const origin = row(page, "bob@remote.example").getByTitle("Federated from remote.example", { exact: true });
  const originName = origin.getByText("remote.example", { exact: true });
  await expect(origin).toBeVisible();
  await expect(originName).toBeHidden();
  await origin.hover();
  await expect(originName).toBeVisible();

  const editor = await manage(page, "bob@remote.example");
  await expect(editor.getByText(/They manage it; here you can only allow or deny them/)).toBeVisible();
  expect(await optionsOf(page, editor, "Instance role")).toEqual(["User", "Denied"]);
  for (const name of ["IP ban", "Delete", "Reset profile"]) {
    await expect(editor.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await expect(editor.getByRole("tab", { name: "Addresses" })).toHaveCount(0);
  await choose(page, editor, "Instance role", "Denied");
  await editor.getByRole("button", { name: "Save role", exact: true }).click();
  await expect(editor.getByRole("combobox", { name: "Instance role", exact: true })).toHaveText("Denied");
  expect(await calls(page)).toEqual([{ method: "role", ids: [6], value: "DENIED" }]);
  await editor.getByRole("button", { name: "Done", exact: true }).click();

  // in a group with one of them, ADMIN and MOD drop out and deleting is off
  await dialog.getByRole("checkbox", { name: "Select alice", exact: true }).check();
  await dialog.getByRole("checkbox", { name: "Select carol@far.example", exact: true }).check();
  expect(await optionsOf(page, dialog, "Role for selected users")).toEqual(["User", "Denied"]);
  await expect(dialog.getByRole("button", { name: "Delete selected", exact: true })).toBeDisabled();
});

test("an admin is made one account at a time, after typing the username", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  // no shortcut in the list, and no way to hand it to a group
  await expect(row(page, "alice").getByRole("button", { name: /admin/i })).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "Select alice", exact: true }).check();
  expect(await optionsOf(page, dialog, "Role for selected users")).not.toContain("Instance admin");
  await dialog.getByRole("button", { name: "Clear selection", exact: true }).click();

  const editor = await manage(page, "alice");
  await choose(page, editor, "Instance role", "Instance admin");
  await editor.getByRole("button", { name: "Make admin...", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Make alice an instance admin?", exact: true });
  const button = confirm.getByRole("button", { name: "Make admin", exact: true });
  await expect(button).toBeDisabled();
  await confirm.getByLabel(/Type alice to confirm/).fill("alic");
  await expect(button).toBeDisabled();
  expect(await calls(page)).toEqual([]);
  await confirm.getByLabel(/Type alice to confirm/).fill("alice");
  await button.click();
  // her editor stays open after saving, and hides the list behind it; Done waits for the save to finish
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(row(page, "alice").getByText("Instance admin", { exact: true })).toBeVisible();
  expect(await calls(page)).toEqual([{ method: "role", ids: [2], value: "ADMIN" }]);
});

test("an admin sees the servers, bans and addresses behind an account", async ({ page }) => {
  await open(page);
  const dialog = management(page);
  // the counts are on the row before anything is opened
  await expect(row(page, "nora").getByTitle("2 server bans", { exact: true })).toBeVisible();
  await expect(row(page, "nora").getByTitle("3 people blocking them", { exact: true })).toBeVisible();

  const editor = await manage(page, "nora");
  await expect(editor.getByText("Server bans", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.adminUsers.reads.details)).toBe(0);
  await editor.getByRole("tab", { name: "Servers (1)" }).click();
  await expect(editor.getByText("Refract HQ", { exact: true })).toBeVisible();
  await expect(editor.getByText(/Nickname Nor · Moderator, Member/)).toBeVisible();
  await expect(editor.getByText("Quiet Corner", { exact: true })).toBeVisible();
  await expect(editor.getByText(/“spam” · by @owner/)).toBeVisible();

  await editor.getByRole("tab", { name: "Addresses" }).click();
  await expect(editor.getByText("203.0.113.7", { exact: true })).toBeVisible();
  await expect(editor.getByText("198.51.100.4", { exact: true })).toBeVisible();
  await expect(editor.getByText("Banned", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeVisible();
});
