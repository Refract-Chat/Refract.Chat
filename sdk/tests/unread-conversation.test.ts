import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { mostRecentUnreadConversation } from "../src/notifications.js";
import type { IChannel } from "../src/types/api.base.js";

describe("opening unread conversations", () => {
  const channel = (id: number, at: number, hidden = false) =>
    ({
      id,
      lastMessageAt: new Date(at).toISOString(),
      hiddenAt: hidden ? new Date().toISOString() : null,
    }) as IChannel;
  it("selects the newest unread chat regardless of list order or unread total", () => {
    const channels = [channel(1, 100), channel(3, 300), channel(2, 200)];
    assert.equal(mostRecentUnreadConversation(channels, { 1: 20, 2: 1 })?.id, 2);
    assert.equal(mostRecentUnreadConversation(channels, { 1: 20, 2: 1, 3: 1 })?.id, 3);
    assert.deepEqual(
      channels.map((entry) => entry.id),
      [1, 3, 2],
    );
  });
  it("ignores hidden and read chats, accepts mention badges, and returns nothing without a badge", () => {
    const channels = [channel(1, 100), channel(2, 200, true), channel(3, 300)];
    assert.equal(mostRecentUnreadConversation(channels, { 2: 5 }, { 1: 1 })?.id, 1);
    assert.equal(mostRecentUnreadConversation(channels, {}), undefined);
  });
});
