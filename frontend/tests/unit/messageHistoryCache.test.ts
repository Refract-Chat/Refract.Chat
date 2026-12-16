import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MessageHistoryCache } from "../../src/lib/messageHistoryCache.ts";

type Entry = { items: { id: number; content: string }[]; hasLoadedHistory: boolean };
const entry = (count = 1): Entry => ({
  items: Array.from({ length: count }, (_, id) => ({ id, content: `Message ${id}` })),
  hasLoadedHistory: true,
});

describe("message history retention", () => {
  it("retains no message payloads from ten thousand unopened background channels", () => {
    const cache = new MessageHistoryCache<Entry>();
    for (let channelId = 2; channelId <= 10_001; channelId++) {
      if (cache.acceptsLiveMessage(channelId, 1)) cache.set(channelId, entry(), 1);
    }
    assert.equal(cache.size, 0);
  });

  it("invalidates an inactive snapshot so reopening fetches continuous fresh history", () => {
    const cache = new MessageHistoryCache<Entry>();
    cache.set(2, entry(), 1);
    assert.equal(cache.acceptsLiveMessage(2, 1), false);
    assert.equal(cache.get(2), undefined);
    for (let id = 0; id < 10_000; id++) assert.equal(cache.acceptsLiveMessage(2, 1), false);
    assert.equal(cache.size, 0);
  });

  it("keeps the active history intact while bounding recently opened channel snapshots", () => {
    const cache = new MessageHistoryCache<Entry>(3);
    const active = entry(1_000);
    cache.set(1, active, 1);
    cache.set(2, entry(), 1);
    cache.set(3, entry(), 1);
    cache.get(2);
    cache.set(4, entry(), 1);
    assert.equal(cache.size, 3);
    assert.equal(cache.get(3), undefined);
    assert.equal(cache.get(1), active);
    assert.equal(cache.acceptsLiveMessage(1, 1), true);
    assert.equal(cache.get(1)?.items.length, 1_000);
  });

  it("releases an oversized snapshot only after its channel is no longer selected", () => {
    const cache = new MessageHistoryCache<Entry>();
    const active = entry(1_000);
    cache.set(1, active, 1);
    cache.set(2, entry(200), 1);
    cache.releaseInactive(1);
    assert.equal(cache.get(1), active);
    cache.releaseInactive(2);
    assert.equal(cache.get(1), undefined);
    assert.equal(cache.get(2)?.items.length, 200);
  });
});
