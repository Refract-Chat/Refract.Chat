import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { mock } from "node:test";
import { afterEach, describe, it } from "mocha";
import { VoiceStatePublisher, type IVoiceState } from "../src/voiceState.js";
import { isHotkeyBindings, normalizeHotkeys, parseHotkeyBinding, sameHotkey } from "../src/hotkeys.js";

const open = { isMuted: false, isDeaf: false };
const muted = { isMuted: true, isDeaf: false };
const deafened = { isMuted: true, isDeaf: true };

describe("voice state publication", () => {
  afterEach(() => mock.timers.reset());

  it("publishes deafen as muted while microphone changes settle and restores later state", async () => {
    const sent: IVoiceState[] = [];
    const publisher = new VoiceStatePublisher(async (state) => {
      sent.push(state);
    });
    try {
      const pendingMute = { isMuted: false, isDeaf: true };
      publisher.update(pendingMute);
      await setImmediate();
      assert.deepEqual(sent, [deafened]);
      assert.equal(pendingMute.isMuted, false);
      publisher.update(deafened);
      await setImmediate();
      assert.equal(sent.length, 1);
      publisher.update(muted);
      await setImmediate();
      publisher.update(open);
      await setImmediate();
      assert.deepEqual(sent, [deafened, muted, open]);
    } finally {
      publisher.stop();
    }
  });

  it("serializes rapid toggles and publishes the latest state after a slow request", async () => {
    const sent: IVoiceState[] = [];
    let release!: () => void;
    const publisher = new VoiceStatePublisher((state) => {
      sent.push(state);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    publisher.update(open);
    publisher.update(muted);
    publisher.update(deafened);
    assert.deepEqual(sent, [open]);
    release();
    await setImmediate();
    assert.deepEqual(sent, [open, deafened]);
    release();
    await setImmediate();
    publisher.update(deafened);
    assert.equal(sent.length, 2);
    publisher.stop();
  });

  it("retries a failed join publication and periodically repairs an idle call", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let attempts = 0;
    const publisher = new VoiceStatePublisher(async () => {
      if (++attempts === 1) throw new Error("Join not ready");
    });
    publisher.update(muted);
    await setImmediate();
    mock.timers.tick(4_999);
    assert.equal(attempts, 1);
    mock.timers.tick(1);
    await setImmediate();
    assert.equal(attempts, 2);
    mock.timers.tick(29_999);
    assert.equal(attempts, 2);
    mock.timers.tick(1);
    await setImmediate();
    assert.equal(attempts, 3);
    publisher.stop();
    mock.timers.tick(60_000);
    assert.equal(attempts, 3);
  });

  it("restores unchanged status after a reconnect, including during a pending request", async () => {
    let release!: () => void;
    let attempts = 0;
    const publisher = new VoiceStatePublisher(() => {
      attempts++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    publisher.update(deafened);
    publisher.republish();
    assert.equal(attempts, 1);
    release();
    await setImmediate();
    assert.equal(attempts, 2);
    release();
    await setImmediate();
    publisher.republish();
    assert.equal(attempts, 3);
    publisher.stop();
    release();
  });

  it("does not send queued state or retries after leaving a participant session", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let reject!: (reason: Error) => void;
    let attempts = 0;
    const publisher = new VoiceStatePublisher(() => {
      attempts++;
      return new Promise<void>((_resolve, fail) => {
        reject = fail;
      });
    });
    publisher.update(open);
    publisher.update(muted);
    publisher.stop();
    reject(new Error("Disconnected"));
    await setImmediate();
    mock.timers.tick(60_000);
    publisher.update(deafened);
    publisher.republish();
    assert.equal(attempts, 1);
  });
});

describe("hotkeys for the call's controls", () => {
  const mute = { kind: "key", code: "KeyM", ctrl: true, shift: true, label: "Ctrl + Shift + M" } as const;
  const side = { kind: "mouse", button: 3, label: "Mouse 4" } as const;

  it("keeps a binding's own fields and refuses anything that is not a key or a spare mouse button", () => {
    assert.deepEqual(parseHotkeyBinding({ ...mute, alt: false, script: "alert(1)" }), mute);
    assert.deepEqual(parseHotkeyBinding(side), side);
    for (const invalid of [
      null,
      "KeyM",
      [mute],
      { kind: "key", code: "KeyM" },
      { ...mute, code: "Key M" },
      { ...mute, code: "ShiftLeft" },
      { ...mute, code: "Escape" },
      { ...mute, meta: 1 },
      { ...mute, label: "x".repeat(65) },
      { ...side, button: 0 },
      { ...side, button: 2 },
      { ...side, button: 1.5 },
      { ...side, button: 16 },
      { kind: "wheel", button: 3, label: "Scroll" },
    ]) {
      assert.equal(parseHotkeyBinding(invalid), null, JSON.stringify(invalid));
    }
  });

  it("drops what it does not recognise when read, and refuses it when saved", () => {
    const saved = { toggleMute: mute, leaveCall: side, selfDestruct: mute, toggleDeafen: { kind: "key" } };
    assert.deepEqual(normalizeHotkeys(saved), { toggleMute: mute, leaveCall: side });
    assert.deepEqual(normalizeHotkeys(undefined), {});
    assert.deepEqual(normalizeHotkeys([mute]), {});
    assert.equal(isHotkeyBindings({ toggleMute: mute, leaveCall: side }), true);
    assert.equal(isHotkeyBindings({}), true);
    assert.equal(isHotkeyBindings(saved), false);
    assert.equal(isHotkeyBindings({ toggleMute: null }), false);
    assert.equal(isHotkeyBindings(null), false);
  });

  it("tells presses apart by their key or button and the modifiers held", () => {
    assert.equal(sameHotkey(mute, { ...mute, label: "Strg + Umschalt + M" }), true);
    assert.equal(sameHotkey(mute, { ...mute, shift: false }), false);
    assert.equal(sameHotkey(mute, { ...mute, code: "KeyN" }), false);
    assert.equal(sameHotkey(side, { ...side, alt: false }), true);
    assert.equal(sameHotkey(side, { ...side, button: 4 }), false);
    assert.equal(sameHotkey(mute, side), false);
    assert.equal(sameHotkey(mute, null), false);
  });
});
