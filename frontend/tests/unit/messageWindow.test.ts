import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  boundMessageWindow,
  isFollowingMessageWindow,
  MAX_VISIBLE_MESSAGES,
  registerMessageViewport,
} from "../../src/lib/messageWindow.ts";

type Message = { id: number; isPending?: boolean; isFailed?: boolean };
const rows = (start: number, count: number): Message[] =>
  Array.from({ length: count }, (_, index) => ({ id: start + index }));

describe("bounded message windows", () => {
  it("keeps ten thousand live arrivals within the latest 300 rows", () => {
    let window: Message[] = [];
    for (let id = 1; id <= 10_000; id++) {
      const next = boundMessageWindow([...window, { id }]);
      window = next.items;
      assert.ok(window.length <= MAX_VISIBLE_MESSAGES);
    }
    assert.equal(window.length, MAX_VISIBLE_MESSAGES);
    assert.equal(window[0].id, 9_701);
    assert.equal(window.at(-1)?.id, 10_000);
  });

  it("older paging retains its anchor-side rows and exposes the discarded newer end", () => {
    const next = boundMessageWindow(rows(1, 8), "oldest", 5);
    assert.deepEqual(
      next.items.map((item) => item.id),
      [1, 2, 3, 4, 5],
    );
    assert.equal(next.droppedOlder, false);
    assert.equal(next.droppedNewer, true);
  });

  it("newer paging exposes the discarded older end", () => {
    const next = boundMessageWindow(rows(1, 8), "latest", 5);
    assert.deepEqual(
      next.items.map((item) => item.id),
      [4, 5, 6, 7, 8],
    );
    assert.equal(next.droppedOlder, true);
    assert.equal(next.droppedNewer, false);
  });

  it("selects chronological bounds when REST pages arrive newest-first", () => {
    const items = rows(1, 8).reverse();
    const oldest = boundMessageWindow(items, "oldest", 3);
    const latest = boundMessageWindow(items, "latest", 3);
    assert.deepEqual(oldest.items.map((item) => item.id).sort(), [1, 2, 3]);
    assert.deepEqual(latest.items.map((item) => item.id).sort(), [6, 7, 8]);
  });

  it("never silently discards pending or failed sends from either end", () => {
    const pending = { id: -1, isPending: true };
    const failed = { id: -2, isFailed: true };
    const items = [pending, ...rows(1, 6), failed];
    const latest = boundMessageWindow(items, "latest", 4);
    const oldest = boundMessageWindow(items, "oldest", 4);
    assert.deepEqual(latest.items, [pending, { id: 5 }, { id: 6 }, failed]);
    assert.deepEqual(oldest.items, [pending, { id: 1 }, { id: 2 }, failed]);
  });

  it("returns the original array when no trimming is needed", () => {
    const items = rows(1, 10);
    assert.equal(boundMessageWindow(items).items, items);
  });
});

describe("message reader follow state", () => {
  it("isolates primary and secondary readers and removes their records on disposal", () => {
    assert.equal(isFollowingMessageWindow(42, "primary"), true);
    const primary = registerMessageViewport(42, "primary");
    const secondary = registerMessageViewport(42, "secondary");
    try {
      primary.setFollowing(false);
      assert.equal(isFollowingMessageWindow(42, "primary"), false);
      assert.equal(isFollowingMessageWindow(42, "secondary"), true);
      secondary.setFollowing(false);
      primary.dispose();
      primary.setFollowing(false);
      assert.equal(isFollowingMessageWindow(42, "primary"), true);
      assert.equal(isFollowingMessageWindow(42, "secondary"), false);
    } finally {
      primary.dispose();
      secondary.dispose();
    }
    assert.equal(isFollowingMessageWindow(42, "secondary"), true);
  });

  it("protects a detached reader when multiple mounted views share a pane", () => {
    const first = registerMessageViewport(44, "primary");
    const second = registerMessageViewport(44, "primary");
    try {
      first.setFollowing(false);
      assert.equal(isFollowingMessageWindow(44, "primary"), false);
      first.dispose();
      assert.equal(isFollowingMessageWindow(44, "primary"), true);
      first.setFollowing(false);
      assert.equal(isFollowingMessageWindow(44, "primary"), true);
    } finally {
      first.dispose();
      second.dispose();
    }
  });
});
