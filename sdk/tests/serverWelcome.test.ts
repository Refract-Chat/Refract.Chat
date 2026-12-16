import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { getServerWelcomeChannelId } from "../src/serverWelcome";

describe("welcome channel configuration", () => {
  it("reads one positive channel id and preserves unrelated configuration", () => {
    assert.equal(getServerWelcomeChannelId(JSON.stringify({ welcomeChannelId: 42, afkTimeoutSeconds: 300 })), 42);
  });

  it("treats missing, disabled and malformed values as disabled", () => {
    for (const config of [undefined, null, "", "invalid", "null", "[]", "{}"])
      assert.equal(getServerWelcomeChannelId(config), null);
    for (const value of [null, 0, -1, 1.5, "42", true, [], {}, Number.MAX_SAFE_INTEGER + 1])
      assert.equal(getServerWelcomeChannelId(JSON.stringify({ welcomeChannelId: value })), null);
  });
});
