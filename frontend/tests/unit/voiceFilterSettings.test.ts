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

test("turning off retains custom values and normalization does not mutate shared defaults", () => {
  const stored = { pitch: 4, warmth: -3, robot: 20 };
  assert.equal(normalizeVoiceFilter("off"), "off");
  const options = normalizeVoiceFilterOptions(stored);
  assert.equal(options.pitch, 4);
  options.pitch = 9;
  assert.equal(stored.pitch, 4);
  assert.equal(DEFAULT_VOICE_FILTER_OPTIONS.pitch, 0);
});
