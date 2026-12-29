import { expect, test } from "./test";
import { findLastMessageBefore } from "../../src/lib/visibleMessages";
import { installPausedClock } from "./clock";

test.use({ timezoneId: "Australia/Perth" });

test("welcome messages render as server events with a member mention and no user actions", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(() => {
    const control = (window as any).regression;
    const createdAt = Date.now();
    control.emit(8000, 10, 2, undefined, { content: "Before the welcome", createdAt });
    control.emit(8001, 10, 2, undefined, {
      createdBy: null,
      author: null,
      systemType: "member_joined",
      content: "Welcome <@user:2> to the server!",
      createdAt: createdAt + 1000,
    });
    control.emit(8002, 10, 2, undefined, { content: "After the welcome", createdAt: createdAt + 2000 });
  });
  const welcome = page.locator('[data-message-id="8001"]');
  await expect(welcome).toHaveAttribute("data-message-system-type", "member_joined");
  await expect(welcome).toContainText("Server event:");
  await expect(welcome).toContainText("Welcome @peer to the server!");
  await expect(welcome.locator("time")).toHaveText(/^\d\d:\d\d [AP]M$/);
  await expect(welcome.locator('[data-slot="avatar"]')).toHaveCount(0);
  await expect(welcome).not.toContainText("Unknown");
  await welcome.hover();
  await expect(welcome.getByRole("button")).toHaveCount(0);
  await welcome.click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  const after = page.locator('[data-message-id="8002"]');
  await expect(after).toContainText("peer");
  await expect(after.locator('[data-slot="avatar"]')).toBeVisible();
});

test("ordinary messages from deleted users retain their author label without becoming server events", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(() => {
    (window as any).regression.emit(8010, 10, 2, undefined, {
      createdBy: null,
      author: null,
      content: "**A message from a deleted account**",
      media: [
        {
          id: 810,
          extension: "txt",
          filename: "history.txt",
          size: 200,
          url: "/api/v1/media/message_attachment/history",
        },
      ],
      reactions: [{ emojiKey: "👍", emoji: "👍", customEmoji: null, count: 2, me: false, users: [] }],
      createdAt: Date.now(),
    });
  });
  const row = page.locator('[data-message-id="8010"]');
  await expect(row).toContainText("Deleted user");
  await expect(row).toContainText("A message from a deleted account");
  await expect(row.locator("strong")).toHaveText("A message from a deleted account");
  await expect(row.getByText("history.txt", { exact: true })).toBeVisible();
  await expect(row.locator("[data-message-reactions]").getByRole("button", { name: "👍", exact: true })).toContainText(
    "2",
  );
  await expect(row).not.toHaveAttribute("data-message-system-type");
  await expect(row).not.toContainText("Server event");
  await expect(row.locator(".lucide-user-plus")).toHaveCount(0);
  await row.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "View Profile", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  const composer = page.locator("[data-message-composer]");
  await expect(composer).toContainText("replying to");
  await expect(composer).toContainText("Deleted user");
  await expect(composer).not.toContainText("Server event");
});

test("day separators distinguish local dates and refresh after midnight", async ({ page }) => {
  await installPausedClock(page, new Date("2026-10-09T23:59:40+08:00"));
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?chat");
  await page.waitForFunction(() => {
    const data = (window as any).regression?.data;
    return data && !data.isLoadingInitialData;
  });
  const labels = await page.evaluate(async () => {
    const control = (window as any).regression;
    control.scrollHistory(0);
    await control.data.selectChannel(30, { refreshHistory: true });
    const dates = [
      new Date(2025, 9, 7, 12),
      new Date(2026, 9, 7, 12),
      new Date(2026, 9, 8, 12),
      new Date(2026, 9, 9, 12),
      new Date(2026, 9, 9, 12, 1),
    ];
    dates.forEach((date, index) => control.emit(8000 + index, 30, 2, undefined, { createdAt: date.getTime() }));
    return [
      new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(dates[0]),
      new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(dates[1]),
      new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(dates[2]),
    ];
  });
  const separators = page.getByRole("separator");
  await expect(separators).toHaveText([labels[0], labels[1], "Yesterday", "Today"]);
  // each run of messages says its own day, so there is no scrolling up to the separator for it
  await expect(page.locator('[data-message-id="8001"]')).toContainText(`${labels[1]}, 12:00`);
  await expect(page.locator('[data-message-id="8002"]')).toContainText("Yesterday, 12:00");
  await expect(page.locator('[data-message-id="8003"]')).not.toContainText("Today");
  // Crossing midnight must start a fresh author group, while today's two messages stay grouped.
  await expect(page.locator('[data-message-id="8003"]')).toContainText("peer");
  await expect(page.locator('[data-message-id="8004"]')).not.toContainText("peer");
  await page.clock.fastForward(31_000);
  await expect(separators).toHaveText([labels[0], labels[1], labels[2], "Yesterday"]);
  await expect(page.locator('[data-message-id="8003"]')).toContainText("Yesterday, 12:00");
});

