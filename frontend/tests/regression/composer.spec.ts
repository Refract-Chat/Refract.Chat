import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

async function openChannel(page: Page, query = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?composer&${query}`);
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
}

async function replyToFirstMessage(page: Page) {
  await page.locator('[data-message-id="1000"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  await expect(page.getByText("replying to", { exact: true })).toBeVisible();
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await expect(input).toBeFocused();
  return input;
}

for (const width of [390, 1280]) {
  clockTest(
    `typing shares the bottom padding and the scrollbar reaches the composer at ${width}px`,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 720 });
      await openChannel(page);
      const composer = page.locator("[data-message-composer]");
      const messages = page.locator("[data-message-scroll]");
      const typing = page.getByTestId("typing-indicator");
      await page.evaluate(async () => {
        const control = (window as any).regression;
        control.scrollHistory(80, 10);
        await control.data.selectChannel(10, { refreshHistory: true });
      });
      const latest = page.locator('[data-message-id="2079"]');
      await expect(latest).toBeVisible();
      await expect
        .poll(() => messages.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight))
        .toBeLessThanOrEqual(1);
      await expect(composer.getByTestId("typing-indicator")).toHaveCount(0);
      await expect(page.locator("[data-message-area]").getByTestId("typing-indicator")).toHaveCount(1);
      const before = await composer.boundingBox();
      const messageBounds = await messages.boundingBox();
      const row = await typing.boundingBox();
      expect(before!.height).toBe(73); // One-line 48px pill, its 72px padded row and the top border.
      expect(row!.height).toBe(16);
      expect(row!.y + row!.height).toBeCloseTo(before!.y, 5);
      expect(messageBounds!.y + messageBounds!.height).toBeCloseTo(before!.y, 5);
      expect(row!.x).toBeGreaterThan(messageBounds!.x);
      expect(row!.x + row!.width).toBeLessThan(messageBounds!.x + messageBounds!.width);
      const latestBounds = (await latest.boundingBox())!;
      expect(Math.abs(latestBounds.y + latestBounds.height - row!.y)).toBeLessThanOrEqual(1);
      await page.evaluate(() => (window as any).regression.typing(10, [2]));
      await expect(typing).toHaveText("peer is typing...");
      expect(await composer.boundingBox()).toEqual(before);
      expect(await messages.boundingBox()).toEqual(messageBounds);
      await page.clock.runFor(5_999);
      await expect(typing).toHaveText("peer is typing...");
      await page.clock.runFor(1);
      await expect(typing).toHaveText("");
      expect(await composer.boundingBox()).toEqual(before);
      expect(await messages.boundingBox()).toEqual(messageBounds);
      expect(await typing.boundingBox()).toEqual(row);
      // Scrolling history must keep message text out of the transparent typing strip too.
      const messagesUnderTyping = await messages.evaluate((element) => {
        element.scrollTop -= 40;
        const bounds = element.getBoundingClientRect();
        return document.elementsFromPoint(bounds.left + 32, bounds.bottom - 8).some((hit) => element.contains(hit));
      });
      expect(messagesUnderTyping).toBe(false);
    },
  );
}

test("channel replies survive empty Enter and preserve the target when sent", async ({ page }) => {
  await openChannel(page);
  const input = await replyToFirstMessage(page);
  await input.press("Enter");
  await expect(page.getByText("replying to", { exact: true })).toBeVisible();
  await input.fill("a channel reply");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages))
    .toEqual([
      {
        channelId: 10,
        content: "a channel reply",
        replyToMessageId: 1000,
        nonce: expect.any(String),
        queueIfUnreachable: true,
      },
    ]);
  await expect(page.locator('[data-message-id="90000"]')).toContainText("message-1000");
  await expect(page.getByText("replying to", { exact: true })).toHaveCount(0);
});

test("urgent replies keep their reference and failed sends keep the reply draft", async ({ page }) => {
  await openChannel(page);
  const input = await replyToFirstMessage(page);
  await input.fill("/! urgent answer");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages))
    .toEqual([
      {
        channelId: 10,
        content: "urgent answer",
        replyToMessageId: 1000,
        urgent: true,
        nonce: expect.any(String),
        queueIfUnreachable: true,
      },
    ]);

  await openChannel(page, "delaySend");
  const failedInput = await replyToFirstMessage(page);
  await failedInput.fill("keep this reply");
  await failedInput.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).regression.pendingSends.length)).toBe(1);
  await expect(failedInput).toBeEmpty();
  await page.evaluate(() =>
    (window as any).regression.pendingSends[0].reject({
      code: "internal_server_error",
      message: "Reply could not be sent",
    }),
  );
  // Without a completed failure, the original assertions also passed when
  // the send handler never ran and left the untouched draft in the field.
  await expect(page.getByText("Reply could not be sent", { exact: true })).toBeVisible();
  await expect(failedInput).toHaveText("keep this reply");
  await expect(page.getByText("replying to", { exact: true })).toBeVisible();
  await failedInput.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).regression.pendingSends.length)).toBe(2);
  await page.evaluate(() => (window as any).regression.pendingSends[1].resolve());
  await expect(page.locator('[data-message-id="90000"]')).toContainText("keep this reply");
  await expect(page.locator('[data-message-id="90000"]')).toContainText("message-1000");
  await expect(page.getByText("replying to", { exact: true })).toHaveCount(0);
});

clockTest(
  "typing names who is typing without moving the composer, and /buzz is offered only in one-to-one chats",
  async ({ page }) => {
    await openChannel(page);
    const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
    const composer = page.locator("[data-message-composer]");
    const typing = page.getByTestId("typing-indicator");
    await expect(typing).toHaveText("");
    const before = await composer.boundingBox();
    for (const [ids, text] of [
      [[2], "peer is typing..."],
      [[2, 3], "other and peer are typing..."],
      [[3], "other is typing..."],
      // Names keep their alphabetical order when a person stops and rejoins.
      [[3, 2], "other and peer are typing..."],
      [[], ""],
    ] as const) {
      await page.evaluate((next) => (window as any).regression.typing(10, next), [...ids]);
      await expect(typing).toHaveText(text);
      expect(await composer.boundingBox()).toEqual(before);
    }

    await input.fill("/");
    await expect(page.getByRole("option", { name: /buzz/i })).toHaveCount(0);
    await page.evaluate(() => {
      (window as any).regression.data.selectServer(null);
      (window as any).regression.data.selectChannel(30);
    });
    const privateInput = page.getByRole("textbox", { name: "message channel-30", exact: true });
    await privateInput.fill("/");
    await expect(page.getByRole("option", { name: /buzz/i })).toBeVisible();
  },
);

test("a click on the composer's pill around its one-line field types into the field, at the end", async ({ page }) => {
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("draft");
  await input.blur();
  const shell = (await page.locator(".message-input-shell").boundingBox())!;
  const field = (await input.boundingBox())!;
  // in the pill's padding just above the field: before, this focused nothing that could be typed into
  expect(field.y - shell.y).toBeGreaterThan(4);
  await page.mouse.click(field.x + field.width / 2, (shell.y + field.y) / 2);
  await expect(input).toBeFocused();
  await page.keyboard.type("!");
  await expect(input).toHaveText("draft!");
});

test("typed emoticons become emoji as their word ends, and a last one as the message is sent", async ({ page }) => {
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.click();
  await input.pressSequentially("hi :) and ");
  await expect(input).toHaveText("hi 🙂 and");
  // typing carries on after the emoji, and code keeps its emoticon as typed
  await input.pressSequentially("`:P` then :P");
  await expect(input).toHaveText("hi 🙂 and `:P` then :P");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages.map((sent: any) => sent.content)))
    .toEqual(["hi 🙂 and `:P` then 😛"]);
});

test("a failed send cannot restore its reply into another channel's composer", async ({ page }) => {
  await openChannel(page, "delaySend");
  const input = await replyToFirstMessage(page);
  await input.fill("reply from the old channel");
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).regression.pendingSends.length)).toBe(1);
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  const privateInput = page.getByRole("textbox", { name: "message channel-30", exact: true });
  await expect(privateInput).toBeEmpty();
  await expect(page.getByText("replying to", { exact: true })).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).regression.pendingSends[0].reject({
      code: "internal_server_error",
      message: "Delayed send failed",
    }),
  );
  await expect(page.getByText("Delayed send failed", { exact: true })).toBeVisible();
  await expect(privateInput).toBeEmpty();
  await privateInput.fill("new conversation draft");
  await expect(page.getByRole("button", { name: "send message", exact: true })).toBeEnabled();
  // the text is waiting in the conversation it was written in, without the reply that was abandoned on leaving
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(1);
    data.selectChannel(10);
  });
  await expect(input).toHaveText("reply from the old channel");
  await expect(page.getByText("replying to", { exact: true })).toHaveCount(0);
});

test("a draft handed back by a failed send stays in its own conversation's composer", async ({ page }) => {
  await openChannel(page, "delaySend");
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("this one fails");
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).regression.pendingSends.length)).toBe(1);
  await page.evaluate(() =>
    (window as any).regression.pendingSends[0].reject({ code: "internal_server_error", message: "Send failed here" }),
  );
  await expect(page.getByText("Send failed here", { exact: true })).toBeVisible();
  await expect(input).toHaveText("this one fails");

  // before, the text handed back followed its writer into whichever conversation was opened next
  const open = (serverId: number | null, channelId: number) =>
    page.evaluate(
      ([server, channel]) => {
        const data = (window as any).regression.data;
        data.selectServer(server);
        data.selectChannel(channel);
      },
      [serverId, channelId] as const,
    );
  await open(null, 30);
  const privateInput = page.getByRole("textbox", { name: "message channel-30", exact: true });
  await expect(privateInput).toBeEmpty();
  await privateInput.fill("written somewhere else");

  // each conversation's draft is there on coming back to it
  await open(1, 10);
  await expect(input).toHaveText("this one fails");
  await open(null, 30);
  await expect(privateInput).toHaveText("written somewhere else");
});

test("a completed reply stays in its original channel after navigation", async ({ page }) => {
  await openChannel(page, "delaySend");
  const input = await replyToFirstMessage(page);
  await input.fill("reply completed after navigation");
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).regression.pendingSends.length)).toBe(1);
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  const privateInput = page.getByRole("textbox", { name: "message channel-30", exact: true });
  await privateInput.fill("keep the new draft");
  await page.evaluate(() => (window as any).regression.pendingSends[0].resolve());
  await expect.poll(() => page.evaluate(() => (window as any).regression.profileMessages.length)).toBe(1);
  await expect(page.locator('[data-message-id="3000"]')).toBeVisible();
  await expect(page.locator('[data-message-id="90000"]')).toHaveCount(0);
  await expect(privateInput).toHaveText("keep the new draft");
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(1);
    data.selectChannel(10);
  });
  await expect(page.locator('[data-message-id="90000"]')).toContainText("reply completed after navigation");
  await expect(page.locator('[data-message-id="90000"]')).toContainText("message-1000");
});

test("the plus button creates a poll that people vote on, and results can be drawn as bars or a pie", async ({
  page,
}) => {
  await openChannel(page);
  await page.getByRole("button", { name: "add to message", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Upload a file" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Create a poll" }).click();

  const dialog = page.getByRole("dialog", { name: "Create a poll" });
  const question = dialog.getByRole("textbox", { name: "Question" });
  await expect(question).toBeFocused();
  await question.fill("Where should we   eat?");
  const post = dialog.getByRole("button", { name: "Post poll" });
  await expect(post).toBeDisabled();
  await expect(dialog.getByText("Add at least 2 answers.")).toBeVisible();

  await dialog.getByRole("textbox", { name: "Answer 1" }).fill("Tacos");
  await dialog.getByRole("textbox", { name: "Answer 2" }).fill("Ramen");
  // enter on the last answer adds another, ready to type in
  await dialog.getByRole("textbox", { name: "Answer 2" }).press("Enter");
  await expect(dialog.getByRole("textbox", { name: "Answer 3" })).toBeFocused();
  await page.keyboard.type("Pizza");
  await dialog.getByRole("radio", { name: "Pick several" }).click();
  await dialog.getByRole("radio", { name: "Pie" }).click();
  await dialog.getByRole("combobox", { name: "Voting closes" }).click();
  await page.getByRole("option", { name: "In 1 hour" }).click();
  await post.click();

  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.pollRequests))
    .toEqual([
      [
        "create",
        10,
        {
          question: "Where should we eat?",
          options: ["Tacos", "Ramen", "Pizza"],
          allowMultiple: true,
          chartType: "pie",
          durationSeconds: 3600,
        },
      ],
    ]);

  const card = page.locator('[data-message-id="90001"]').getByTestId("poll-card");
  await expect(card).toContainText("Where should we eat?");
  await expect(card.getByTestId("poll-status")).toHaveText("No votes yet · 1h left");
  // results stay hidden from voters until they have voted; the creator may look
  await expect(card.getByRole("button", { name: "View results" })).toBeVisible();

  await card.getByRole("checkbox", { name: "Tacos" }).check();
  await card.getByRole("checkbox", { name: "Pizza" }).check();
  await card.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(card.getByTestId("poll-status")).toHaveText("You voted · 1 voter · 1h left");
  // once voted, the card shows what you picked rather than a form
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await expect(card.getByRole("listitem").filter({ hasText: "Tacos" })).toContainText("(your vote)");
  await expect(card.getByRole("listitem").filter({ hasText: "Ramen" })).not.toContainText("(your vote)");

  await card.getByRole("button", { name: "View results" }).click();
  const pie = card.getByTestId("poll-pie-chart");
  await expect(pie).toBeVisible();
  await expect(pie.getByRole("img")).toHaveAttribute("aria-label", "Tacos: 50%, Ramen: 0%, Pizza: 50%");

  // someone else votes: counts arrive live, without anyone's choices
  await page.evaluate(() => (window as any).regression.peerPollVote(10, 90001, [1, 2]));
  await expect(pie.getByRole("listitem").first()).toContainText("2 votes · 50%");
  await expect(card.getByText("2 cast 4 votes", { exact: false })).toBeVisible();

  await card.getByRole("button", { name: "Bar chart" }).click();
  await expect(card.getByTestId("poll-bar-chart")).toBeVisible();
  await expect(card.getByTestId("poll-bar-chart").getByRole("listitem")).toHaveCount(3);

  await card.getByRole("button", { name: "End poll" }).click();
  await page.getByRole("dialog", { name: "End this poll?" }).getByRole("button", { name: "End poll" }).click();
  await expect(card.getByTestId("poll-status")).toHaveText("2 voters · Poll ended");
  await expect(card.getByTestId("poll-bar-chart").getByRole("listitem").first().getByTitle("Most votes")).toBeVisible();
  await expect(card.getByRole("button", { name: "Back to poll" })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.pollRequests.slice(1)))
    .toEqual([
      ["vote", 10, 90001, [1, 3]],
      ["end", 10, 90001],
    ]);
});

test("one-to-one conversations offer files and location pins in the plus menu", async ({ page }) => {
  await openChannel(page);
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  await expect(page.getByRole("textbox", { name: "message channel-30", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "add to message", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Upload a file" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Share location" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Create a poll" })).toHaveCount(0);
});

test("an image dragged off the chat is not attached again, but files dragged in still are", async ({ page }) => {
  await openChannel(page);
  // the one-to-one conversation is where this user may upload
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  await expect(page.getByRole("button", { name: "add to message", exact: true })).toBeVisible();
  const drop = (name: string, fromPage: boolean) =>
    page.evaluate(
      ({ name, fromPage }) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array([1])], name, { type: "image/png" }));
        // a drag off the page begins with a dragstart on it; one from outside never fires it
        const message = document.querySelector("[data-message-id]")!;
        if (fromPage) message.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
        const composer = document.querySelector('[role="textbox"]')!;
        for (const type of ["dragenter", "dragover", "drop"]) {
          composer.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
        }
      },
      { name, fromPage },
    );

  await drop("dragged.png", true);
  await drop("outside.png", false);
  await expect(page.getByRole("img", { name: "outside.png" })).toBeVisible();
  await expect(page.getByRole("img", { name: "dragged.png" })).toHaveCount(0);
});

test("Backspace in an empty composer removes only its last attachment", async ({ page }) => {
  await openChannel(page);
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    data.selectChannel(30);
  });
  const input = page.getByRole("textbox", { name: "message channel-30", exact: true });
  await expect(input).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles([
    { name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("first") },
    { name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("second") },
  ]);
  await expect(page.getByText("second.txt", { exact: true })).toBeVisible();
  await input.fill("x");
  await input.press("Backspace");
  await expect(input).toBeEmpty();
  await expect(page.getByText("second.txt", { exact: true })).toBeVisible();
  await input.press("Control+Backspace");
  await expect(page.getByText("second.txt", { exact: true })).toBeVisible();
  await input.press("Backspace");
  await expect(page.getByText("second.txt", { exact: true })).toHaveCount(0);
  await expect(page.getByText("first.txt", { exact: true })).toBeVisible();
  await input.press("Backspace");
  await expect(page.getByText("first.txt", { exact: true })).toHaveCount(0);
});

/** The text the composer currently paints under one of its highlights. */
const highlighted = (page: Page, name: string) =>
  page.evaluate((key) => Array.from(CSS.highlights.get(key) ?? [], (range) => range.toString()), name);

const underlined = (page: Page) => highlighted(page, "composer-misspelling");

test("links are highlighted as they are typed, but not inside code", async ({ page }) => {
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.click();
  await input.pressSequentially("see http://example.com, <@user:2> `http://code.example` https://example.org/a");
  await expect.poll(() => highlighted(page, "composer-link")).toEqual(["http://example.com", "https://example.org/a"]);
  await input.pressSequentially("bc");
  await expect
    .poll(() => highlighted(page, "composer-link"))
    .toEqual(["http://example.com", "https://example.org/abc"]);
  await input.press("Enter");
  await expect(input).toBeEmpty();
  await expect.poll(() => highlighted(page, "composer-link")).toEqual([]);
});

