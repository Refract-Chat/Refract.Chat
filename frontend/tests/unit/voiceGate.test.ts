import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Exercise actual gate code in rendered blocks, without relying on page timers.
function gate(config: Record<string, unknown>, sampleRate = 48000) {
  let Gate: any;
  runInNewContext(readFileSync(new URL("../../src/lib/voiceGate.worklet.js", import.meta.url), "utf8"), {
    sampleRate,
    AudioWorkletProcessor: class {
      port = { onmessage: null, postMessage() {} };
    },
    registerProcessor: (_name: string, processor: unknown) => {
      Gate = processor;
    },
  });
  const processor = new Gate({ processorOptions: config });
  const block = (signal = 0.5, ordinary = signal, probability?: number) => {
    const output = new Float32Array(128);
    processor.process(
      [
        [new Float32Array(128).fill(signal)],
        [new Float32Array(128).fill(ordinary)],
        probability === undefined ? [] : [new Float32Array(128).fill(probability)],
      ],
      [[output]],
    );
    return Math.max(...output.map(Math.abs));
  };
  return { processor, block };
}

for (const sampleRate of [44100, 48000]) {
  test(`PTT discards pre-key buffered audio at ${sampleRate} Hz`, () => {
    const delay = 62.35;
    const { processor, block } = gate({ pushToTalk: true, threshold: null, inputDelayMs: delay }, sampleRate);
    assert.equal(block(), 0);
    processor.setTransmitting(true);
    for (let frame = 0; frame < Math.ceil((sampleRate * delay) / 1000 / 128); frame++) assert.equal(block(), 0);
    assert.ok(block() > 0);
  });
}

test("mute immediately silences buffered audio and unmute waits for fresh input", () => {
  const { processor, block } = gate({ threshold: null, inputDelayMs: 62.35 });
  for (let i = 0; i < 30; i++) block();
  assert.ok(block() > 0);
  processor.port.onmessage({ data: { type: "mute", on: true } });
  assert.equal(block(), 0);
  processor.port.onmessage({ data: { type: "mute", on: false } });
  for (let i = 0; i < 24; i++) assert.equal(block(), 0);
  assert.ok(block() > 0);
});

test("PTT drains the processing tail even when the user selects zero release delay", () => {
  const { processor, block } = gate({ threshold: null, pushToTalk: true, inputDelayMs: 30, releaseDelayMs: 0 });
  processor.setTransmitting(true);
  for (let i = 0; i < 20; i++) block();
  processor.setTransmitting(false);
  assert.ok(block() > 0);
  assert.equal(processor.lastOpen, true);
  for (let i = 0; i < 20; i++) block();
  assert.equal(processor.lastOpen, false);
});

test("PTT keeps sending for the configured 600 ms release and then closes", () => {
  const { processor, block } = gate({ threshold: null, pushToTalk: true, releaseDelayMs: 600 });
  processor.port.onmessage({ data: { type: "transmit", on: true } });
  for (let i = 0; i < 20; i++) block();
  processor.port.onmessage({ data: { type: "transmit", on: false } });
  // At 48 kHz, 224 rendered blocks are just under 600 ms; block 225 reaches it.
  for (let i = 0; i < 224; i++) {
    assert.ok(block() > 0.49, "the release tail remains audible");
    assert.equal(processor.lastOpen, true);
  }
  block();
  assert.equal(processor.lastOpen, false);
  for (let i = 0; i < 96; i++) block();
  assert.equal(block(), 0, "the closing ramp reaches silence");
});

test("push to mute shuts an open voice-activity gate while held, and opens it again on release", () => {
  const { processor, block } = gate({ threshold: null, pushToMute: true });
  for (let i = 0; i < 20; i++) block();
  assert.ok(block() > 0.49);
  assert.equal(processor.lastOpen, true);

  processor.port.onmessage({ data: { type: "silence", on: true } });
  block();
  assert.equal(processor.lastOpen, false);
  // shut within a few milliseconds, without the step to zero that would click
  for (let i = 0; i < 7; i++) block();
  assert.equal(block(), 0);

  processor.port.onmessage({ data: { type: "silence", on: false } });
  for (let i = 0; i < 20; i++) block();
  assert.equal(processor.lastOpen, true);
  assert.ok(block() > 0.49);
});

test("push to mute holds back what was said with the key down until it has left the chain", () => {
  const delay = 62.35;
  const { processor, block } = gate({ threshold: null, pushToMute: true, inputDelayMs: delay });
  for (let i = 0; i < 40; i++) block();
  assert.ok(block() > 0);
  processor.setSilenced(true);
  for (let i = 0; i < 10; i++) block();
  processor.setSilenced(false);
  // the denoiser and filter are still handing over the cough the key was held for
  for (let frame = 0; frame < Math.ceil((48000 * delay) / 1000 / 128); frame++) assert.equal(block(), 0);
  assert.ok(block() > 0);
});

