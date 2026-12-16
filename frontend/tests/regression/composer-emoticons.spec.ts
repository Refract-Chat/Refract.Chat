import { expect, test, type Page } from "./test";

async function openComposer(page: Page, query = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?composer&${query}`);
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  return page.getByRole("textbox", { name: "message #channel-10", exact: true });
}

const sentMessages = (page: Page) =>
  page.evaluate(() => (window as any).regression.profileMessages.map((message: any) => message.content));

for (const [shortcut, emoji] of [
  ["(Y)", "👍🏻"],
  ["(y)", "👍🏻"],
  [":S", "😟"],
  [":-s", "😟"],
]) {
  test(`${shortcut} renders as ${emoji}, and one Backspace restores its exact spelling`, async ({ page }) => {
    const input = await openComposer(page);
    await input.click();
    await input.pressSequentially(`before ${shortcut} `);
    await expect(input).toHaveJSProperty("textContent", `before ${emoji} `);
    await input.press("Backspace");
    await expect(input).toHaveJSProperty("textContent", `before ${shortcut} `);
    // The restored delimiter stays, and the next key edits ordinary text again.
    await input.press("Backspace");
    await expect(input).toHaveJSProperty("textContent", `before ${shortcut}`);
    await input.press("Backspace");
    await expect(input).toHaveJSProperty("textContent", `before ${shortcut.slice(0, -1)}`);
  });
}

test("a reverted shortcut stays literal while another shortcut converts and the message is sent", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially("keep :S ");
  await expect(input).toHaveJSProperty("textContent", "keep 😟 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", "keep :S ");
  await input.pressSequentially("but (Y) ");
  await expect(input).toHaveJSProperty("textContent", "keep :S but 👍🏻 ");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual(["keep :S but 👍🏻"]);
});

test("reverting a conversion in the middle of a draft keeps the following text and caret", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill("before :S after");
  await input.press("Home");
  for (let index = 0; index < "before :S".length; index += 1) await input.press("ArrowRight");
  await input.press("Space");
  await expect(input).toHaveJSProperty("textContent", "before 😟  after");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", "before :S  after");
  await input.pressSequentially("here");
  await expect(input).toHaveJSProperty("textContent", "before :S here after");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual(["before :S here after"]);
});

test("Backspace after ordinary text or a manually entered emoji performs a normal deletion", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially(":S then");
  await expect(input).toHaveText("😟 then");
  await input.press("Backspace");
  await expect(input).toHaveText("😟 the");
  await input.fill("manual 😟");
  await input.press("End");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", "manual ");
});

test("code and escaped shortcuts stay literal while an ordinary shortcut converts", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially("`:S` \\:S (Y) ");
  await expect(input).toHaveJSProperty("textContent", "`:S` \\:S 👍🏻 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", "`:S` \\:S (Y) ");
});

test("disabled emoticon conversion preserves shortcuts when typed and sent", async ({ page }) => {
  const input = await openComposer(page, "noEmoticons");
  await input.click();
  await input.pressSequentially(":S (Y) ");
  await expect(input).toHaveJSProperty("textContent", ":S (Y) ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", ":S (Y)");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual([":S (Y)"]);
});

test("an IME input event cannot convert a shortcut while composition is active", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill(":S");
  await input.press("End");
  await input.evaluate((element) => {
    element.textContent = ":S ";
    const selection = window.getSelection()!;
    selection.selectAllChildren(element);
    selection.collapseToEnd();
    element.dispatchEvent(
      new InputEvent("input", { inputType: "insertText", data: " ", isComposing: true, bubbles: true }),
    );
  });
  await expect(input).toHaveJSProperty("textContent", ":S ");
});

test("a software keyboard Backspace restores the shortcut through beforeinput", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially(":S ");
  await expect(input).toHaveJSProperty("textContent", "😟 ");
  const prevented = await input.evaluate((element) => {
    const event = new InputEvent("beforeinput", {
      inputType: "deleteContentBackward",
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await expect(input).toHaveJSProperty("textContent", ":S ");
  await input.pressSequentially("literal");
  await expect(input).toHaveText(":S literal");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual([":S literal"]);
});

test("undo and redo preserve a declined emoji conversion when the message is sent", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially("keep (Y) ");
  await expect(input).toHaveJSProperty("textContent", "keep 👍🏻 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", "keep (Y) ");
  await input.press("Control+z");
  await expect(input).toHaveJSProperty("textContent", "keep 👍🏻 ");
  await input.press("Control+Shift+z");
  await expect(input).toHaveJSProperty("textContent", "keep (Y) ");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual(["keep (Y)"]);
});

test("a formatting command keeps a reverted shortcut literal in its expanded message", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially("/spoiler :S ");
  await expect(input).toHaveJSProperty("textContent", "/spoiler 😟 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", "/spoiler :S ");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual(["||:S||"]);
});

test("a conversion declined in one conversation is not declined in the next", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially(":S ");
  await expect(input).toHaveJSProperty("textContent", "😟 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", ":S ");
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  // the draft stayed behind with its conversation, and so did what was declined in it
  const privateInput = page.getByRole("textbox", { name: "message channel-30", exact: true });
  await expect(privateInput).toBeEmpty();
  await privateInput.click();
  await privateInput.pressSequentially(":S ");
  await expect(privateInput).toHaveJSProperty("textContent", "😟 ");
  await privateInput.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual(["😟"]);
});

test("Backspace restores a shortcut followed by sentence punctuation and its delimiter", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially(":S! ");
  await expect(input).toHaveJSProperty("textContent", "😟! ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", ":S! ");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual([":S!"]);
});

test("applying and removing bold preserves a declined conversion when sent", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially("hi :S ");
  await expect(input).toHaveJSProperty("textContent", "hi 😟 ");
  await input.press("Backspace");
  await input.pressSequentially("bye");
  await expect(input).toHaveText("hi :S bye");
  await input.press("Control+a");
  await input.press("Control+b");
  await expect(input).toHaveText("**hi :S bye**");
  await input.press("Control+b");
  await expect(input).toHaveText("hi :S bye");
  await input.press("Enter");
  await expect.poll(() => sentMessages(page)).toEqual(["hi :S bye"]);
});

test("undo restores the original shortcut spelling when different aliases rendered the same draft", async ({
  page,
}) => {
  // Keep each uninterrupted typing sequence in one undo group on slower runners.
  await page.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially(":S ");
  await expect(input).toHaveJSProperty("textContent", "😟 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", ":S ");
  await input.press("Control+a");
  await input.press("Delete");
  await expect(input).toBeEmpty();
  await input.pressSequentially(":s ");
  await expect(input).toHaveJSProperty("textContent", "😟 ");

  await input.press("Control+z");
  await expect(input).toHaveText(":s");
  await input.press("Control+z");
  await expect(input).toBeEmpty();
  await input.press("Control+z");
  await expect(input).toHaveJSProperty("textContent", ":S ");
  await input.press("Control+z");
  await expect(input).toHaveJSProperty("textContent", "😟 ");
  await input.press("Backspace");
  await expect(input).toHaveJSProperty("textContent", ":S ");
});