/** Right-click the middle of the nth underlined word. */
async function rightClickMisspelling(page: Page, index: number) {
  const point = await page.evaluate((at) => {
    const range = Array.from(CSS.highlights.get("composer-misspelling")!)[at];
    if (!(range instanceof Range)) throw new Error("Expected a live spelling highlight range");
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, index);
  await page.mouse.click(point.x, point.y, { button: "right" });
}

test("misspelt words are underlined once typed past, and right-clicking one offers corrections", async ({ page }) => {
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.click();
  await input.pressSequentially("Teh code, `recieve` and <@user:2> are fine but I recieve wierd");
  // the dictionary loads while the browser is idle; the word still being typed is left alone
  await expect.poll(() => underlined(page)).toEqual(["Teh", "recieve"]);
  await input.press("Space");
  await expect.poll(() => underlined(page)).toEqual(["Teh", "recieve", "wierd"]);

  await rightClickMisspelling(page, 1);
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem").first()).toHaveText("receive");
  // no way to add words: corrections come from the dictionary alone
  await expect(menu.getByText(/add to dictionary/i)).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "receive", exact: true }).click();
  await expect(input).toHaveText(/^Teh code, `recieve` and .* are fine but I receive wierd\s*$/);
  await expect(input).toBeFocused();

  // capitalised as the word it replaces
  await rightClickMisspelling(page, 0);
  await page.getByRole("menuitem", { name: "The", exact: true }).click();
  await expect.poll(() => underlined(page)).toEqual(["wierd"]);
});

