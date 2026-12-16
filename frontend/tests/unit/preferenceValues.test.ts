import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { samePreferenceValue } from "../../src/lib/preferenceValues.ts";

describe("preference value equality", () => {
  it("recognizes a server echo despite new objects and different key order", () => {
    assert.equal(
      samePreferenceValue(
        { audio: { bitrate: 64000, stereo: true }, favorites: [2, 1], colorTheme: "pure-gold" },
        { colorTheme: "pure-gold", favorites: [2, 1], audio: { stereo: true, bitrate: 64000 } },
      ),
      true,
    );
  });
  it("treats a removed optional preference like its serialized server value", () => {
    assert.equal(samePreferenceValue({ colorTheme: undefined, audio: {} }, { audio: {} }), true);
    assert.equal(samePreferenceValue({ colorTheme: null }, {}), false);
  });
  it("detects real nested changes, ordering changes, and account defaults", () => {
    assert.equal(samePreferenceValue({ audio: { bitrate: 32000 } }, { audio: { bitrate: 64000 } }), false);
    assert.equal(samePreferenceValue({ favorites: [1, 2] }, { favorites: [2, 1] }), false);
    assert.equal(samePreferenceValue({ animations: true }, { animations: false }), false);
    assert.equal(samePreferenceValue({}, { newSetting: true }), false);
  });
});
