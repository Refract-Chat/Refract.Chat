import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeMessages, messageTimestamp, orderMessages } from "../../src/lib/messageOrdering.ts";

describe("conversation message ordering", () => {
  it("orders numeric and ISO timestamps consistently, breaking ties by id", () => {
    const items = [
      { id: 3, createdAt: "2026-10-29T00:00:00.000Z" },
      { id: 1, createdAt: Date.parse("2026-10-28T23:59:00.000Z") },
      { id: 2, createdAt: Date.parse("2026-10-29T00:00:00.000Z") },
    ];
    assert.deepEqual(
      orderMessages(items).map((message) => message.id),
      [1, 2, 3],
    );
    assert.deepEqual(
      items.map((message) => message.id),
      [3, 1, 2],
    );
    assert.equal(messageTimestamp({ id: 4, createdAt: "invalid" }), 0);
  });

  it("merges overlapping history and live arrivals without losing existing fields or pending sends", () => {
    const items = [
      { id: 2, createdAt: 200, content: "original", reactions: ["wave"] },
      { id: -1, createdAt: 400, content: "pending" },
    ];
    const incoming = [
      { id: 2, createdAt: 200, content: "edited" },
      { id: 1, createdAt: 100, content: "older page" },
      { id: 3, createdAt: 300, content: "live arrival" },
    ];
    const merged = mergeMessages(items, incoming);
    assert.deepEqual(
      merged.map((message) => message.id),
      [1, 2, 3, -1],
    );
    assert.deepEqual(merged[1], { id: 2, createdAt: 200, content: "edited", reactions: ["wave"] });
    assert.equal(items[0].content, "original");
  });
});
