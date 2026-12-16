import assert from "node:assert/strict";
import { mock } from "node:test";
import { afterEach, beforeEach, describe, it } from "mocha";
import { createTypingTracker, sortTypingNames, TYPING_TIMEOUT_MS } from "../src/typing.js";
import type { IChannelTypingUser } from "../src/types/socket.js";

describe("typing name order", () => {
  it("sorts alphabetically without case or accent priority and with natural numbers", () => {
    const names = ["Zoe", "user10", "Élodie", "Bob", "user2", "alice"];
    assert.deepEqual(sortTypingNames(names), ["alice", "Bob", "Élodie", "user2", "user10", "Zoe"]);
    assert.deepEqual(names, ["Zoe", "user10", "Élodie", "Bob", "user2", "alice"]);
  });

  it("preserves emoji names and settles collation ties independently of arrival order", () => {
    const names = ["😀 Zoe", "ALICE", "👩🏽‍💻 dev", "😀 amy", "alice", "Élodie", "elodie", "😀"];
    const ordered = sortTypingNames(names);
    assert.deepEqual(sortTypingNames([...names].reverse()), ordered);
    assert.deepEqual(sortTypingNames([...names.slice(3), ...names.slice(0, 3)]), ordered);
    assert.ok(ordered.indexOf("😀 amy") < ordered.indexOf("😀 Zoe"));
    assert.ok(ordered.indexOf("ALICE") < ordered.indexOf("alice"));
    assert.ok(ordered.indexOf("elodie") < ordered.indexOf("Élodie"));
    assert.equal(ordered.length, names.length);
    assert.ok(ordered.includes("👩🏽‍💻 dev"));
    assert.ok(ordered.includes("😀"));
  });
});

describe("typing expiry", () => {
  beforeEach(() => mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 }));
  afterEach(() => mock.timers.reset());
  const person = (userId: number, expiresAt?: number) => ({
    userId,
    username: `user${userId}`,
    userGuid: `${userId}`,
    expiresAt,
  });

  it("expires without a stop event, and refreshes only the typist who sent a heartbeat", () => {
    let visible: IChannelTypingUser[] = [];
    const tracker = createTypingTracker((users) => {
      visible = users;
    });
    const firstExpiry = Date.now() + TYPING_TIMEOUT_MS;
    tracker.replace([person(1, firstExpiry)]);
    mock.timers.tick(3_000);
    tracker.replace([person(1, firstExpiry), person(2, Date.now() + TYPING_TIMEOUT_MS)]);
    mock.timers.tick(2_999);
    assert.deepEqual(
      visible.map((user) => user.userId),
      [1, 2],
    );
    mock.timers.tick(1);
    assert.deepEqual(
      visible.map((user) => user.userId),
      [2],
    );
    mock.timers.tick(3_000);
    assert.deepEqual(visible, []);
    tracker.dispose();
  });

  it("bounds legacy snapshots, removes stopped typists, and clears timers on disposal", () => {
    let visible: IChannelTypingUser[] = [];
    let updates = 0;
    const tracker = createTypingTracker((users) => {
      visible = users;
      updates++;
    });
    tracker.replace([person(1)]);
    mock.timers.tick(TYPING_TIMEOUT_MS - 1);
    assert.equal(visible.length, 1);
    mock.timers.tick(1);
    assert.deepEqual(visible, []);
    tracker.replace([person(2)]);
    tracker.replace([]);
    assert.deepEqual(visible, []);
    tracker.replace([person(3)]);
    tracker.dispose();
    const count = updates;
    mock.timers.tick(TYPING_TIMEOUT_MS);
    assert.equal(updates, count);
  });

  it("uses the server timestamp when the client's clock differs and does not resurrect a message sender", () => {
    let visible: IChannelTypingUser[] = [];
    const tracker = createTypingTracker((users) => {
      visible = users;
    });
    tracker.replace([person(1, 65_000), person(2, 66_000)], 60_000);
    tracker.remove(2);
    mock.timers.tick(4_999);
    assert.deepEqual(
      visible.map((user) => user.userId),
      [1],
    );
    mock.timers.tick(1);
    assert.deepEqual(visible, []);
    tracker.dispose();
  });
});
