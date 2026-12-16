import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Plain JavaScript shared by AudioWorklet and the Node test.
import { DenoiseFrames } from "../../src/lib/voiceDenoiserCore.js";

function engine(transform = (value: number) => value) {
  const calls: number[][] = [];
  let destroyed = 0;
  return {
    frameSize: 480,
    calls,
    get destroyed() {
      return destroyed;
    },
    createDenoiseState: () => ({
      processFrame(frame: Float32Array) {
        calls.push([...frame]);
        for (let i = 0; i < frame.length; i++) frame[i] = transform(frame[i]);
        return 0.75;
      },
      destroy() {
        destroyed++;
      },
    }),
  };
}

test("denoiser preserves sample order across non-divisible blocks and scales PCM correctly", () => {
  const mock = engine((value) => value / 2);
  const frames = new DenoiseFrames(mock);
  const input = Float32Array.from({ length: 1920 }, (_, i) => (i % 100) / 100);
  const rendered: number[] = [];
  for (let offset = 0; offset < input.length; offset += 128) {
    const audio = [new Float32Array(128), new Float32Array(128)];
    const speech = [new Float32Array(128)];
    frames.process([input.subarray(offset, offset + 128)], audio, speech);
    assert.deepEqual(audio[1], audio[0]);
    rendered.push(...audio[0]);
  }
  assert.equal(mock.calls.length, 4); // mono does not run inference twice
  assert.equal(mock.calls[0][1], input[1] * 32768);
  assert.ok(rendered.slice(0, 480).every((value) => value === 0));
  for (let i = 480; i < rendered.length; i++) assert.equal(rendered[i], input[i - 480] / 2);
  frames.destroy();
  frames.destroy();
  assert.equal(mock.destroyed, 2);
});

test("stereo channels stay independent and speech probability includes either channel", () => {
  const mock = engine();
  const original = mock.createDenoiseState;
  let channel = 0;
  mock.createDenoiseState = () => {
    const state = original();
    const probability = channel++ === 0 ? 0.1 : 0.9;
    return {
      ...state,
      processFrame(frame: Float32Array) {
        state.processFrame(frame);
        return probability;
      },
    };
  };
  const frames = new DenoiseFrames(mock);
  for (let block = 0; block < 10; block++) {
    const audio = [new Float32Array(128), new Float32Array(128)];
    const speech = [new Float32Array(128)];
    frames.process([new Float32Array(128).fill(0.25), new Float32Array(128).fill(-0.5)], audio, speech);
    if (block > 4) {
      assert.equal(audio[0][0], 0.25);
      assert.equal(audio[1][0], -0.5);
      assert.ok(Math.abs(speech[0][0] - 0.9) < 1e-6);
    }
  }
  frames.destroy();
});

test("disconnect drains buffered audio and invalid model output fails explicitly", () => {
  const frames = new DenoiseFrames(engine());
  const audio = [new Float32Array(128)];
  const speech = [new Float32Array(128)];
  for (let i = 0; i < 10; i++) frames.process([new Float32Array(128).fill(0.25)], audio, speech);
  for (let i = 0; i < 10; i++) frames.process([], audio, speech);
  assert.ok(audio[0].every((value) => value === 0));
  frames.destroy();
  const invalid = new DenoiseFrames(engine(() => NaN));
  assert.throws(() => {
    for (let i = 0; i < 4; i++) invalid.process([new Float32Array(128)], audio, speech);
  }, /invalid audio/);
  invalid.destroy();
});
