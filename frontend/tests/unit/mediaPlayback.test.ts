import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { animationTiming, frameAt } from "../../src/lib/animatedImage.ts";
import { formatMediaTime, parseMediaVolume } from "../../src/lib/mediaPlayback.ts";

describe("formatMediaTime", () => {
  it("reads minutes and seconds under an hour", () => {
    assert.equal(formatMediaTime(0), "0:00");
    assert.equal(formatMediaTime(9.9), "0:09");
    assert.equal(formatMediaTime(59), "0:59");
    assert.equal(formatMediaTime(61), "1:01");
    assert.equal(formatMediaTime(3599), "59:59");
  });

  it("adds hours from an hour", () => {
    assert.equal(formatMediaTime(3600), "1:00:00");
    assert.equal(formatMediaTime(3661), "1:01:01");
    assert.equal(formatMediaTime(36000), "10:00:00");
  });

  it("shows a length not known yet as --:--", () => {
    assert.equal(formatMediaTime(Number.NaN), "--:--");
    assert.equal(formatMediaTime(Number.POSITIVE_INFINITY), "--:--");
    assert.equal(formatMediaTime(-1), "--:--");
  });
});

describe("parseMediaVolume", () => {
  it("reads a stored level", () => {
    assert.equal(parseMediaVolume("0.35"), 0.35);
    assert.equal(parseMediaVolume("1"), 1);
  });

  it("caps a level above full", () => {
    assert.equal(parseMediaVolume("4"), 1);
  });

  it("ignores nothing, junk and silence", () => {
    assert.equal(parseMediaVolume(null), null);
    assert.equal(parseMediaVolume(""), null);
    assert.equal(parseMediaVolume("loud"), null);
    assert.equal(parseMediaVolume("NaN"), null);
    assert.equal(parseMediaVolume("0"), null);
    assert.equal(parseMediaVolume("-0.5"), null);
  });
});

const bytesOf = (text: string) => [...Buffer.from(text)];

/** a one-pixel animated GIF with a frame for each delay, in hundredths of a second */
function gif(delays: number[]): Uint8Array {
  const bytes = [...bytesOf("GIF89a"), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
  // loop forever, which is an extension without a delay of its own
  bytes.push(0x21, 0xff, 11, ...bytesOf("NETSCAPE2.0"), 3, 1, 0, 0, 0);
  for (const delay of delays) {
    bytes.push(0x21, 0xf9, 4, 0, delay & 0xff, delay >> 8, 0, 0);
    bytes.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x80, 0, 0, 0, 255, 255, 255, 2, 1, 0x4c, 0);
  }
  return Uint8Array.from([...bytes, 0x3b]);
}

const le = (value: number, length: number) => Array.from({ length }, (_, index) => (value >> (8 * index)) & 0xff);
const chunk = (type: string, payload: number[]) => [
  ...bytesOf(type),
  ...le(payload.length, 4),
  ...payload,
  ...(payload.length & 1 ? [0] : []),
];

/** an animated WebP with a frame lasting each of `durations`, in milliseconds */
function webp(durations: number[]): Uint8Array {
  const frames = durations.flatMap((ms) =>
    chunk("ANMF", [...le(0, 12), ...le(ms, 3), 0, ...chunk("VP8L", [0x2f, 0, 0, 0, 0])]),
  );
  const body = [...bytesOf("WEBP"), ...chunk("VP8X", [2, ...le(0, 9)]), ...chunk("ANIM", le(0, 6)), ...frames];
  return Uint8Array.from([...bytesOf("RIFF"), ...le(body.length, 4), ...body]);
}

describe("animationTiming", () => {
  it("reads a GIF's frame delays, playing the shortest as browsers do", () => {
    // 0 and 1 hundredths play for a tenth of a second
    assert.deepEqual(animationTiming(gif([0, 1, 5, 20])), { frames: [100, 100, 50, 200], total: 450 });
    // a frame with no graphic control extension of its own takes no delay from the one before:
    // the header is 38 bytes with its loop extension, and each frame 28, its extension first
    const second = gif([7, 7]);
    const withoutSecondDelay = Uint8Array.from([...second.slice(0, 66), ...second.slice(74)]);
    assert.deepEqual(animationTiming(withoutSecondDelay), { frames: [70, 100], total: 170 });
  });

  it("reads an animated WebP's frame durations, past chunks padded to an even length", () => {
    assert.deepEqual(animationTiming(webp([0, 40, 11])), { frames: [100, 40, 11], total: 151 });
  });

  it("takes a still picture as one frame, and anything else as unknown", () => {
    const still = [...bytesOf("WEBP"), ...chunk("VP8L", [0x2f, 0, 0, 0, 0])];
    assert.equal(
      animationTiming(Uint8Array.from([...bytesOf("RIFF"), ...le(still.length, 4), ...still]))?.frames.length,
      1,
    );
    assert.equal(animationTiming(gif([4]))?.frames.length, 1);
    assert.equal(animationTiming(gif([]).slice(0, 13)), null);
    assert.equal(animationTiming(Uint8Array.from(bytesOf("<html>not a picture</html>"))), null);
    assert.equal(animationTiming(new Uint8Array()), null);
    // cut off part way through the third frame: the two before it still count
    assert.deepEqual(animationTiming(gif([3, 3, 3]).slice(0, 100))?.frames, [30, 30]);
  });
});

describe("frameAt", () => {
  const timing = { frames: [100, 50, 200], total: 350 };
  it("finds the frame showing that far in, time after time through", () => {
    assert.deepEqual(
      [0, 99, 100, 149, 150, 349, 350, 450].map((elapsed) => frameAt(timing, elapsed)),
      [0, 0, 1, 1, 2, 2, 0, 1],
    );
    assert.equal(frameAt(timing, -1), 2);
  });
});
