import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { callContentFocus } from "../../src/lib/callContentFocus.ts";

describe("explicit call content selection", () => {
  beforeEach(() => callContentFocus.reset());
  afterEach(() => callContentFocus.reset());

  it("keeps a camera request until its channel and track are ready", (t) => {
    let changes = 0;
    t.after(callContentFocus.subscribe(() => changes++));
    callContentFocus.request(11, { kind: "camera", identity: "my-camera" });
    const request = callContentFocus.get()!;
    assert.equal(request.channelId, 11);
    assert.equal(request.kind, "camera");
    assert.equal(callContentFocus.get(), request);
    assert.equal(changes, 1);
    callContentFocus.clear(request.requestId);
    assert.equal(callContentFocus.get(), null);
    assert.equal(changes, 2);
  });

  it("does not let a delayed consumer clear a newer activity selection", () => {
    callContentFocus.request(11, { kind: "camera", identity: "my-camera" });
    const old = callContentFocus.get()!;
    callContentFocus.request(30, { kind: "activity", sessionId: "new-session" });
    const next = callContentFocus.get()!;
    callContentFocus.clear(old.requestId);
    assert.equal(callContentFocus.get(), next);
    assert.equal(next.channelId, 30);
    assert.equal(next.kind, "activity");
    callContentFocus.clear(next.requestId);
    assert.equal(callContentFocus.get(), null);
  });

  it("forgets pending content when the call ends and releases listeners", () => {
    let changes = 0;
    const off = callContentFocus.subscribe(() => changes++);
    callContentFocus.request(11, { kind: "activity", sessionId: "ended-call" });
    callContentFocus.reset();
    assert.equal(callContentFocus.get(), null);
    assert.equal(changes, 2);
    off();
    callContentFocus.request(12, { kind: "camera", identity: "new-call" });
    assert.equal(changes, 2);
  });
});
