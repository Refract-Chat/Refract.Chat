import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { choosePhraseIndex } from "../../src/components/shell/pagePhrases.ts";

describe("page heading phrase rotation", () => {
  it("can choose any phrase on the first visit", () => {
    assert.deepEqual(
      [0, 0.25, 0.5, 0.75].map((sample) => choosePhraseIndex(4, undefined, () => sample)),
      [0, 1, 2, 3],
    );
  });

  it("gives each alternative a turn without immediately repeating the last phrase", () => {
    for (let previous = 0; previous < 5; previous += 1) {
      const choices = [0, 0.25, 0.5, 0.75].map((sample) => choosePhraseIndex(5, previous, () => sample));
      assert.deepEqual(
        choices,
        [0, 1, 2, 3, 4].filter((index) => index !== previous),
      );
      assert.ok(choosePhraseIndex(5, previous, () => 0.999999) < 5);
    }
  });

  it("works when a page has only one phrase", () => {
    assert.equal(choosePhraseIndex(1, undefined), 0);
    assert.equal(choosePhraseIndex(1, 0), 0);
  });

  it("ignores a last choice that no longer exists after catalogue changes", () => {
    for (const previous of [-1, 4, 8, 0.5, NaN]) {
      assert.equal(
        choosePhraseIndex(4, previous, () => 0),
        0,
      );
      assert.equal(
        choosePhraseIndex(4, previous, () => 0.999999),
        3,
      );
    }
  });

  it("rejects an empty catalogue", () => {
    assert.throws(() => choosePhraseIndex(0, undefined), RangeError);
  });
});