test("/spoiler sends its text hidden, and is not sent without any", async ({ page }) => {
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("/spo");
  await expect(page.getByRole("option", { name: /spoiler/i })).toBeVisible();
  await input.press("Tab");
  await input.pressSequentially("the butler | did it");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages.map((sent: any) => sent.content)))
    .toEqual(["||the butler \\| did it||"]);

  // enter first completes the command; with nothing after it, the draft stays and says why
  await input.fill("/spoiler");
  await input.press("Enter");
  await expect(input).toHaveText("/spoiler");
  await input.press("Enter");
  await expect(page.getByText("Add a message after /spoiler.")).toBeVisible();
  await expect(input).toHaveText("/spoiler");
  await expect.poll(() => page.evaluate(() => (window as any).regression.profileMessages.length)).toBe(1);
});

async function openPrivateChat(page: Page) {
  await openChannel(page);
  await page.evaluate(() => {
    (window as any).regression.data.selectServer(null);
    (window as any).regression.data.selectChannel(30);
  });
  return page.getByRole("textbox", { name: "message channel-30", exact: true });
}

test("only a moving pointer moves the command list's highlight, and a pick replaces the whole command", async ({
  page,
}) => {
  const input = await openPrivateChat(page);
  await input.fill("/");
  const options = page.getByRole("option");
  await expect(options).toHaveCount(3);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");

  // a list opening under a resting pointer only gets the pointer's boundary events
  await options.last().dispatchEvent("mouseover");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await options.last().hover();
  await expect(options.last()).toHaveAttribute("aria-selected", "true");

  // picking from inside `/spo|iler` leaves no `iler` behind, and the hint takes over
  await input.fill("/spoiler hi");
  await input.press("Home");
  for (let index = 0; index < 4; index += 1) await input.press("ArrowRight");
  await expect(page.getByRole("option", { name: /spoiler/i })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveText("/spoiler hi");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.getByText("Hide the message until it is clicked")).toBeVisible();
});

