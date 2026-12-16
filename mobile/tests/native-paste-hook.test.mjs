import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const sourceUrl = new URL("../src/hooks/useNativeImagePaste.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(
  `(function(require, exports, setTimeout, clearTimeout, console) { ${outputText}\n})`,
  {
    filename: sourceUrl.pathname,
  },
);

function composer({ available = true, enabled = true, bindError, bindImpl, ready = true } = {}) {
  const slots = [];
  const listeners = new Set();
  const bound = [];
  const unbound = [];
  const files = [];
  const errors = [];
  const operations = [];
  const warnings = [];
  const timers = new Map();
  let nextTimer = 0;
  let onInputReady;
  const inputRef = { current: { tag: 42 } };
  let cursor = 0;
  let queued = [];
  let props = { enabled, inputRef, onPaste: (value) => files.push(value), onError: (value) => errors.push(value) };
  const modules = {
    react: {
      useRef: (value) => (slots[cursor++] ??= { current: value }),
      useCallback: (callback) => callback,
      useEffect: (effect, deps) => {
        const index = cursor++;
        if (slots[index]?.deps && deps.every((value, i) => value === slots[index].deps[i])) return;
        queued.push(() => {
          slots[index]?.cleanup?.();
          slots[index] = { deps, cleanup: effect() };
        });
      },
    },
    "react-native": { findNodeHandle: (input) => input?.tag ?? null },
    "../../modules/native-image-paste": {
      hasNativeImagePaste: available,
      bindNativeImagePaste: async (tag) => {
        bound.push(tag);
        operations.push(["bind", tag]);
        if (bindImpl) return bindImpl(tag, bound.length);
        if (bindError) throw bindError;
      },
      unbindNativeImagePaste: async (tag) => {
        unbound.push(tag);
        operations.push(["unbind", tag]);
      },
      addNativeImagePasteListener: (listener) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
  };
  const exports = {};
  evaluate(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    (callback) => {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    (timer) => timers.delete(timer),
    { warn: (...args) => warnings.push(args) },
  );
  const render = (next = {}) => {
    props = { ...props, ...next };
    cursor = 0;
    queued = [];
    onInputReady = exports.useNativeImagePaste(props);
    queued.forEach((effect) => effect());
  };
  render();
  if (ready) onInputReady();
  return {
    render,
    bound,
    unbound,
    files,
    errors,
    operations,
    warnings,
    timers,
    ready: () => onInputReady(),
    advance: () => {
      const callbacks = [...timers.values()];
      timers.clear();
      callbacks.forEach((callback) => callback());
    },
    emit: (event) => listeners.forEach((listener) => listener(event)),
    pendingEvent: () => [...listeners][0],
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
}

const image = { uri: "file:///cache/attachments/pasted/photo.png", name: "photo.png", mimeType: "image/png" };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("system image paste uploads only to the input that received the paste", async () => {
  const chat = composer();
  await tick();
  assert.deepEqual(chat.bound, [42]);
  chat.emit({ reactTag: 99, files: [image] });
  assert.deepEqual(chat.files, []);
  chat.emit({ reactTag: 42, files: [image] });
  assert.deepEqual(chat.files, [[{ ...image, isImage: true }]]);
  chat.unmount();
  await tick();
  assert.deepEqual(chat.unbound, [42]);
});

test("leaving, editing, or losing upload permission cancels in-flight image delivery", async () => {
  const chat = composer();
  await tick();
  const pending = chat.pendingEvent();
  chat.render({ enabled: false });
  await tick();
  pending({ reactTag: 42, files: [image], error: "late error" });
  assert.deepEqual(chat.files, []);
  assert.deepEqual(chat.errors, []);
  assert.deepEqual(chat.unbound, [42]);
  chat.render({ enabled: true });
  chat.emit({ reactTag: 42, files: [image] });
  assert.equal(chat.files.length, 1);
  chat.unmount();
});

test("older builds and text-only inputs do not register native image handlers", () => {
  for (const options of [{ available: false }, { enabled: false }]) {
    const chat = composer(options);
    assert.deepEqual(chat.bound, []);
    assert.equal(chat.pendingEvent(), undefined);
    chat.unmount();
  }
});

test("draft rerenders retain the binding and use the latest upload callback", async () => {
  const chat = composer();
  await tick();
  const latest = [];
  chat.render({ onPaste: (files) => latest.push(files) });
  chat.emit({ reactTag: 42, files: [image] });
  assert.equal(chat.bound.length, 1);
  assert.equal(latest.length, 1);
  assert.deepEqual(chat.files, []);
  chat.unmount();
});

test("native paste failures are shown only while the owning input remains active", async () => {
  const chat = composer({ bindError: new Error("View unavailable") });
  await tick();
  assert.match(chat.errors[0], /Use \+ to attach a photo/);
  chat.emit({ reactTag: 42, error: "The copied image couldn't be read." });
  assert.match(chat.errors[1], /couldn't be read/);
  chat.unmount();

  const dismissed = composer({ bindError: new Error("View unavailable") });
  dismissed.unmount();
  await tick();
  assert.deepEqual(dismissed.errors, []);
});

test("native image paste waits for the TextInput's native layout or focus signal", async () => {
  const chat = composer({ ready: false });
  await tick();
  assert.deepEqual(chat.bound, []);
  assert.deepEqual(chat.errors, []);
  chat.ready();
  await tick();
  assert.deepEqual(chat.bound, [42]);
  chat.ready();
  await tick();
  assert.deepEqual(chat.bound, [42], "later layout/focus events keep the existing binding");
  chat.unmount();
});

test("a Fabric input that is still mounting retries briefly and then binds without a false warning", async () => {
  const chat = composer({
    bindImpl: (_tag, attempt) => {
      if (attempt < 3) throw Object.assign(new Error("still mounting"), { code: "ERR_NATIVE_IMAGE_PASTE_VIEW" });
    },
  });
  await tick();
  assert.deepEqual(chat.bound, [42]);
  assert.equal(chat.timers.size, 1);
  chat.advance();
  await tick();
  chat.advance();
  await tick();
  assert.deepEqual(chat.bound, [42, 42, 42]);
  assert.deepEqual(chat.errors, []);
  assert.equal(chat.timers.size, 0);
  chat.unmount();
});

test("persistent native readiness failures stop after three attempts and remain observable", async () => {
  const failure = new Error("The message input is not mounted for native image paste.");
  const chat = composer({ bindError: failure });
  await tick();
  chat.advance();
  await tick();
  chat.advance();
  await tick();
  chat.ready();
  await tick();
  assert.equal(chat.bound.length, 3);
  assert.equal(chat.errors.length, 1);
  assert.equal(chat.warnings[0][1], failure);
  assert.equal(chat.timers.size, 0);
  chat.unmount();
});

test("leaving cancels a pending native binding retry", async () => {
  const chat = composer({ bindError: Object.assign(new Error("not ready"), { code: "ERR_NATIVE_IMAGE_PASTE_VIEW" }) });
  await tick();
  assert.equal(chat.timers.size, 1);
  chat.render({ enabled: false });
  chat.advance();
  await tick();
  assert.equal(chat.bound.length, 1);
  assert.deepEqual(chat.errors, []);
  chat.unmount();
});

test("a bind completing after navigation is released before a newer binding on the same tag", async () => {
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const chat = composer({ bindImpl: (_tag, attempt) => (attempt === 1 ? pending : undefined) });
  await tick();
  chat.render({ enabled: false });
  chat.render({ enabled: true });
  await tick();
  assert.deepEqual(chat.operations, [["bind", 42]]);
  finish();
  await tick();
  assert.deepEqual(chat.operations, [
    ["bind", 42],
    ["unbind", 42],
    ["bind", 42],
  ]);
  chat.emit({ reactTag: 42, files: [image] });
  assert.equal(chat.files.length, 1);
  chat.unmount();
  await tick();
  assert.deepEqual(chat.unbound, [42, 42]);
});
