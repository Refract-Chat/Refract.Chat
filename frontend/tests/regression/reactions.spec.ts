import { expect, test, type Locator, type Page, type Route } from "./test";

type Reactor = { id: number; username: string };
type Reaction = {
  emojiKey: string;
  emoji: string;
  customEmoji: null;
  count: number;
  me: boolean;
  users: Reactor[];
};
const owner = { id: 1, username: "owner" };

test("foreign custom reactions render and toggle without importing their emoji pack", async ({ page }) => {
  const { row } = await reactionScenario(page);
  const mediaPath = "/api/v1/media/custom_emoji/media%3Aremote.example%3A11111111-1111-4111-8111-111111111111";
  const customEmoji = {
    id: 999,
    guid: "emoji:remote.example:11111111-1111-4111-8111-111111111111",
    name: "foreign-party",
    serverId: -1,
    packId: null,
    media: { url: mediaPath, extension: "gif" },
    createdBy: null,
    createdAt: 1,
    updatedAt: 1,
  };
  await page.route(`**${mediaPath}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
    }),
  );
  await page.evaluate((customEmoji) => {
    (window as any).regression.deliver("channel:message:reaction:added", {
      channelId: 30,
      messageId: 3000,
      userId: 2,
      user: { id: 2, username: "peer" },
      emojiKey: "custom:999",
      emoji: null,
      customEmojiId: 999,
      customEmoji,
    });
  }, customEmoji);
  const chip = row.getByRole("button", { name: ":foreign-party:", exact: true });
  await expect(chip).toHaveText("1");
  await expect(chip.locator("img")).toHaveAttribute("src", mediaPath);
  let pending: Route | undefined;
  await page.route("**/message/channel/30/3000/reactions", (route) => {
    pending = route;
  });
  await chip.click();
  await expect.poll(() => pending?.request().postDataJSON()).toEqual({ customEmojiId: 999 });
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(chip.locator("img")).toHaveAttribute("src", mediaPath);
  await pending!.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      success: true,
      reactions: [
        {
          emojiKey: "custom:999",
          emoji: null,
          customEmoji,
          count: 2,
          me: true,
          users: [owner, { id: 2, username: "peer" }],
        },
      ],
    }),
  });
  await expect(chip).toHaveText("2");
});

async function reactionScenario(page: Page, channelId = 30, newMessage = false, emojiPacks = false) {
  const messageId = channelId * 100 + (newMessage ? 2 : 0);
  const pending: { route: Route; method: string; reactions: Reaction[] }[] = [];
  let saved: Reaction[] = [];
  const addSaved = (emoji: string, user: Reactor) => {
    let reaction = saved.find((entry) => entry.emojiKey === emoji);
    if (!reaction) {
      reaction = { emojiKey: emoji, emoji, customEmoji: null, count: 0, me: false, users: [] };
      saved.push(reaction);
    }
    if (!reaction.users.some((entry) => entry.id === user.id)) reaction.users.push(user);
    reaction.count = reaction.users.length;
    reaction.me = reaction.users.some((entry) => entry.id === owner.id);
  };
  const removeSaved = (emoji: string, userId: number) => {
    const reaction = saved.find((entry) => entry.emojiKey === emoji);
    if (!reaction) return;
    reaction.users = reaction.users.filter((entry) => entry.id !== userId);
    reaction.count = reaction.users.length;
    reaction.me = reaction.users.some((entry) => entry.id === owner.id);
    saved = saved.filter((entry) => entry.count > 0);
  };
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/message/channel/*/*/reactions**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      const emoji = request.postDataJSON().emoji;
      addSaved(emoji, owner);
    } else if (request.method() === "DELETE") {
      const emoji = decodeURIComponent(new URL(request.url()).pathname.split("/").at(-1)!);
      removeSaved(emoji, owner.id);
    }
    // Capture the server snapshot now, but let the test delay or reorder delivery.
    pending.push({ route, method: request.method(), reactions: structuredClone(saved) });
  });
  await page.goto(`/tests/regression/index.html?chat${emojiPacks ? "&emojiPacks" : ""}`);
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  if (channelId === 10) {
    await page.evaluate(() => (window as any).regression.data.selectServer(1));
    await page.waitForFunction(() => (window as any).regression.data.channels.some((item: any) => item.id === 10));
  }
  await page.evaluate(async (id) => {
    await (window as any).regression.data.selectChannel(id, { refreshHistory: true });
  }, channelId);
  if (newMessage) {
    await page.evaluate(({ messageId, channelId }) => (window as any).regression.emit(messageId, channelId), {
      messageId,
      channelId,
    });
  }
  const respond = (index: number) =>
    pending[index].route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, reactions: pending[index].reactions }),
    });
  const rejectAdd = (index: number) => {
    const emoji = pending[index].route.request().postDataJSON().emoji;
    removeSaved(emoji, owner.id);
    return pending[index].route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: { code: "forbidden", message: "Reaction refused" } }),
    });
  };
  const row = page.locator(`[data-message-id="${messageId}"]`);
  await expect(row).toBeVisible();
  const addRemote = async (emoji: string, userId: number, username = userId === 2 ? "peer" : "other") => {
    const user = { id: userId, username };
    addSaved(emoji, user);
    await page.evaluate(
      ({ channelId, messageId, emoji, user }) => {
        (window as any).regression.deliver("channel:message:reaction:added", {
          channelId,
          messageId,
          userId: user.id,
          user,
          emojiKey: emoji,
          emoji,
        });
      },
      { channelId, messageId, emoji, user },
    );
  };
  const removeRemote = async (emoji: string, userId: number) => {
    removeSaved(emoji, userId);
    await page.evaluate(
      ({ channelId, messageId, emojiKey, userId }) =>
        (window as any).regression.deliver("channel:message:reaction:removed", {
          channelId,
          messageId,
          emojiKey,
          userId,
        }),
      { channelId, messageId, emojiKey: emoji, userId },
    );
  };
  return { pending, respond, row, addRemote, removeRemote, rejectAdd };
}

// from the top of the grid to further down it; each pick opens the full picker, so a few do
const distinctEmoji = [..."😀🙂🥰😚"];

async function pickFromGrid(page: Page, row: Locator, emoji: string) {
  await row.hover();
  await row.getByTitle("add reaction").first().click();
  await page.getByRole("dialog").getByRole("button", { name: emoji, exact: true }).click();
  await expect(page.getByPlaceholder(/search .*shift-click for several/)).not.toBeVisible();
}

async function pickFromSearch(page: Page, row: Locator, emoji: string, query: string) {
  await row.hover();
  await row.getByTitle("add reaction").first().click();
  const search = page.getByPlaceholder(/search .*shift-click for several/);
  await search.fill(query);
  await page.getByRole("dialog").getByRole("button", { name: emoji, exact: true }).click();
  await expect(search).not.toBeVisible();
}

test("standard and custom emoji share one scrollbar and matching button sizes", async ({ page }) => {
  const { row } = await reactionScenario(page, 30, false, true);
  await row.hover();
  await row.getByTitle("add reaction").first().click();
  const picker = page.getByRole("dialog");
  const search = picker.getByPlaceholder(/search .*shift-click for several/);
  await expect(picker.getByRole("button", { name: "😀", exact: true })).toBeVisible();

  const scrollable = await picker.evaluate(
    (element) =>
      Array.from(element.querySelectorAll<HTMLElement>("*")).filter((child) => {
        const style = getComputedStyle(child);
        return /auto|scroll/.test(style.overflowY) && child.scrollHeight > child.clientHeight;
      }).length,
  );
  expect(scrollable).toBe(1);
  await picker.getByRole("button", { name: "Test pack" }).scrollIntoViewIfNeeded();
  expect(await picker.locator("[data-emoji-scroll]").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await search.fill("grinning");
  const standard = picker.getByRole("button", { name: "😀", exact: true });
  const custom = picker.getByRole("button", { name: ":grinning_custom:", exact: true });
  await expect(standard).toBeVisible();
  await expect(custom).toBeVisible();
  const standardRect = (await standard.boundingBox())!;
  const customRect = (await custom.boundingBox())!;
  expect({ width: standardRect.width, height: standardRect.height }).toEqual({
    width: customRect.width,
    height: customRect.height,
  });
});

test("the message toolbar stays while its reaction picker is open, and goes once it closes", async ({ page }) => {
  const { row } = await reactionScenario(page);
  const toolbar = row.locator("[data-message-actions]");
  await row.hover();
  await toolbar.getByTitle("add reaction").click();
  const emoji = page.getByRole("dialog").getByRole("button", { name: "😀", exact: true });
  await emoji.hover();
  await expect(emoji).toHaveCSS("cursor", "pointer");
  expect(await row.evaluate((element) => element.matches(":hover"))).toBe(false);
  await expect(toolbar).toHaveCSS("opacity", "1");

  await emoji.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(toolbar).toHaveCSS("opacity", "0");
});

test("the reaction picker stays anchored while shift-clicking adds and wraps reaction chips", async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 760 });
  const { pending, respond, row, addRemote } = await reactionScenario(page);
  for (const emoji of ["👍", "❤️", "😂", "😮", "😢", "🚀"]) await addRemote(emoji, 2);

  await row.hover();
  const trigger = row.locator("[data-message-reactions]").getByRole("button", { name: "add reaction" });
  const initialTrigger = await trigger.boundingBox();
  await trigger.click();
  const picker = page.getByRole("dialog");
  const pickerPosition = () =>
    picker.evaluate((element) => {
      const { x, y } = element.parentElement!.getBoundingClientRect();
      return { x, y };
    });
  await expect(picker.getByRole("button", { name: "😀", exact: true })).toBeVisible();
  const initialPosition = await pickerPosition();

  for (const [index, emoji] of distinctEmoji.entries()) {
    await picker.getByRole("button", { name: emoji, exact: true }).click({ modifiers: ["Shift"] });
    await expect.poll(() => pending.length).toBe(index + 1);
    await respond(index);
    await expect(row.getByTitle(emoji, { exact: true })).toHaveText(`${emoji}1`);
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    await expect(picker).toBeVisible();
    expect(await pickerPosition()).toEqual(initialPosition);
  }

  expect((await trigger.boundingBox())!.y).toBeGreaterThan(initialTrigger!.y);
  await page.keyboard.press("Escape");
  await expect(picker).not.toBeVisible();
  await row.hover();
  await trigger.click();
  await expect(picker.getByRole("button", { name: "😀", exact: true })).toBeVisible();
  await expect.poll(pickerPosition).not.toEqual(initialPosition);
  await page.keyboard.press("Escape");
});

for (const channelId of [10, 30]) {
  test(`distinct grid reactions each take one click on a new message in channel ${channelId}`, async ({ page }) => {
    await page.setViewportSize({ width: 540, height: 760 });
    const { pending, respond, row } = await reactionScenario(page, channelId, true);
    for (const [index, emoji] of distinctEmoji.entries()) {
      await test.step(`single pick ${index + 1}: ${emoji}`, async () => {
        await pickFromGrid(page, row, emoji);
        await expect.poll(() => pending.length).toBe(index + 1);
        expect(pending[index].method).toBe("PUT");
        await expect(row.getByTitle(emoji, { exact: true })).toHaveText(`${emoji}1`);
        await respond(index);
      });
    }
    await page.evaluate(() => (window as any).regression.data.selectChannel(31));
    await expect(page.locator('[data-message-id="3100"]')).toBeVisible();
    await page.evaluate((id) => (window as any).regression.data.selectChannel(id), channelId);
    for (const emoji of distinctEmoji) {
      await expect(row.getByTitle(emoji, { exact: true })).toHaveText(`${emoji}1`);
    }
  });
}

test("selecting the same emoji again adds at most one reaction, including while the first request is pending", async ({
  page,
}) => {
  const { pending, respond, row } = await reactionScenario(page);
  for (let pick = 0; pick < 3; pick++) {
    await pickFromGrid(page, row, "😀");
    await expect(row.getByTitle("😀", { exact: true })).toHaveText("😀1");
    await expect(row.getByTitle("😀", { exact: true })).toHaveAttribute("aria-pressed", "true");
  }
  expect(pending.map((entry) => entry.method)).toEqual(["PUT"]);
  await respond(0);
  await pickFromSearch(page, row, "😀", "grinning face");
  await expect(row.getByTitle("😀", { exact: true })).toHaveText("😀1");
  expect(pending.map((entry) => entry.method)).toEqual(["PUT"]);

  // Removing one's reaction remains an explicit click on its chip.
  await row.getByTitle("😀", { exact: true }).click();
  await expect.poll(() => pending.length).toBe(2);
  expect(pending[1].method).toBe("DELETE");
  await respond(1);
  await expect(row.getByTitle("😀", { exact: true })).toHaveCount(0);
});

test("quick reactions sit left of the picker, react in one click, and follow the emoji used most", async ({ page }) => {
  const { pending, respond, row } = await reactionScenario(page);
  const quick = (emoji: string) => row.getByRole("button", { name: `React with ${emoji}`, exact: true });
  await row.hover();
  // five to start with, before the picker: happy, sad, laughing, thumbs up and a heart
  const toolbarTitles = await row
    .locator("button[title^='React with'], button[title='add reaction']")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("title")));
  expect(toolbarTitles.slice(0, 6)).toEqual([
    "React with 😀",
    "React with 😢",
    "React with 😂",
    "React with 👍",
    "React with ❤️",
    "add reaction",
  ]);

  await quick("👍").click();
  await expect.poll(() => pending.length).toBe(1);
  expect(pending[0].route.request().postDataJSON()).toEqual({ emoji: "👍" });
  await respond(0);
  await expect(row.getByTitle("👍", { exact: true })).toHaveText("👍1");
  await expect(quick("👍")).toHaveAttribute("aria-pressed", "true");

  // once given, the same button takes it back
  await quick("👍").click();
  await expect.poll(() => pending.length).toBe(2);
  expect(pending[1].method).toBe("DELETE");
  await respond(1);
  await expect(row.getByTitle("👍", { exact: true })).toHaveCount(0);

  // an emoji picked from the picker joins the row: the most used first, then
  // the most recent, with the defaults filling what is left
  await pickFromSearch(page, row, "🚀", "rocket");
  await respond(2);
  await row.hover();
  await expect
    .poll(() =>
      row
        .locator("button[title^='React with']")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("title"))),
    )
    .toEqual(["React with 🚀", "React with 👍", "React with 😀", "React with 😢", "React with 😂"]);
});

test("back-to-back add actions remain idempotent before React renders and immediately after acknowledgement", async ({
  page,
}) => {
  const { pending, respond, row } = await reactionScenario(page);
  const completed = page.evaluate(async () => {
    const data = (window as any).regression.data;
    const first = data.addReaction(3000, { emoji: "😀" });
    const repeated = data.addReaction(3000, { emoji: "😀" });
    await first;
    await repeated;
    await data.addReaction(3000, { emoji: "😀" });
  });
  await expect.poll(() => pending.length).toBe(1);
  await respond(0);
  await completed;
  await expect(row.getByTitle("😀", { exact: true })).toHaveText("😀1");
  expect(pending.map((entry) => entry.method)).toEqual(["PUT"]);
});

test("existing emoji merge into one chip with unique reactors and plain names on hover", async ({ page }) => {
  const { pending, respond, row, addRemote, removeRemote } = await reactionScenario(page);
  await addRemote("🚀", 2);
  await addRemote("🚀", 2);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀1");
  // A supplied reactor name also works when the person is outside the loaded member list.
  await addRemote("🚀", 42, "Remote Visitor");
  await pickFromSearch(page, row, "🚀", "rocket");
  await expect.poll(() => pending.length).toBe(1);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveCount(1);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀3");
  await respond(0);
  await addRemote("🚀", 1, "owner");
  await addRemote("🚀", 42, "Remote Visitor");
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀3");
  await row.getByTitle("🚀", { exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText(/peer\s+Remote Visitor\s+owner/);
  await expect(page.getByRole("tooltip").locator("img, svg")).toHaveCount(0);

  await page.evaluate(() => (window as any).regression.data.selectChannel(31));
  await expect(page.locator('[data-message-id="3100"]')).toBeVisible();
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀3");
  await row.getByTitle("🚀", { exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText(/peer\s+Remote Visitor\s+owner/);

  await removeRemote("🚀", 2);
  await removeRemote("🚀", 2);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀2");
  await expect(page.getByRole("tooltip")).toHaveText(/Remote Visitor\s+owner/);
});

for (const channelId of [10, 30]) {
  test(`successive reactions survive delayed responses and channel switches in channel ${channelId}`, async ({
    page,
  }) => {
    const { pending, respond, row } = await reactionScenario(page, channelId);
    await row.hover();
    await row.getByTitle("add reaction").click();
    const search = page.getByPlaceholder(/search .*shift-click for several/);
    await search.fill("grinning face");
    await page.getByRole("button", { name: "😀", exact: true }).click({ modifiers: ["Shift"] });
    await expect(search).toBeVisible();
    await search.fill("rocket");
    await page.getByRole("button", { name: "🚀", exact: true }).click();
    await expect.poll(() => pending.length).toBe(2);
    await expect(row.getByTitle("😀", { exact: true })).toHaveText("😀1");
    await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀1");

    await respond(1);
    await respond(0);
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    await expect(row.getByTitle("😀", { exact: true })).toHaveText("😀1");
    await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀1");

    await page.evaluate(() => (window as any).regression.data.selectChannel(31));
    await expect(page.locator('[data-message-id="3100"]')).toBeVisible();
    await page.evaluate((id) => (window as any).regression.data.selectChannel(id), channelId);
    await expect(row.getByTitle("😀", { exact: true })).toHaveText("😀1");
    await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀1");
  });
}

test("rapidly toggling the same reaction sends add then remove and ignores old socket echoes", async ({ page }) => {
  const { pending, respond, row } = await reactionScenario(page);
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    void data.toggleReaction(3000, { emoji: "🚀" });
    void data.toggleReaction(3000, { emoji: "🚀" });
  });
  await expect.poll(() => pending.length).toBe(1);
  expect(pending[0].method).toBe("PUT");
  await expect(row.getByTitle("🚀", { exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).regression.deliver("channel:message:reaction:added", {
      channelId: 30,
      messageId: 3000,
      userId: 1,
      emojiKey: "🚀",
      emoji: "🚀",
    });
  });
  await expect(row.getByTitle("🚀", { exact: true })).toHaveCount(0);
  await respond(0);
  await expect.poll(() => pending.length).toBe(2);
  expect(pending[1].method).toBe("DELETE");
  await respond(1);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveCount(0);
});

test("a delayed response preserves peers reacting with the same emoji, including during reconciliation", async ({
  page,
}) => {
  const { pending, respond, row, addRemote } = await reactionScenario(page);
  await page.evaluate(() => {
    void (window as any).regression.data.toggleReaction(3000, { emoji: "🚀" });
  });
  await expect.poll(() => pending.length).toBe(1);
  await addRemote("🚀", 2);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀2");
  await respond(0);
  await expect.poll(() => pending.length).toBe(2);
  expect(pending[1].method).toBe("GET");
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀2");

  // The refresh can itself be overtaken by another peer's event.
  await addRemote("🚀", 3);
  await respond(1);
  await expect.poll(() => pending.length).toBe(3);
  expect(pending[2].method).toBe("GET");
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀3");
  await respond(2);
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀3");
});

test("a failed reaction rolls back without removing a newer successful reaction", async ({ page }) => {
  const { pending, respond, row, rejectAdd } = await reactionScenario(page);
  await page.evaluate(() => {
    const data = (window as any).regression.data;
    void data.toggleReaction(3000, { emoji: "😀" });
    void data.toggleReaction(3000, { emoji: "🚀" });
  });
  await expect.poll(() => pending.length).toBe(2);
  await rejectAdd(0);
  await expect.poll(() => pending.length).toBe(3);
  expect(pending[2].method).toBe("GET");
  await respond(1);
  await respond(2);
  await expect(row.getByTitle("😀", { exact: true })).toHaveCount(0);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀1");
});

test("copying selected messages leaves their reactions out", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { row, addRemote } = await reactionScenario(page);
  await row.hover();
  await addRemote("🚀", 2);
  await expect(row.getByTitle("🚀", { exact: true })).toHaveText("🚀1");
  // both rows, reactions and all, as a selection dragged across them would
  // cover - including the hidden hover toolbar's quick reactions
  await row.evaluate((element) => {
    const range = document.createRange();
    range.setStartBefore(element);
    range.setEndAfter(document.querySelector('[data-message-id="3001"]')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await expect(row.locator("[data-message-actions]")).toBeVisible();
  await page.keyboard.press("Control+C");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("message-3000");
  expect(copied).toContain("message-3001");
  expect(copied).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(copied).not.toMatch(/\b1\s*$/m);
});
