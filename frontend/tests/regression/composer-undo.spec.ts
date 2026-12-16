import { expect, test, type Locator, type Page } from "./test";

async function openComposer(page: Page, query = "") {
  // Typing is one history group even when a shared CI runner stalls between keys.
  // Timers and browser animation still run normally.
  await page.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?composer${query}`);
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  return page.getByRole("textbox", { name: "message #channel-10", exact: true });
}

const selectedText = (page: Page) => page.evaluate(() => window.getSelection()?.toString());

async function selectEnding(input: Locator, text: string) {
  await input.press("End");
  for (let index = 0; index < text.length; index += 1) await input.press("Shift+ArrowLeft");
}

for (const [undo, redo] of [
  ["Control+z", "Control+Shift+z"],
  ["Control+z", "Control+y"],
  ["Meta+z", "Meta+Shift+z"],
] as const) {
  test(`${undo} undoes typing, ${redo} restores it, and a new edit replaces the redo branch`, async ({ page }) => {
    const input = await openComposer(page);
    await input.click();
    await input.pressSequentially("draft");
    await input.press(undo);
    await expect(input).toBeEmpty();
    await input.press(redo);
    await expect(input).toHaveText("draft");

    await input.press(undo);
    await input.pressSequentially("replacement");
    await input.press(redo);
    await expect(input).toHaveText("replacement");
  });
}

test("undoing a pasted replacement restores its selected text and redo restores the insertion caret", async ({
  page,
}) => {
  const input = await openComposer(page);
  await input.fill("before original");
  await selectEnding(input, "original");
  await expect.poll(() => selectedText(page)).toBe("original");
  await input.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "pasted");
    // Firefox does not keep data passed to a constructed ClipboardEvent.
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });
    element.dispatchEvent(paste);
  });
  await expect(input).toHaveText("before pasted");

  await input.press("Control+z");
  await expect(input).toHaveText("before original");
  await expect.poll(() => selectedText(page)).toBe("original");
  await input.press("Control+Shift+z");
  await expect(input).toHaveText("before pasted");
  await input.pressSequentially("!");
  await expect(input).toHaveText("before pasted!");
});

test("a newline is an undo step between typed lines and redo preserves the line break when sent", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill("first");
  await input.press("End");
  await input.press("Shift+Enter");
  await input.pressSequentially("second");
  await input.press("Control+z");
  await expect(input).toHaveJSProperty("textContent", "first\n");
  await input.press("Control+z");
  await expect(input).toHaveText("first");
  await input.press("Control+Shift+z");
  await input.pressSequentially("replacement");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages.map((sent: any) => sent.content)))
    .toEqual(["first\nreplacement"]);
});

test("undo and redo preserve formatted text and its selection", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill("format this");
  await input.press("Control+a");
  await input.press("Control+b");
  await expect(input).toHaveText("**format this**");

  await input.press("Control+z");
  await expect(input).toHaveText("format this");
  await expect.poll(() => selectedText(page)).toBe("format this");
  await input.press("Control+Shift+z");
  await expect(input).toHaveText("**format this**");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages.map((sent: any) => sent.content)))
    .toEqual(["**format this**"]);
});

test("mention insertion and deleting its atom can each be undone without losing its message token", async ({
  page,
}) => {
  const input = await openComposer(page);
  await input.fill("@pe");
  await expect(page.getByRole("option", { name: "@peer user" })).toBeVisible();
  await input.press("Enter");
  const mention = input.locator('[data-mention-token="<@user:2>"]');
  await expect(mention).toHaveText("@peer");
  await input.press("Control+z");
  await expect(input).toHaveText("@pe");
  await expect(mention).toHaveCount(0);
  await input.press("Control+Shift+z");
  await expect(mention).toHaveText("@peer");

  await input.press("Home");
  await input.press("Delete");
  await expect(mention).toHaveCount(0);
  await input.press("Control+z");
  await expect(mention).toHaveText("@peer");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages.map((sent: any) => sent.content)))
    .toEqual(["<@user:2>"]);
});

test("sending clears history and changing conversations discards the previous undo steps", async ({ page }) => {
  const input = await openComposer(page);
  await input.click();
  await input.pressSequentially("sent message");
  await input.press("Enter");
  await expect(page.locator('[data-message-id="90000"]')).toHaveText(/sent message/);
  await expect(input).toBeEmpty();
  await input.press("Control+z");
  await expect(input).toBeEmpty();
  await input.press("Control+y");
  await expect(input).toBeEmpty();

  await input.pressSequentially("old channel draft");
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  const privateInput = page.getByRole("textbox", { name: "message channel-30", exact: true });
  // The draft stays with the conversation it was written in: this one starts
  // empty, and undo cannot reach back into the other's edits.
  await expect(privateInput).toBeEmpty();
  await privateInput.press("Control+z");
  await expect(privateInput).toBeEmpty();
  await privateInput.pressSequentially("new text");
  await privateInput.press("Control+z");
  await expect(privateInput).toBeEmpty();
  await privateInput.press("Control+y");
  await expect(privateInput).toHaveText("new text");

  // Coming back, the first draft is where it was left, as a baseline with no old edits.
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(1);
    data.selectChannel(10);
  });
  await expect(input).toHaveText("old channel draft");
  await input.press("Control+z");
  await expect(input).toHaveText("old channel draft");
});

test("editing a sent message can undo back to its original content", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill("original message");
  await input.press("Enter");
  await expect(page.locator('[data-message-id="90000"]')).toContainText("original message");
  await input.press("ArrowUp");
  const edit = page.getByRole("textbox", { name: "Edit message", exact: true });
  await expect(edit).toBeFocused();
  await edit.press("End");
  await edit.pressSequentially(" changed");
  await expect(edit).toHaveText("original message changed");
  await edit.press("Control+z");
  await expect(edit).toHaveText("original message");
  await edit.press("Control+z");
  await expect(edit).toHaveText("original message");
  await edit.press("Control+Shift+z");
  await expect(edit).toHaveText("original message changed");
  await edit.press("Escape");
  await expect(edit).toHaveCount(0);
  await expect(page.locator('[data-message-id="90000"]')).toContainText("original message");
});

test("a notification reply has its own undo history without changing the main message draft", async ({ page }) => {
  const input = await openComposer(page);
  await input.fill("main draft");
  await page.evaluate(() => (window as any).regression.emit(3002));
  const reply = page.locator("[data-sonner-toast]").getByRole("textbox", { name: "Reply to peer", exact: true });
  await reply.click();
  await reply.pressSequentially("quick reply");
  await reply.press("Control+z");
  await expect(reply).toBeEmpty();
  await expect(input).toHaveText("main draft");
  await reply.press("Control+y");
  await expect(reply).toHaveText("quick reply");
  await reply.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages))
    .toEqual([{ channelId: 30, content: "quick reply", mediaIds: undefined }]);
  // a delivered reply opens its conversation, whose composer is its own; the main draft waits where it was written
  await expect(page.getByRole("textbox", { name: "message channel-30", exact: true })).toBeEmpty();
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(1);
    data.selectChannel(10);
  });
  await expect(input).toHaveText("main draft");
});

test("ordinary input boxes retain their native undo and redo", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("button", { name: "add to message", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create a poll" }).click();
  const question = page.getByRole("dialog", { name: "Create a poll" }).getByRole("textbox", { name: "Question" });
  await expect(question).toBeFocused();
  await question.pressSequentially("Where next?");
  await question.press("Control+z");
  await expect(question).toHaveValue("");
  await question.press("Control+Shift+z");
  await expect(question).toHaveValue("Where next?");
});

test("the composer context menu undoes and redoes edits and restores focus", async ({ page }) => {
  const input = await openComposer(page);
  await input.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Undo/ })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: /^Redo/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(input).toBeFocused();
  await input.pressSequentially("menu edit");
  await expect(input).toHaveText("menu edit");
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Undo/ }).click();
  await expect(input).toBeEmpty();
  await expect(input).toBeFocused();
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Redo/ }).click();
  await expect(input).toHaveText("menu edit");
  await expect(input).toBeFocused();
});

for (const eventType of ["beforeinput", "input"] as const) {
  test(`native ${eventType} undo and redo use message history after a rendered token replaces the DOM`, async ({
    page,
  }) => {
    const input = await openComposer(page);
    await input.fill("@pe");
    await input.press("Enter");
    await expect(input.locator("[data-mention-token]")).toHaveText("@peer");
    const sendHistoryEvent = (inputType: string) =>
      input.evaluate(
        (element, { eventType, inputType }) => {
          // An input-only history event is too late to cancel the browser's DOM mutation.
          if (eventType === "input") element.textContent = "stale native history";
          const event = new InputEvent(eventType, {
            inputType,
            bubbles: true,
            cancelable: eventType === "beforeinput",
          });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        },
        { eventType, inputType },
      );
    expect(await sendHistoryEvent("historyUndo")).toBe(eventType === "beforeinput");
    await expect(input).toHaveText("@pe");
    expect(await sendHistoryEvent("historyRedo")).toBe(eventType === "beforeinput");
    await expect(input.locator("[data-mention-token]")).toHaveText("@peer");
  });
}

test("a committed IME composition is one undo step", async ({ page, context }) => {
  const input = await openComposer(page);
  await input.fill("before ");
  await input.press("End");
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.imeSetComposition", { text: "日本", selectionStart: 2, selectionEnd: 2 });
  await cdp.send("Input.insertText", { text: "日本" });
  await expect(input).toHaveText("before 日本");
  await input.press("Control+z");
  await expect(input).toHaveJSProperty("textContent", "before ");
  await input.press("Control+y");
  await expect(input).toHaveText("before 日本");
  await cdp.detach();
});

test("undoing a GIF picked in the middle of a message restores the original insertion caret", async ({ page }) => {
  await page.route("https://static.klipy.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
    }),
  );
  const input = await openComposer(page, "&gifs");
  await input.fill("before after");
  await input.press("Home");
  for (let index = 0; index < "before".length; index += 1) await input.press("ArrowRight");
  await page.getByRole("button", { name: "add GIF" }).click();
  await page.getByRole("button", { name: "trend1 gif" }).click();
  await expect(input.locator("img[data-gif-token]")).toBeVisible();
  await input.press("Control+z");
  await expect(input).toHaveText("before after");
  await expect(input.locator("img[data-gif-token]")).toHaveCount(0);
  await input.press("Control+y");
  await expect(input.locator("img[data-gif-token]")).toBeVisible();
  await input.press("Control+z");
  await input.pressSequentially("!");
  await expect(input).toHaveText("before! after");
});
