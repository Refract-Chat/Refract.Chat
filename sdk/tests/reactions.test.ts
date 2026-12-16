import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { buildCustomEmojiKey, parseCustomEmojiKey, reactionFromKey, reactionKey } from "../src/reactions";
import {
  CUSTOM_EMOJI_NAME_PATTERN,
  CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE,
  MAX_CUSTOM_EMOJI_NAME_LENGTH,
} from "../src/types/index";

describe("shared reaction keys", () => {
  it("uses the same name boundary for API validation and message tokens", () => {
    const validName = "a".repeat(MAX_CUSTOM_EMOJI_NAME_LENGTH);
    const tokenPattern = new RegExp(CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE, "g");
    assert.ok(CUSTOM_EMOJI_NAME_PATTERN.test(validName));
    assert.equal([...`:${validName}:`.matchAll(tokenPattern)][0]?.[1], validName);
    assert.equal(CUSTOM_EMOJI_NAME_PATTERN.test(`${validName}a`), false);
    assert.deepEqual([...`:${validName}a:`.matchAll(tokenPattern)], []);
  });
  it("round-trips Unicode and custom reactions without changing persisted keys", () => {
    for (const reaction of [{ emoji: "👍" }, { emoji: "👨‍👩‍👧‍👦" }, { customEmojiId: 42 }]) {
      assert.deepEqual(reactionFromKey(reactionKey(reaction)), reaction);
    }
    assert.equal(buildCustomEmojiKey(42), "custom:42");
    assert.equal(parseCustomEmojiKey("custom:9007199254740991"), Number.MAX_SAFE_INTEGER);
  });

  it("rejects partial, noncanonical, nonpositive and unsafe custom ids", () => {
    for (const key of [
      "custom:",
      "custom:0",
      "custom:-1",
      "custom:1junk",
      "custom:1.5",
      "custom:1e2",
      "custom: 1",
      "custom:+1",
      "custom:01",
      "custom:9007199254740992",
    ]) {
      assert.equal(parseCustomEmojiKey(key), null, key);
      assert.equal(reactionFromKey(key), null, key);
    }
    assert.equal(reactionFromKey(""), null);
  });
});
