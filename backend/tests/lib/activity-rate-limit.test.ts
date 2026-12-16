import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { ACTIVITY_MESSAGES_PER_SECOND } from "@refract-chat/sdk";
import { forgetActivityTokens, takeActivityToken } from "../../src/lib/activityRateLimit";

const burst = ACTIVITY_MESSAGES_PER_SECOND * 2;

describe("activity rate limit", () => {
  it("is one allowance per person, however many connections they have", () => {
    const now = 1_000_000;
    // every tab of theirs draws from it, so a second tab gets nothing more
    for (let sent = 0; sent < burst; sent++) assert.equal(takeActivityToken(91, now), true);
    assert.equal(takeActivityToken(91, now), false);
    // someone else is unaffected
    assert.equal(takeActivityToken(92, now), true);
    // it refills at the steady rate
    assert.equal(takeActivityToken(91, now + 1000 / ACTIVITY_MESSAGES_PER_SECOND), true);
    assert.equal(takeActivityToken(91, now + 1000 / ACTIVITY_MESSAGES_PER_SECOND), false);
    forgetActivityTokens(91);
    forgetActivityTokens(92);
  });

  it("starts full again once their last connection has closed", () => {
    for (let sent = 0; sent < burst; sent++) takeActivityToken(93, 5_000);
    assert.equal(takeActivityToken(93, 5_000), false);
    forgetActivityTokens(93);
    assert.equal(takeActivityToken(93, 5_000), true);
    forgetActivityTokens(93);
  });
});
