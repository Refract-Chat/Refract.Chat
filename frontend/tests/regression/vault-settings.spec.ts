import { expect, test, type Page } from "./test";

async function open(page: Page) {
  await page.goto("/tests/regression/shell.html?ownUsername&settingsNavigation&vaultSettings");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Vault", exact: true }).click();
  return page.getByRole("region", { name: "Vault settings" });
}

test("creates a vault only after the phrase is saved, changes its password, and recovers with the original phrase", async ({
  page,
}) => {
  const panel = await open(page);
  const password = "my independent vault password";
  await panel.getByLabel("Vault password", { exact: true }).fill(password);
  await panel.getByLabel("Confirm vault password", { exact: true }).fill(password);
  await panel.getByRole("button", { name: "Create vault", exact: true }).click();
  const words = panel.getByRole("list", { name: "Recovery phrase" }).getByRole("listitem");
  await expect(words).toHaveCount(24);
  const phrase = (await words.allTextContents()).map((word) => word.replace(/^\d+\.\s*/, "")).join(" ");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await panel.getByRole("button", { name: "Copy recovery phrase", exact: true }).click();
  await expect(panel.getByRole("status")).toHaveText("Recovery phrase copied.");
  const copiedPhrase = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedPhrase).toBe(phrase);
  const save = panel.getByRole("button", { name: "Save vault", exact: true });
  await expect(save).toBeDisabled();
  expect(await page.evaluate(() => (window as any).vaultHarness.writes)).toEqual([]);
  await panel.getByRole("checkbox").check();
  await save.click();
  await expect(panel.getByText("Your vault is set up", { exact: true })).toBeVisible();
  await expect(words).toHaveCount(0);

  await panel.getByLabel("Current vault password", { exact: true }).fill("wrong password");
  await panel.getByLabel("New vault password", { exact: true }).fill("a changed vault password");
  await panel.getByLabel("Confirm vault password", { exact: true }).fill("a changed vault password");
  await panel.getByRole("button", { name: "Save vault password", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("Could not unlock");
  await panel.getByLabel("Current vault password", { exact: true }).fill(password);
  await panel.getByRole("button", { name: "Save vault password", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Vault password changed");
  await expect(panel.getByLabel("Current vault password", { exact: true })).toHaveValue("");

  await panel.getByRole("button", { name: "Recover vault", exact: true }).click();
  await panel.getByLabel("24-word vault recovery phrase").fill(copiedPhrase);
  await panel.getByLabel("New vault password", { exact: true }).fill("a recovered vault password");
  await panel.getByLabel("Confirm vault password", { exact: true }).fill("a recovered vault password");
  await panel.getByRole("button", { name: "Recover with new password", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Vault recovered");
  const writes = await page.evaluate(() => (window as any).vaultHarness.writes);
  expect(writes.map((write: any) => write.revision)).toEqual([1, 2, 3]);
  expect(writes[2].publicKeys).toEqual(writes[0].publicKeys);
  const recoverySlot = (write: any) => write.slots.find((slot: any) => slot.type === "recovery");
  expect(recoverySlot(writes[2])).toEqual(recoverySlot(writes[0]));
  expect(writes[2].contents).toEqual(writes[0].contents);
  expect(JSON.stringify(writes)).not.toContain(phrase);
  expect(JSON.stringify(writes)).not.toContain(password);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(storage).not.toContain(phrase);
  expect(storage).not.toContain(password);
});

test("a failed load does not offer creation, and leaving the tab clears pending secrets", async ({ page }) => {
  const panel = await open(page);
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await page.evaluate(() => {
    (window as any).vaultHarness.failRead = true;
  });
  await page.getByRole("tab", { name: "Vault", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Reload vault" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Create vault" })).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).vaultHarness.failRead = false;
  });
  await panel.getByRole("button", { name: "Reload vault" }).click();
  await panel.getByLabel("Vault password", { exact: true }).fill("a separate vault password");
  await panel.getByLabel("Confirm vault password", { exact: true }).fill("a separate vault password");
  await panel.getByRole("button", { name: "Create vault", exact: true }).click();
  await expect(panel.getByRole("list", { name: "Recovery phrase" })).toBeVisible();
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await page.getByRole("tab", { name: "Vault", exact: true }).click();
  await expect(panel.getByRole("list", { name: "Recovery phrase" })).toHaveCount(0);
  await expect(panel.getByLabel("Vault password", { exact: true })).toHaveValue("");
});
