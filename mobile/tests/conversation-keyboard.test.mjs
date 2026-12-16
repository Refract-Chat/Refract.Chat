import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const sourceUrl = new URL("../src/hooks/useConversationKeyboard.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports, setTimeout, clearTimeout) { ${outputText}\n})`, {
  filename: sourceUrl.pathname,
});

function conversation(initial = {}) {
  const slots = [];
  const timers = new Map();
  const listeners = new Map();
  let cursor = 0;
  let queued = [];
  let focused = true;
  let focusCount = 0;
  let blurCount = 0;
  let dismissCount = 0;
  let timerId = 0;
  let result;
  let props = { channelId: 1, autoFocus: true, ...initial };
  const input = { focus: () => focusCount++, blur: () => blurCount++ };
  const changed = (before, next) => !before || next.some((value, index) => value !== before[index]);
  const useEffect = (effect, deps) => {
    const index = cursor++;
    if (!changed(slots[index]?.deps, deps)) return;
    queued.push(() => {
      slots[index]?.cleanup?.();
      slots[index] = { deps, cleanup: effect() };
    });
  };
  const navigation = {
    isFocused: () => focused,
    addListener: (name, listener) => {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
  };
  const modules = {
    react: {
      useRef: (value) => (slots[cursor++] ??= { current: value }),
      useCallback: (callback, deps) => {
        const index = cursor++;
        if (changed(slots[index]?.deps, deps)) slots[index] = { deps, callback };
        return slots[index].callback;
      },
      useEffect,
    },
    "react-native": { Keyboard: { dismiss: () => dismissCount++ } },
    "@react-navigation/native": {
      useFocusEffect: (callback) => useEffect(() => (focused ? callback() : undefined), [callback, focused]),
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
      timers.set(++timerId, callback);
      return timerId;
    },
    (id) => timers.delete(id),
  );
  const render = (next = {}) => {
    props = { ...props, ...next };
    cursor = 0;
    queued = [];
    result = exports.useConversationKeyboard({ navigation, ...props });
    result.inputRef.current = props.autoFocus ? input : null;
    queued.forEach((effect) => effect());
  };
  render();
  return {
    render,
    get focusCount() {
      return focusCount;
    },
    get blurCount() {
      return blurCount;
    },
    get dismissCount() {
      return dismissCount;
    },
    get pendingTimers() {
      return timers.size;
    },
    get listenerCount() {
      return listeners.size;
    },
    transition: (closing = false) => listeners.get("transitionEnd")?.({ data: { closing } }),
    startTransition: (closing = false) => listeners.get("transitionStart")?.({ data: { closing } }),
    scroll: () => result.dismissOnScroll(),
    advance: () => {
      const callbacks = [...timers.values()];
      timers.clear();
      callbacks.forEach((callback) => callback());
    },
    focus: (value) => {
      focused = value;
      render();
    },
    unmount: () => slots.forEach((slot) => slot?.cleanup?.()),
  };
}

test("a writable private chat focuses once after its opening transition", () => {
  const chat = conversation();
  assert.equal(chat.focusCount, 0);
  chat.transition(true);
  assert.equal(chat.focusCount, 0);
  chat.transition();
  assert.equal(chat.focusCount, 1);
  assert.equal(chat.pendingTimers, 0);
  chat.transition();
  chat.render();
  chat.advance();
  assert.equal(chat.focusCount, 1);
  chat.unmount();
});

test("routes without a transition still focus, and late channel permissions are respected", () => {
  const chat = conversation({ autoFocus: false });
  chat.advance();
  assert.equal(chat.focusCount, 0, "server and blocked channels must not focus");
  chat.render({ autoFocus: true });
  assert.equal(chat.focusCount, 1, "channel metadata may arrive after navigation finishes");
  chat.unmount();

  const reused = conversation();
  reused.advance();
  assert.equal(reused.focusCount, 1);
  reused.unmount();
});

test("slow native transitions finish before autofocus, and closing transitions cancel it", () => {
  const chat = conversation();
  chat.startTransition();
  chat.advance();
  assert.equal(chat.focusCount, 0);
  chat.transition();
  assert.equal(chat.focusCount, 1);
  chat.unmount();

  const closing = conversation();
  closing.startTransition(true);
  closing.advance();
  closing.transition(true);
  assert.equal(closing.focusCount, 0);
  closing.unmount();
});

test("scrolling dismisses the keyboard and cancels delayed autofocus for the whole visit", () => {
  const chat = conversation({ autoFocus: false });
  chat.scroll();
  assert.equal(chat.dismissCount, 1);
  chat.render({ autoFocus: true });
  chat.transition();
  chat.advance();
  assert.equal(chat.focusCount, 0);
  chat.unmount();

  const typing = conversation();
  typing.transition();
  typing.scroll();
  typing.render();
  typing.transition();
  assert.equal(typing.focusCount, 1, "scrolling must not reopen a dismissed keyboard");
  assert.equal(typing.dismissCount, 1);
  typing.unmount();
});

test("opening or receiving a message jump keeps the keyboard hidden after the jump is consumed", () => {
  for (const initial of [{ jumpTo: 42 }, {}]) {
    const chat = conversation(initial);
    chat.render({ jumpTo: 42 });
    chat.render({ jumpTo: undefined });
    chat.transition();
    chat.advance();
    assert.equal(chat.focusCount, 0);
    chat.unmount();
  }
});

test("leaving cancels timers and listeners, while returning starts a fresh focus request", () => {
  const chat = conversation();
  chat.focus(false);
  assert.equal(chat.pendingTimers, 0);
  assert.equal(chat.listenerCount, 0);
  assert.equal(chat.blurCount, 1);
  chat.advance();
  assert.equal(chat.focusCount, 0);
  chat.focus(true);
  chat.transition();
  assert.equal(chat.focusCount, 1);
  chat.unmount();
  assert.equal(chat.listenerCount, 0);
  assert.equal(chat.pendingTimers, 0);
});
