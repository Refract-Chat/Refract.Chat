import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BACK_VELOCITY,
  REPLY_MAX_OFFSET,
  REPLY_THRESHOLD,
  reachedReplyThreshold,
  replyOffset,
  replyProgress,
  shouldGoBack,
} from "../src/lib/swipe.ts";

test("a swipe to the right goes back past a share of the width, or when flicked", () => {
  assert.equal(shouldGoBack(150, 0, 400), true);
  assert.equal(shouldGoBack(100, 0, 400), false);
  // a short swipe, flicked
  assert.equal(shouldGoBack(40, BACK_VELOCITY + 100, 400), true);
  assert.equal(shouldGoBack(40, BACK_VELOCITY - 100, 400), false);
});

test("a swipe to the left never goes back, however hard it is flicked", () => {
  assert.equal(shouldGoBack(-200, 900, 400), false);
  assert.equal(shouldGoBack(-200, -900, 400), false);
  assert.equal(shouldGoBack(0, 900, 400), false);
});

test("left and either-direction navigation honor distance, flick direction and zero-size screens", () => {
  assert.equal(shouldGoBack(-150, 0, 400, "left"), true);
  assert.equal(shouldGoBack(-40, -BACK_VELOCITY - 1, 400, "left"), true);
  assert.equal(shouldGoBack(-40, BACK_VELOCITY + 1, 400, "left"), false);
  assert.equal(shouldGoBack(150, 900, 400, "left"), false);
  assert.equal(shouldGoBack(-150, 0, 400, "either"), true);
  assert.equal(shouldGoBack(150, 0, 400, "either"), true);
  assert.equal(shouldGoBack(0, -900, 400, "either"), false);
  assert.equal(shouldGoBack(150, 900, 0, "either"), false);
});

test("a message follows the finger to the reply distance, then pulls against it short of the limit", () => {
  assert.equal(replyOffset(0), 0);
  assert.equal(replyOffset(-30), -30);
  assert.equal(replyOffset(-REPLY_THRESHOLD), -REPLY_THRESHOLD);

  const past = replyOffset(-REPLY_THRESHOLD - 44);
  assert.ok(past < -REPLY_THRESHOLD && past > -REPLY_MAX_OFFSET);
  assert.ok(replyOffset(-1000) >= -REPLY_MAX_OFFSET);

  // always further out for a longer swipe
  let last = 0;
  for (let dx = -5; dx >= -300; dx -= 5) {
    const offset = replyOffset(dx);
    assert.ok(offset < last, `${dx} should move the message further than the swipe before it`);
    last = offset;
  }
});

test("a swipe to the right moves a message nowhere", () => {
  assert.equal(replyOffset(40), 0);
  assert.equal(replyProgress(40), 0);
  assert.equal(reachedReplyThreshold(40), false);
});

test("the reply icon comes in with the swipe and letting go replies once it is fully in", () => {
  assert.equal(replyProgress(0), 0);
  assert.equal(replyProgress(-REPLY_THRESHOLD / 2), 0.5);
  assert.equal(replyProgress(-REPLY_THRESHOLD), 1);
  assert.equal(replyProgress(-500), 1);

  assert.equal(reachedReplyThreshold(-REPLY_THRESHOLD + 0.1), false);
  assert.equal(reachedReplyThreshold(-REPLY_THRESHOLD), true);
  assert.equal(reachedReplyThreshold(-REPLY_THRESHOLD - 20), true);
});
