import { expect, test, type Locator, type Page } from "./test";

const management = (page: Page) => page.getByRole("dialog", { name: "Instance Management" });
const federationTab = (page: Page) => management(page).getByRole("button", { name: /^Federation/ });
const row = (page: Page, text: string) =>
  management(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: `Manage ${text}`, exact: true }) });
const instanceDialog = (page: Page, domain: string) => page.getByRole("dialog", { name: domain, exact: true });
const manage = async (page: Page, domain: string) => {
  await row(page, domain)
    .getByRole("button", { name: `Manage ${domain}`, exact: true })
    .click();
  return instanceDialog(page, domain);
};
const choose = async (page: Page, scope: Locator, label: string, option: string) => {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};
const calls = (page: Page) => page.evaluate(() => (window as any).shellHarness.adminInstances.calls);
const listed = (page: Page) => management(page).getByRole("listitem").locator("p.font-semibold").allTextContents();
const open = async (page: Page) => {
  // with the users fixture too, whose people from elsewhere come from these instances
  await page.goto("/tests/regression/shell.html?adminUsers&adminInstances&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "Manage instance", exact: true }).click();
};
const openFederation = async (page: Page) => {
  await open(page);
  await federationTab(page).click();
  await expect(row(page, "remote.example")).toBeVisible();
};

test("lists other instances with their keys and what we hold from them, and filters them", async ({ page }) => {
  await open(page);
  // the badge counts instances waiting on an admin before the page is opened
  await expect(federationTab(page).getByLabel("2 instances waiting on you", { exact: true })).toBeVisible();
  await federationTab(page).click();
  const dialog = management(page);
  await expect(dialog.getByText("abcd ef01 2345 6789", { exact: true })).toBeVisible();
  await expect(dialog.locator("p").filter({ hasText: "Block list:" })).toContainText("bad.example");
  await expect.poll(() => listed(page)).toEqual(["bad.example", "far.example", "new.example", "remote.example"]);
  await expect(row(page, "far.example").getByText("New key", { exact: true })).toBeVisible();
  await expect(row(page, "bad.example").getByText("Blocked", { exact: true })).toBeVisible();
  await expect(row(page, "remote.example").getByText("2 servers")).toBeAttached();

  await choose(page, dialog, "Show instances in this state", "Waiting on you");
  await expect.poll(() => listed(page)).toEqual(["far.example", "new.example"]);
  await choose(page, dialog, "Show instances in this state", "Refused by config");
  await expect.poll(() => listed(page)).toEqual(["bad.example"]);
  await dialog.getByRole("button", { name: "Clear filters", exact: true }).click();
  await choose(page, dialog, "Sort instances by", "Most servers");
  await expect.poll(async () => (await listed(page))[0]).toBe("remote.example");
});

test("approving a waiting instance says what happens to what it sent meanwhile", async ({ page }) => {
  await openFederation(page);
  const editor = await manage(page, "new.example");
  await expect(editor.getByText("2 events it sent while waiting:", { exact: true })).toBeVisible();
  await choose(page, editor, "What to do with the events it sent while waiting", "Throw them away");
  await editor.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(editor.getByText("Approved", { exact: true })).toBeVisible();
  expect(await calls(page)).toEqual([{ method: "approve", id: 3, held: "discard" }]);
  await expect(editor.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  // the page behind is hidden from assistive technology until its dialog closes
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(federationTab(page).getByLabel("1 instance waiting on you", { exact: true })).toBeVisible();
});

test("a new key is shown beside the pinned one, and refusing it asks first", async ({ page }) => {
  await openFederation(page);
  const editor = await manage(page, "far.example");
  await expect(editor.getByText("1111 2222 3333 4444", { exact: true })).toBeVisible();
  await expect(editor.getByText("beef 4444 5555 6666", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Refuse new key", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Refuse far.example's new key?", exact: true });
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await calls(page)).toEqual([]);
  await editor.getByRole("button", { name: "Refuse new key", exact: true }).click();
  await confirm.getByRole("button", { name: "Refuse key", exact: true }).click();
  await expect(editor.getByText(/It shows a key an admin refused/)).toBeVisible();
  expect(await calls(page)).toEqual([{ method: "rejectKey", id: 2 }]);
});

test("an instance's users open on the Users page, and their origin leads back to it", async ({ page }) => {
  await openFederation(page);
  const editor = await manage(page, "remote.example");
  await editor.getByRole("button", { name: "Show the 1 users from remote.example", exact: true }).click();
  const dialog = management(page);
  await expect(dialog.getByRole("combobox", { name: "Show users from this origin", exact: true })).toHaveText(
    "From remote.example",
  );
  await expect.poll(() => listed(page)).toEqual(["bob"]);

  await row(page, "bob@remote.example").getByRole("button", { name: "Open remote.example in Federation" }).click();
  await expect(instanceDialog(page, "remote.example")).toBeVisible();
  await instanceDialog(page, "remote.example").getByRole("button", { name: "Done", exact: true }).click();

  // and from someone's own page, by their home instance
  await dialog.getByRole("button", { name: "Users", exact: true }).click();
  await row(page, "carol@far.example").getByRole("button", { name: "Manage carol@far.example", exact: true }).click();
  const carol = page.getByRole("dialog", { name: "Manage carol@far.example", exact: true });
  await carol.getByRole("button", { name: "far.example", exact: true }).click();
  await expect(carol).toHaveCount(0);
  await expect(instanceDialog(page, "far.example")).toBeVisible();
});
