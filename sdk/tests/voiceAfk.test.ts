import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { getServerAfkTimeout, isServerAfkTimeout } from "../src/voiceAfk.js";
import { LiveEndpoint } from "../src/endpoints/live.js";

describe("voice AFK", () => {
  it("uses five minutes for existing or malformed server settings and preserves Off", () => {
    for (const config of [
      null,
      undefined,
      "",
      "invalid",
      "null",
      "[]",
      "{}",
      '{"afkTimeoutSeconds":"60"}',
      '{"afkTimeoutSeconds":-1}',
    ]) {
      assert.equal(getServerAfkTimeout(config), 300);
    }
    assert.equal(getServerAfkTimeout('{"afkTimeoutSeconds":0,"other":true}'), 0);
    assert.equal(getServerAfkTimeout('{"afkTimeoutSeconds":60}'), 60);
    assert.equal(isServerAfkTimeout(null), false);
    assert.equal(isServerAfkTimeout(Infinity), false);
    assert.equal(isServerAfkTimeout(60.5), false);
  });

  it("publishes only the caller's AFK status to the selected voice channel", async () => {
    const calls: unknown[][] = [];
    const endpoint = new LiveEndpoint({
      patch: async (...args: unknown[]) => {
        calls.push(args);
        return { success: true };
      },
    } as any);
    await endpoint.setAfk(12, true);
    await endpoint.setAfk(12, false);
    assert.deepEqual(calls, [
      ["/livekit/afk/12", { isAfk: true }, { timeout: 10_000 }],
      ["/livekit/afk/12", { isAfk: false }, { timeout: 10_000 }],
    ]);
  });
});
