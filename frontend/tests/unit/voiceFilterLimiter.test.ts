import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

function limiter(sampleRate: number) {
  let Limiter: any;
  runInNewContext(readFileSync(new URL("../../src/lib/voiceFilterLimiter.worklet.js", import.meta.url), "utf8"), {
    sampleRate,
    AudioWorkletProcessor: class {
      port = { onmessage: null };
    },
    registerProcessor: (_name: string, processor: unknown) => {
      Limiter = processor;
    },
  });
  const processor = new Limiter();
  const render = (left: Float32Array, right = left) => {
    const output = [new Float32Array(left.length), new Float32Array(left.length)];
    processor.process([[left, right]], [output]);
    return output;
  };
  return { processor, render };
}

for (const rate of [44100, 48000]) {
  test(`limiter preserves ordinary dynamics with exactly 2 ms buffering at ${rate} Hz`, () => {
    const { processor, render } = limiter(rate);
    const signal = Float32Array.from({ length: 1024 }, (_, i) => 0.3 * Math.sin(i * 0.09));
    const [output] = render(signal);
    const delay = Math.ceil(rate * 0.002);
    assert.equal(processor.delay, delay);
    for (let i = 0; i < output.length; i++) assert.equal(output[i], i < delay ? 0 : signal[i - delay]);
  });

  test(`limiter links stereo and retains headroom during repeated peaks at ${rate} Hz`, () => {
    const { render } = limiter(rate);
    const delay = Math.ceil(rate * 0.002);
    const left = Float32Array.from({ length: 4096 }, (_, i) => (i < 2048 ? 2 : 0.4) * Math.sin(i * 0.035));
    const right = Float32Array.from(left, (sample) => sample * 0.25);
    const [l, r] = render(left, right);
    for (let i = 0; i < l.length; i++) {
      assert.ok(Number.isFinite(l[i]) && Math.abs(l[i]) <= 0.890001);
      assert.ok(Math.abs(r[i] - l[i] * 0.25) < 1e-6, "peak control must preserve channel balance");
    }
    assert.ok(Math.max(...l.subarray(delay, 2048)) > 0.85, "peaks retain usable output level");
    const earlyGain = l[2300] / left[2300 - delay];
    const lateGain = l[4000] / left[4000 - delay];
    assert.ok(lateGain > earlyGain + 0.1 && lateGain <= 1, "gain recovers gradually after loud speech");
  });
}

test("limiter silences invalid samples, fills absent channels, and terminates on disposal", () => {
  const { processor } = limiter(48000);
  const input = new Float32Array(512).fill(0.2);
  input[100] = Number.NaN;
  input[101] = Number.POSITIVE_INFINITY;
  const output = [new Float32Array(512), new Float32Array(512)];
  assert.equal(processor.process([[input]], [output]), true);
  for (let i = 0; i < 512; i++) {
    assert.ok(Number.isFinite(output[0][i]));
    assert.equal(output[1][i], output[0][i]);
  }
  assert.equal(output[0][196], 0);
  assert.equal(output[0][197], 0);
  processor.port.onmessage({ data: { type: "destroy" } });
  assert.equal(processor.process([[]], [output]), false);
});
