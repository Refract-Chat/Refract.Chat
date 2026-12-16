import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VOICE_FILTER_OPTIONS,
  normalizeVoiceFilter,
  normalizeVoiceFilterOptions,
} from "../../src/lib/voiceFilterSettings.ts";

test("untrusted filter preferences are bounded and invalid values fall back to neutral", () => {
  assert.deepEqual(
    normalizeVoiceFilterOptions({
      pitch: Infinity,
      resonance: "3",
      warmth: NaN,
      robot: -5,
      breathiness: 500,
      quaver: null,
    }),
    {
      ...DEFAULT_VOICE_FILTER_OPTIONS,
      breathiness: 100,
    },
  );
  assert.deepEqual(normalizeVoiceFilterOptions({ pitch: -80, resonance: 200, warmth: 500, quaver: -1 }), {
    ...DEFAULT_VOICE_FILTER_OPTIONS,
    pitch: -12,
    resonance: 4,
    warmth: 8,
  });
  for (const malformed of [null, undefined, "alien", [], 40])
    assert.deepEqual(normalizeVoiceFilterOptions(malformed), DEFAULT_VOICE_FILTER_OPTIONS);
  for (const unknown of [null, undefined, "unknown", "constructor", "toString", true])
    assert.equal(normalizeVoiceFilter(unknown), "off");
});

test("legacy characters migrate to adjustable settings even when defaults have been merged", () => {
  for (const legacy of ["granny", "oldMan", "alien", "kid", "robot"]) {
    assert.equal(normalizeVoiceFilter(legacy), "custom");
    const options = normalizeVoiceFilterOptions(DEFAULT_VOICE_FILTER_OPTIONS, legacy);
    assert.ok(Object.values(options).some((value) => value !== 0));
    assert.deepEqual(normalizeVoiceFilterOptions(JSON.parse(JSON.stringify(options)), "custom"), options);
  }
  const oldMan = normalizeVoiceFilterOptions(undefined, "oldMan");
  assert.equal(oldMan.pitch, 0);
  assert.equal(oldMan.resonance, 0);
  assert.ok(oldMan.breathiness > 0 && oldMan.quaver > 0 && oldMan.warmth < 0);
});

test("turning off retains custom values and normalization does not mutate shared defaults", () => {
  const stored = { pitch: 4, warmth: -3, robot: 20 };
  assert.equal(normalizeVoiceFilter("off"), "off");
  const options = normalizeVoiceFilterOptions(stored, "off");
  assert.equal(options.pitch, 4);
  options.pitch = 9;
  assert.equal(stored.pitch, 4);
  assert.equal(DEFAULT_VOICE_FILTER_OPTIONS.pitch, 0);
});
