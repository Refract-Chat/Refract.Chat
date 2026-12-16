import { expect, test, type Locator, type Page } from "./test";

async function openProfileSettings(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?profileSettings");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.evaluate(() => (window as any).regression.releaseProfile());
  await expect(page.getByLabel(/ABOUT ME/)).toHaveValue("saved bio");
}

for (const field of ["TAGLINE", "ABOUT ME"]) {
  test(`ordinary ${field === "TAGLINE" ? "inputs" : "textareas"} keep native undo and redo`, async ({ page }) => {
    await openProfileSettings(page);
    const input = page.getByLabel(new RegExp(field));
    const saved = await input.inputValue();
    await input.focus();
    await input.press("ControlOrMeta+End");
    // Native undo grouping differs across browsers and input types; test one edit.
    await input.pressSequentially("!");
    await expect(input).toHaveValue(`${saved}!`);
    await input.press("ControlOrMeta+z");
    await expect(input).toHaveValue(saved);
    await input.press("ControlOrMeta+Shift+z");
    await expect(input).toHaveValue(`${saved}!`);
  });
}

async function checkIndentUndo(editor: Locator) {
  const saved = await editor.inputValue();
  await editor.focus();
  await editor.press("ControlOrMeta+Home");
  await editor.press("Tab");
  await expect(editor).toHaveValue(`  ${saved}`);
  await editor.press("ControlOrMeta+z");
  await expect(editor).toHaveValue(saved);
  await editor.press("ControlOrMeta+Shift+z");
  await expect(editor).toHaveValue(`  ${saved}`);
  await expect
    .poll(() => editor.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd]))
    .toEqual([2, 2]);
}

test("profile CSS Tab indentation can be undone and redone", async ({ page }) => {
  await openProfileSettings(page);
  await checkIndentUndo(page.getByRole("textbox", { name: "Profile CSS", exact: true }));
});

test("colour CSS Tab indentation can be undone and redone", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("glass-preferences-saved", JSON.stringify({ colorCss: ":root { --primary: #ffbb66; }" }));
  });
  await page.goto("/tests/regression/shell.html?voice&review&glassPreferences");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "Your colour CSS", exact: true });
  await expect(editor).toHaveValue(":root { --primary: #ffbb66; }");
  await checkIndentUndo(editor);
});
