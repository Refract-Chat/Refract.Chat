import { expect, test } from "./test";
import { rmsDecibels } from "./audio-measurement";

test("the audio oracle distinguishes a known signal from rendered silence", () => {
  expect(rmsDecibels(128 * 0.01 ** 2, 128)).toBeCloseTo(-40, 8);
  expect(rmsDecibels(0, 128)).toBe(-200);
});

for (const [name, energy, samples] of [
  ["NaN samples", NaN, 128],
  ["infinite samples", Infinity, 128],
  ["negative energy", -1, 128],
  ["no rendered samples", 0, 0],
  ["invalid sample count", 0, NaN],
] as const) {
  test(`the audio oracle rejects ${name} instead of passing a silence assertion`, () => {
    expect(() => rmsDecibels(energy, samples)).toThrow("Invalid audio measurement");
  });
}