test("push to mute also overrides a sensitivity gate that speech has opened", () => {
  const { processor, block } = gate({ threshold: -30, pushToMute: true, silenced: true });
  for (let i = 0; i < 20; i++) assert.equal(block(0.5), 0);
  assert.equal(processor.lastOpen, false);
  processor.setSilenced(false);
  for (let i = 0; i < 20; i++) block(0.5);
  assert.equal(processor.lastOpen, true);
  // below the threshold it stays shut, key or no key
  for (let i = 0; i < 400; i++) block(0.0001);
  assert.equal(processor.lastOpen, false);
});

test("push to mute needs its setting, gives way to push to talk, and lets go when its key is taken away", () => {
  // no key bound: a stray press is not a mute
  const unbound = gate({ threshold: null });
  unbound.processor.setSilenced(true);
  for (let i = 0; i < 20; i++) unbound.block();
  assert.equal(unbound.processor.lastOpen, true);

  // push to talk decides by its own key alone
  const ptt = gate({ threshold: null, pushToTalk: true, pushToMute: true });
  ptt.processor.setSilenced(true);
  ptt.processor.setTransmitting(true);
  for (let i = 0; i < 20; i++) ptt.block();
  assert.equal(ptt.processor.lastOpen, true);

  // the key cleared while it is down must not leave the microphone shut for good
  const cleared = gate({ threshold: null, pushToMute: true });
  cleared.processor.setSilenced(true);
  for (let i = 0; i < 20; i++) cleared.block();
  assert.equal(cleared.processor.lastOpen, false);
  cleared.processor.port.onmessage({ data: { type: "config", threshold: null, pushToMute: false } });
  for (let i = 0; i < 20; i++) cleared.block();
  assert.equal(cleared.processor.lastOpen, true);
  cleared.processor.port.onmessage({ data: { type: "config", threshold: null, pushToMute: true } });
  for (let i = 0; i < 20; i++) cleared.block();
  assert.equal(cleared.processor.lastOpen, true);
});

test("automatic Enhanced rejects loud non-speech and passes quiet speech", () => {
  const { processor, block } = gate({ threshold: "auto" });
  for (let i = 0; i < 100; i++) assert.equal(block(0.5, 0.5, 0.1), 0);
  assert.equal(processor.lastOpen, false);
  for (let i = 0; i < 10; i++) block(0.001, 0.001, 0.9);
  assert.equal(processor.lastOpen, true);
  assert.ok(block(0.001, 0.001, 0.9) > 0);
});

test("speech hysteresis preserves word endings then closes on background noise", () => {
  const { processor, block } = gate({ threshold: "auto" });
  block(0.1, 0.1, 0.8);
  for (let i = 0; i < 120; i++) block(0.01, 0.01, 0.4);
  assert.equal(processor.lastOpen, true);
  for (let i = 0; i < 120; i++) block(0.5, 0.5, 0.1);
  assert.equal(processor.lastOpen, false);
});

test("manual sensitivity and PTT ignore speech classification", () => {
  const manual = gate({ threshold: -30 });
  manual.block(0.1, 0.1, 0);
  assert.equal(manual.processor.lastOpen, true);
  const ptt = gate({ pushToTalk: true, threshold: null });
  assert.equal(ptt.block(0.1, 0.1, 1), 0);
  ptt.processor.setTransmitting(true);
  assert.ok(ptt.block(0.1, 0.1, 0) > 0);
});

test("losing the speech input restores the ordinary automatic gate", () => {
  const { processor, block } = gate({ threshold: "auto" });
  for (let i = 0; i < 100; i++) assert.equal(block(0.1, 0.1, 0), 0);
  for (let i = 0; i < 1500; i++) block(0.001, 0.001);
  block(0.5, 0.5);
  assert.equal(processor.lastOpen, true);
});

test("sensitivity follows ordinary voice even when an effect changes its loudness", () => {
  const quietEffect = gate({ threshold: -20 });
  for (let i = 0; i < 20; i++) quietEffect.block(0.01, 0.5);
  assert.equal(quietEffect.processor.lastOpen, true);
  assert.ok(quietEffect.block(0.01, 0.5) > 0);
  const loudEffect = gate({ threshold: -20 });
  for (let i = 0; i < 20; i++) assert.equal(loudEffect.block(0.5, 0.001), 0);
  assert.equal(loudEffect.processor.lastOpen, false);
});
