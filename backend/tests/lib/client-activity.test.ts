import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { clientActivityTimestamp } from "../../src/lib/clientActivity";

describe("client activity timestamps", () => {
  it("preserves real idle time after a reconnect and supports legacy clients", () => {
    assert.equal(clientActivityTimestamp({ idleMs: 300_000 }, 1_000_000), 700_000);
    assert.equal(clientActivityTimestamp(undefined, 1_000_000), 1_000_000);
    assert.equal(clientActivityTimestamp({ idleMs: 0 }, 1_000_000), 1_000_000);
  });

  it("rejects malformed reports and bounds long idle durations", () => {
    for (const invalid of [null, {}, 5, { idleMs: -1 }, { idleMs: NaN }, { idleMs: Infinity }, { idleMs: "0" }]) {
      assert.equal(clientActivityTimestamp(invalid), null);
    }
    assert.equal(clientActivityTimestamp({ idleMs: Number.MAX_VALUE }, 100_000_000), 13_600_000);
  });
});
