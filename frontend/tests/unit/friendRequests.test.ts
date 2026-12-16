import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeRequestAge, sortRequestsNewestFirst } from "../../src/lib/friendRequests.ts";

describe("friend requests", () => {
  const request = (id: number, createdAt?: string | null) => ({ id, createdAt });

  it("puts the newest first, undated ones last, and the later id first on a tie", () => {
    const requests = [
      request(1, "2026-10-13T10:00:00Z"),
      request(2, null),
      request(3, "2026-10-15T09:00:00Z"),
      request(4, "not a date"),
      request(5, "2026-10-13T10:00:00Z"),
    ];
    assert.deepEqual(
      sortRequestsNewestFirst(requests).map((item) => item.id),
      [3, 5, 1, 4, 2],
    );
    // the list it was given is left as it was
    assert.deepEqual(
      requests.map((item) => item.id),
      [1, 2, 3, 4, 5],
    );
  });

  it("says how long ago a request was sent, in the largest unit that fits", () => {
    const now = Date.parse("2026-10-15T12:00:00Z");
    const ago = (ms: number) => describeRequestAge(new Date(now - ms).toISOString(), now, "en");
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    assert.equal(ago(10_000), "just now");
    // a clock running ahead of this one is not a request from the future
    assert.equal(ago(-5 * minute), "just now");
    assert.equal(ago(50_000), "1 minute ago");
    assert.equal(ago(5 * minute), "5 minutes ago");
    assert.equal(ago(59.8 * minute), "59 minutes ago");
    assert.equal(ago(3 * hour), "3 hours ago");
    assert.equal(ago(day), "yesterday");
    assert.equal(ago(3 * day), "3 days ago");
    assert.equal(ago(10 * day), "Oct 5");
  });

  it("has nothing to say about a date it cannot read", () => {
    assert.equal(describeRequestAge(undefined), null);
    assert.equal(describeRequestAge(null), null);
    assert.equal(describeRequestAge("whenever"), null);
  });
});
