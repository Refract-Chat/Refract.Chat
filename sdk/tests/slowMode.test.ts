import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { describeSlowMode, formatCountdown } from "../src/slowMode";

describe("slow-mode feedback", () => {
  it("does not show an expired cooldown or allow sending before the final fraction elapses", () => {
    assert.equal(formatCountdown(-1), "0s");
    assert.equal(formatCountdown(0), "0s");
    assert.equal(formatCountdown(0.01), "1s");
    assert.equal(formatCountdown(59.1), "1:00");
    assert.equal(formatCountdown(3725), "1:02:05");
  });

  it("explains the off, minute and hour settings", () => {
    assert.equal(describeSlowMode(0), "Off");
    assert.equal(describeSlowMode(30), "30 seconds");
    assert.equal(describeSlowMode(60), "1 minute");
    assert.equal(describeSlowMode(3600), "1 hour");
  });
});