test("read tracking finds the last eligible row without measuring the whole history", () => {
  let measurements = 0;
  const rows = Array.from({ length: 4096 }, (_, index) => ({
    getBoundingClientRect() {
      measurements++;
      return { top: index * 24 };
    },
  })) as unknown as HTMLElement[];
  expect(findLastMessageBefore(rows, 24000)).toBe(rows[999]);
  expect(measurements).toBeLessThanOrEqual(13);
  expect(findLastMessageBefore(rows, 0)).toBeNull();
  expect(findLastMessageBefore(rows, Infinity)).toBe(rows[4095]);
  expect(findLastMessageBefore([], 100)).toBeNull();
});

for (const width of [360, 900]) {
  test(`chat and composer wrap at ${width}px while code scrolls independently`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/tests/regression/index.html?chat");
    await page.waitForFunction(() => {
      const data = (window as any).regression?.data;
      return data && !data.isLoadingInitialData;
    });
    await page.evaluate(async () => {
      const control = (window as any).regression;
      control.chatHistory();
      await control.data.selectChannel(30, { refreshHistory: true });
    });
    const row = page.locator('[data-message-id="5079"]');
    await expect(row).toContainText("second line");
    await expect(row.getByAltText("wide image")).toBeVisible();
    await expect
      .poll(() => row.getByAltText("wide image").evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBe(1200);
    const dimensions = await row.evaluate((element) => {
      const pre = element.querySelector("pre")!;
      return {
        rowWidth: element.clientWidth,
        rowScroll: element.scrollWidth,
        pageWidth: document.documentElement.clientWidth,
        pageScroll: document.documentElement.scrollWidth,
        codeWidth: pre.clientWidth,
        codeScroll: pre.scrollWidth,
      };
    });
    expect(dimensions.rowScroll).toBeLessThanOrEqual(dimensions.rowWidth + 1);
    expect(dimensions.pageScroll).toBeLessThanOrEqual(dimensions.pageWidth + 1);
    expect(dimensions.codeScroll).toBeGreaterThan(dimensions.codeWidth);
    // a grouped message's time sits on one line in its gutter, clear of the message ("09:17 AM" once wrapped)
    const gutter = await page.locator('[data-message-id="5078"]').evaluate((element) => {
      const time = element.querySelector<HTMLElement>(":scope > span > time")!;
      // the harness has no web fonts: widen the fallback's "09:24 AM" (42px) past the app's Inter (47px)
      time.style.letterSpacing = "0.75px";
      const range = document.createRange();
      range.selectNodeContents(time);
      const text = range.getBoundingClientRect();
      const row = element.getBoundingClientRect();
      const content = element.querySelector(":scope > div")!.getBoundingClientRect();
      return {
        text: time.textContent,
        width: text.width,
        lines: range.getClientRects().length,
        left: text.left - row.left,
        gap: content.left - text.right,
      };
    });
    expect(gutter.text).toMatch(/^\d\d:\d\d [AP]M$/);
    expect(gutter.lines).toBe(1);
    expect(gutter.width).toBeGreaterThan(47);
    expect(gutter.left).toBeGreaterThanOrEqual(4);
    expect(gutter.gap).toBeGreaterThanOrEqual(4);
    const input = page.locator('[contenteditable="true"]');
    await input.fill("draftword".repeat(100) + "\nnext line");
    await expect(input).toContainText("next line");
    const composer = await input.evaluate((element) => ({
      width: element.clientWidth,
      scroll: element.scrollWidth,
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(composer.scroll).toBeLessThanOrEqual(composer.width + 1);
    expect(composer.height).toBeLessThanOrEqual(96);
    expect(composer.scrollHeight).toBeGreaterThan(composer.height);
    await expect(row).toContainText("second line");
  });
}

test("where a message stands at other instances sits in one column at the top right of every message, header or not", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(() => {
    const control = (window as any).regression;
    const at = Date.now();
    const texts = ["hello", "i cant join", "a message long enough to wrap onto several lines ".repeat(12), "sad face"];
    // the viewer's own, one after another, so the first has a header and the rest are grouped under it
    texts.forEach((content, index) => {
      control.emit(8200 + index, 10, 1, undefined, { content, createdAt: at + index * 1000 });
    });
    ["failed", "failed", "pending", "delivered"].forEach((state, index) => {
      control.deliver("federation:delivery:updated", {
        kind: "message",
        id: 8200 + index,
        channelId: 10,
        domain: "remote.example",
        state,
        at: at + index,
      });
    });
  });
  const badges = page.locator("[data-message-id] [data-federation-delivery]");
  await expect(badges).toHaveCount(4);
  const placed = await page.evaluate(() =>
    [8200, 8201, 8202, 8203].map((id) => {
      const row = document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
      const badge = row.querySelector<HTMLElement>("[data-federation-delivery]")!;
      const content = row.querySelector<HTMLElement>(".whitespace-pre-wrap")!;
      const range = document.createRange();
      range.selectNodeContents(content);
      const [firstLine] = range.getClientRects();
      const at = badge.getBoundingClientRect();
      const within = row.getBoundingClientRect();
      return {
        state: badge.dataset.federationDelivery,
        right: at.right,
        fromRowRight: within.right - at.right,
        fromRowLeft: at.left - within.left,
        fromRowTop: at.top - within.top,
        // its middle against the first line of the message's text
        aboveLine: firstLine.top - (at.top + at.height / 2),
        belowLine: at.top + at.height / 2 - firstLine.bottom,
        clearOfText: at.left - content.getBoundingClientRect().right,
        opacity: getComputedStyle(badge).opacity,
        hasHeader: !!row.querySelector(":scope > div .font-semibold"),
      };
    }),
  );
  expect(placed.map((badge) => badge.state)).toEqual(["failed", "failed", "sending", "delivered"]);
  // the first message of the group has a header above its text; the rest are text only
  expect(placed.map((badge) => badge.hasHeader)).toEqual([true, false, false, false]);
  for (const badge of placed) {
    // one column: each ends where the first does, at the row's edge, never in the gutter or beside the time
    expect(Math.abs(badge.right - placed[0].right)).toBeLessThanOrEqual(0.5);
    expect(badge.fromRowRight).toBeGreaterThanOrEqual(0);
    expect(badge.fromRowRight).toBeLessThanOrEqual(12);
    expect(badge.fromRowLeft).toBeGreaterThan(200);
    // the same corner of the row whether or not it has a header, level with a grouped message's first line
    expect(Math.abs(badge.fromRowTop - placed[0].fromRowTop)).toBeLessThanOrEqual(0.5);
    if (!badge.hasHeader) {
      expect(badge.aboveLine).toBeLessThanOrEqual(0);
      expect(badge.belowLine).toBeLessThanOrEqual(0);
    }
    // and the text wraps before it rather than running under it
    expect(badge.clearOfText).toBeGreaterThanOrEqual(4);
  }
  // a failure always shows, and so does one still on its way; only the tick waits for its message to be hovered
  expect(placed.map((badge) => badge.opacity)).toEqual(["1", "1", "1", "0"]);
  const delivered = page.locator('[data-message-id="8203"]');
  await delivered.hover();
  await expect(delivered.locator("[data-federation-delivery=delivered]")).toHaveCSS("opacity", "1");
  // its place is kept while hidden, so hovering moves nothing
  const hovered = await delivered.locator("[data-federation-delivery]").evaluate((badge) => {
    const at = badge.getBoundingClientRect();
    return at.right;
  });
  expect(Math.abs(hovered - placed[3].right)).toBeLessThanOrEqual(0.5);
});

test("a pinned message keeps where it stands in the same column, with its pin beside it and clear of the text", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(() => {
    const control = (window as any).regression;
    const at = Date.now();
    const long = "a message long enough to wrap onto several lines ".repeat(12);
    // the viewer's own: a plain one, then a pinned one grouped under it, each long enough to reach the edge
    [8300, 8301].forEach((id, index) => {
      control.emit(id, 10, 1, undefined, { content: long, createdAt: at + index * 1000 });
      control.deliver("federation:delivery:updated", {
        kind: "message",
        id,
        channelId: 10,
        domain: "remote.example",
        state: "delivered",
        at,
      });
    });
    control.pinned.push(8301);
    control.deliver("channel:message:pinned", { messageId: 8301, channelId: 10, pinnedBy: 1, pinnedAt: at });
  });
  const pinned = page.locator('[data-message-id="8301"]');
  await expect(pinned).toHaveAttribute("data-pinned", "true");
  await expect(pinned.locator("[data-federation-delivery]")).toBeVisible();
  const placed = await page.evaluate(() => {
    const edges = (id: number) => {
      const row = document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
      const badge = row.querySelector<HTMLElement>("[data-federation-delivery]")!.getBoundingClientRect();
      const content = row.querySelector<HTMLElement>(".whitespace-pre-wrap")!;
      const pin = row.querySelector<HTMLElement>('[title="Pinned message"]')?.getBoundingClientRect();
      return { badge, text: content.getBoundingClientRect(), pin };
    };
    const plain = edges(8300);
    const kept = edges(8301);
    return {
      column: Math.abs(plain.badge.right - kept.badge.right),
      // the pin sits between the text and the mark, touching neither
      pinClearOfBadge: kept.badge.left - kept.pin!.right,
      pinClearOfText: kept.pin!.left - kept.text.right,
    };
  });
  expect(placed.column).toBeLessThanOrEqual(0.5);
  expect(placed.pinClearOfBadge).toBeGreaterThanOrEqual(2);
  expect(placed.pinClearOfText).toBeGreaterThanOrEqual(2);
});

test("a run's header says beside its time that a message under it couldn't be sent, and the message says nothing under itself", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer&failProfileSend");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  // the viewer's own, already sent: what they write next is grouped under it
  await page.evaluate(() => {
    (window as any).regression.emit(8600, 10, 1, undefined, { content: "this one went", createdAt: Date.now() });
  });
  const header = page.locator('[data-message-id="8600"]');
  await expect(header).toBeVisible();
  const input = page.locator('[contenteditable="true"]');
  await input.fill("this one will not go");
  await input.press("Enter");
  const failed = page.locator("[data-message-id]").filter({ hasText: "this one will not go" });
  await expect(failed).toHaveCount(1);
  await expect(header.getByText("Failed to send", { exact: true })).toHaveCount(1);
  await expect(failed.getByText("Failed to send", { exact: true })).toHaveCount(0);
  const shown = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('[data-message-id="8600"]')!;
    const label = [...row.querySelectorAll("span")].find((span) => span.textContent === "Failed to send")!;
    const colour = (text: string) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (walker.currentNode.textContent === text) return getComputedStyle(walker.currentNode.parentElement!).color;
      }
      return null;
    };
    return {
      // in the line that holds the time, not a header of the failed message's own
      besideTime: /\d/.test(label.parentElement!.firstChild!.textContent ?? ""),
      headers: document.querySelectorAll('[data-message-id="8600"] ~ [data-message-id] .font-semibold').length,
      sent: colour("this one went"),
      failed: colour("this one will not go"),
    };
  });
  expect(shown.besideTime).toBe(true);
  expect(shown.headers).toBe(0);
  // which one it was is told by its own text
  expect(shown.failed).not.toBeNull();
  expect(shown.failed).not.toBe(shown.sent);
});
