import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { ACTIVITY_PROTOCOL, activityPageUrl, isActivityFrameMessage } from "../src/activity";

const message = (fields: object) => ({ protocol: ACTIVITY_PROTOCOL, ...fields });

describe("activity frame messages", () => {
  it("accepts a page's well-formed messages", () => {
    for (const fields of [
      { type: "ready" },
      { type: "close" },
      { type: "broadcast", data: { move: "e4" } },
      { type: "broadcast", data: null, to: [2, 3], id: 7 },
      { type: "fullscreen", on: true },
      { type: "fullscreen", on: false },
      { type: "pushToTalk", pressed: true },
      { type: "pushToTalk", pressed: false },
    ]) {
      assert.equal(isActivityFrameMessage(message(fields)), true, JSON.stringify(fields));
    }
  });

  it("ignores anything else", () => {
    for (const value of [
      null,
      "ready",
      { type: "ready" },
      { protocol: "refract-activity/2", type: "ready" },
      message({ type: "init" }),
      message({ type: "broadcast" }),
      message({ type: "broadcast", data: 1, to: [0] }),
      message({ type: "broadcast", data: 1, id: 1.5 }),
      message({ type: "fullscreen" }),
      message({ type: "fullscreen", on: "yes" }),
      message({ type: "pushToTalk" }),
      message({ type: "pushToTalk", pressed: 1 }),
    ]) {
      assert.equal(isActivityFrameMessage(value), false, JSON.stringify(value));
    }
  });
});

describe("an activity's page address", () => {
  it("is its own until it is refreshed, then one of its own for each refresh", () => {
    const url = "https://me.github.io/chess/";
    assert.equal(activityPageUrl({ url }), url);
    assert.equal(activityPageUrl({ url, revision: 0 }), url);
    assert.equal(activityPageUrl({ url, revision: 3 }), "https://me.github.io/chess/?refract-refresh=3");
    // its own query and fragment are kept
    assert.equal(
      activityPageUrl({ url: "https://me.github.io/chess/?level=2#board", revision: 1 }),
      "https://me.github.io/chess/?level=2&refract-refresh=1#board",
    );
    assert.equal(activityPageUrl({ url: "not a url", revision: 1 }), "not a url");
  });
});
