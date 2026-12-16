import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

function texture(sampleRate: number) {
  let Texture: any;
  runInNewContext(readFileSync(new URL("../../src/lib/voiceCharacterTexture.worklet.js", import.meta.url), "utf8"), {
    sampleRate,
    AudioWorkletProcessor: class {
      port = { onmessage: null };
    },
    registerProcessor: (_name: string, processor: unknown) => {
      Texture = processor;
    },
  });
  const processor = new Texture();
  const render = (left: Float32Array, right = left) => {
    const output = [new Float32Array(left.length), new Float32Array(left.length)];
    processor.process([[left, right]], [output]);
    return output;
  };
  return { processor, render };
}

for (const rate of [44100, 48000]) {
  test(`clean texture preserves dynamics and channel balance at ${rate} Hz`, () => {
    const { render } = texture(rate);
    const signal = new Float32Array(2048).fill(0.2);
    const [left, right] = render(signal, new Float32Array(2048).fill(0.05));
    for (let i = 1000; i < signal.length; i++) {
      assert.equal(left[i], signal[i]);
      assert.equal(right[i], signal[i] * 0.25);
    }
  });

  test(`age texture has no independent drone or hiss during silence at ${rate} Hz`, () => {
    const { processor, render } = texture(rate);
    processor.port.onmessage({ data: { type: "config", air: 0.1, tremble: 0.14, jitter: 0.00023 } });
    assert.ok(render(new Float32Array(1024))[0].every((sample) => sample === 0));
    const signal = Float32Array.from({ length: rate }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 180 * i) / rate));
    const [left, right] = render(
      signal,
      Float32Array.from(signal, (sample) => sample * 0.25),
    );
    assert.ok(left.every((sample) => Number.isFinite(sample) && Math.abs(sample) < 0.3));
    for (let i = 0; i < left.length; i++) assert.ok(Math.abs(right[i] - left[i] * 0.25) < 1e-6);
    const [tail] = render(new Float32Array(2048));
    assert.ok(
      tail.subarray(Math.ceil(rate * 0.007)).every((sample) => sample === 0),
      "air stops with delayed speech",
    );
    processor.port.onmessage({ data: { type: "destroy" } });
    assert.equal(processor.process([[]], [[new Float32Array(128)]]), false);
  });
}
