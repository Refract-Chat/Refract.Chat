import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Exercise the meter worklet in rendered blocks, as the audio thread runs it.
function meter(sampleRate = 48000) {
  let Meter: any;
  const posted: unknown[] = [];
  runInNewContext(readFileSync(new URL("../../src/lib/transmitMeter.worklet.js", import.meta.url), "utf8"), {
    sampleRate,
    Math,
    AudioWorkletProcessor: class {
      // cloned like a real port, which also brings the message out of the worklet's realm
      port = { onmessage: null, postMessage: (message: unknown) => posted.push(structuredClone(message)) };
    },
    registerProcessor: (_name: string, processor: unknown) => {
      Meter = processor;
    },
  });
  const processor = new Meter();
  const block = (signal: number) => processor.process([[new Float32Array(128).fill(signal)]]);
  return { processor, block, posted };
}

test("says when it starts hearing someone, and stops once the hold runs out", () => {
  const { block, posted } = meter();
  block(0);
  assert.deepEqual(posted, [], "silence says nothing");
  block(0.1);
  assert.deepEqual(posted, [{ type: "heard", on: true }]);
  // still lit through the hold: 0.3 s is about 112 blocks at 48 kHz
  for (let index = 0; index < 100; index++) block(0);
  assert.equal(posted.length, 1);
  for (let index = 0; index < 20; index++) block(0);
  assert.deepEqual(posted, [
    { type: "heard", on: true },
    { type: "heard", on: false },
  ]);
});

test("takes a block with no input as silence", () => {
  const { processor, block, posted } = meter();
  block(0.1);
  for (let index = 0; index < 120; index++) processor.process([[]]);
  assert.deepEqual(posted.at(-1), { type: "heard", on: false });
});
