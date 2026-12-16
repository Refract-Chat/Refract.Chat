import { expect, test, type Locator, type Page } from "./test";

async function openComposer(page: Page, query = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?composer${query}`);
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  return page.getByRole("textbox", { name: "message #channel-10", exact: true });
}

async function sendAndExpect(page: Page, input: Locator, content: string) {
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages.map((sent: any) => sent.content)))
    .toEqual([content]);
  await expect(input).toBeEmpty();
  const sent = page.locator('[data-message-id="90000"]');
  await expect(sent).toBeVisible();
  return sent;
}

const formats = [
  { name: "bold", key: "b", marker: "**", tag: "strong" },
  { name: "italic", key: "i", marker: "*", tag: "em" },
] as const;

for (const modifier of ["Control", "Meta"]) {
  for (const { name, key, marker, tag } of formats) {
    test(`${modifier}+${key} preserves selected ${name} text when the message is sent`, async ({ page }) => {
      const input = await openComposer(page);
      await input.fill("before formatted after");
      await input.press("End");
      for (let step = 0; step < " after".length; step += 1) await input.press("ArrowLeft");
      for (let step = 0; step < "formatted".length; step += 1) await input.press("Shift+ArrowLeft");
      await input.press(`${modifier}+${key}`);

      const sent = await sendAndExpect(page, input, `before ${marker}formatted${marker} after`);
      await expect(sent.locator(tag)).toHaveText("formatted");
      await expect(sent).toContainText("before formatted after");
    });
  }
}

for (const { name, key, marker, tag } of formats) {
  test(`${name} can be enabled before typing and switched off for the rest of the message`, async ({ page }) => {
    const input = await openComposer(page);
    await input.click();
    await input.press(`ControlOrMeta+${key}`);
    await input.pressSequentially("formatted");
    await input.press(`ControlOrMeta+${key}`);
    await input.pressSequentially(" and plain");

    const sent = await sendAndExpect(page, input, `${marker}formatted${marker} and plain`);
    await expect(sent.locator(tag)).toHaveText("formatted");
    await expect(sent).toContainText("formatted and plain");
  });

  test(`pressing the ${name} shortcut twice removes formatting from the selected text`, async ({ page }) => {
    const input = await openComposer(page);
    await input.fill("keep this plain");
    await input.press("ControlOrMeta+a");
    await input.press(`ControlOrMeta+${key}`);
    await input.press(`ControlOrMeta+${key}`);

    const sent = await sendAndExpect(page, input, "keep this plain");
    await expect(sent.locator("strong, em")).toHaveCount(0);
    await expect(sent).toContainText("keep this plain");
  });
}

for (const [first, second] of [
  ["b", "i"],
  ["i", "b"],
] as const) {
  test(`combining ${first} then ${second} keeps both bold and italic in the sent message`, async ({ page }) => {
    const input = await openComposer(page);
    await input.fill("both formats");
    await input.press("ControlOrMeta+a");
    await input.press(`ControlOrMeta+${first}`);
    await input.press(`ControlOrMeta+${second}`);

    const sent = await sendAndExpect(page, input, "***both formats***");
    await expect(sent.locator("strong em, em strong")).toHaveText("both formats");
    await expect(sent).not.toContainText("*");
  });
}

test("backslashes are sent and shown as typed, and still escape a mark", async ({ page }) => {
  const input = await openComposer(page);
  const typed = "\\test\\test\\\\test C:\\Users\\name \\*plain\\*";
  await input.pressSequentially(typed);
  await expect(input).toHaveJSProperty("textContent", typed);

  const sent = await sendAndExpect(page, input, typed);
  await expect(sent).toContainText("\\test\\test\\\\test C:\\Users\\name *plain*");
  await expect(sent.locator("em")).toHaveCount(0);
});

test("formatting a selection containing a mention and emoji preserves their message content", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill("@pe");
  await expect(page.getByRole("option", { name: "@peer user" })).toBeVisible();
  await input.press("Enter");
  await expect(input).toContainText("@peer");
  await input.pressSequentially("🙂 hello");
  await input.press("ControlOrMeta+a");
  await input.press("ControlOrMeta+b");

  const sent = await sendAndExpect(page, input, "**<@user:2> 🙂 hello**");
  await expect(sent.locator("strong")).toHaveText("@peer 🙂 hello");
  await expect(sent.locator('strong [data-mention-type="user"]')).toHaveText("@peer");
});

test("formatting a selected GIF preserves its complete token and rendered image when sent", async ({ page }) => {
  await page.route("https://static.klipy.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
    }),
  );
  const input = await openComposer(page, "&gifs");
  await page.getByRole("button", { name: "add GIF" }).click();
  await page.getByRole("button", { name: "trend1 gif" }).click();
  await expect(input.locator("img[data-gif-token]")).toBeVisible();
  await expect(input).toBeFocused();
  await input.pressSequentially("celebrate");
  await input.press("ControlOrMeta+a");
  await input.press("ControlOrMeta+b");

  const sent = await sendAndExpect(page, input, "**<gif:klipy/ii/test/trend1.gif:356x200> celebrate**");
  await expect(sent.locator('strong img[alt="GIF"]')).toBeVisible();
  await expect(sent.locator('strong img[alt="GIF"]')).toHaveAttribute(
    "src",
    "https://static.klipy.com/ii/test/trend1.gif",
  );
  await expect(sent.locator("strong")).toContainText("celebrate");
});
