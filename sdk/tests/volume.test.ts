import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { masterVolumePercent, normalizeVolumePercent, soundVolumePercent } from "../src/volume";
import {
  DEFAULT_VOLUME_PERCENT,
  MAX_MASTER_VOLUME_PERCENT,
  MAX_VOLUME_PERCENT,
  VOLUME_STEP_PERCENT,
} from "../src/types/limits";

describe("shared volume limits", () => {
  it("keeps global levels at 0–100 while individual remote sources can reach 400", () => {
    assert.equal(DEFAULT_VOLUME_PERCENT, 100);
    assert.equal(MAX_MASTER_VOLUME_PERCENT, 100);
    assert.equal(MAX_VOLUME_PERCENT, 400);
    assert.equal(VOLUME_STEP_PERCENT, 5);
    for (const value of [150, 400, 999]) {
      assert.equal(masterVolumePercent(value), 100);
      assert.equal(soundVolumePercent(value), 100);
    }
    assert.equal(normalizeVolumePercent(400), 400);
    assert.equal(normalizeVolumePercent(999), 400);
  });

  it("normalizes saved, missing, malformed and fractional levels consistently", () => {
    for (const normalize of [masterVolumePercent, soundVolumePercent, normalizeVolumePercent]) {
      for (const value of [undefined, null, "40", Number.NaN, Infinity]) assert.equal(normalize(value), 100);
      assert.equal(normalize(-50), 0);
      assert.equal(normalize(0), 0);
      assert.equal(normalize(37.6), 38);
      assert.equal(normalize(75), 75);
    }
    assert.equal(normalizeVolumePercent(undefined, 100, 400), 100);
  });
});