test("/buzz sends once typed out, and one still cooling down stays put without its list", async ({ page }) => {
  const input = await openPrivateChat(page);
  const buzzes = () => page.evaluate(() => (window as any).regression.buzzRequests);

  await input.fill("/buzz");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.getByText("enter to send")).toBeVisible();
  await input.press("Enter");
  await expect.poll(buzzes).toEqual([30]);
  await expect(input).toHaveText("");

  await input.fill("/buzz");
  await input.press("Enter");
  await expect(page.getByText("You can buzz again in 30s.")).toBeVisible();
  await expect.poll(buzzes).toEqual([30, 30]);
  await expect(input).toHaveText("/buzz");
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

test("pasting text over the same text leaves the caret after it", async ({ page }) => {
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  const selectedText = () => page.evaluate(() => window.getSelection()?.toString());
  await input.fill("hello");
  await input.press("Control+a");
  await expect.poll(selectedText).toBe("hello");
  await input.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "hello");
    // Firefox does not keep data passed to a constructed ClipboardEvent.
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });
    element.dispatchEvent(paste);
  });
  await expect.poll(selectedText).toBe("");
  await input.pressSequentially("!");
  await expect(input).toHaveText("hello!");
});

test("the composer's right-click menu marks spoilers, cuts, and pastes plain text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openChannel(page);
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("the end is nigh");
  await input.press("ControlOrMeta+a");
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark as spoiler" }).click();
  await expect(input).toHaveText("||the end is nigh||");

  // cut takes exactly what ctrl+x would, leaving the composer empty
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select all" }).click();
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Cut" }).click();
  await expect(input).toHaveText("");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("||the end is nigh||");

  // a paste lands where the caret was when the menu opened, here from the keyboard's menu key
  await page.evaluate(() => navigator.clipboard.writeText("pasted "));
  await input.fill("before after");
  await input.press("End");
  for (let step = 0; step < "after".length; step += 1) await input.press("ArrowLeft");
  await input.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Paste as plain text" }).click();
  await expect(input).toHaveText("before pasted after");
  await expect(input).toBeFocused();
});

test("menu Paste still inserts text when the browser refuses image clipboard access", async ({ page }) => {
  await openChannel(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        read: async () => {
          throw new DOMException("Image clipboard access unavailable", "NotAllowedError");
        },
        readText: async () => "pasted text",
      },
    });
  });
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("replace this");
  await input.press("ControlOrMeta+a");
  await input.press("Shift+F10");
  await page.getByRole("menuitem", { name: /^Paste\s*(?:Ctrl|⌘)/ }).click();
  await expect(input).toHaveText("pasted text");
  await expect(input).toBeFocused();
});

test("paste and send inserts clipboard text and preserves the reply target", async ({ page }) => {
  await openChannel(page);
  const input = await replyToFirstMessage(page);
  await input.fill("Hello ");
  await input.press("End");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => "from clipboard" },
    });
  });
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Paste and send", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.profileMessages))
    .toEqual([
      {
        channelId: 10,
        content: "Hello from clipboard",
        replyToMessageId: 1000,
        nonce: expect.any(String),
        queueIfUnreachable: true,
      },
    ]);
  await expect(input).toHaveText("");
});
