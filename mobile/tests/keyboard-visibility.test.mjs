import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const hookUrl = new URL("../src/hooks/useKeyboardVisible.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(hookUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluateHook = runInThisContext(`(function(require, exports) { ${outputText}\n})`, {
  filename: hookUrl.pathname,
});

function mountKeyboardVisibility(platform, initiallyVisible = false) {
  let visible;
  let cleanup;
  const listeners = new Map();
  const updates = [];
  const modules = {
    react: {
      useEffect: (effect) => {
        cleanup = effect();
      },
      useState: (initial) => {
        visible = initial();
        return [
          visible,
          (next) => {
            visible = next;
            updates.push(next);
          },
        ];
      },
    },
    "react-native": {
      useWindowDimensions: () => ({ height: 844, width: 390 }),
      Platform: { OS: platform },
      Keyboard: {
        isVisible: () => initiallyVisible,
        metrics: () => (initiallyVisible ? { screenY: 544 } : undefined),
        addListener: (name, listener) => {
          listeners.set(name, listener);
          return { remove: () => listeners.delete(name) };
        },
        scheduleLayoutAnimation: (event) => updates.push(event),
      },
    },
  };
  const exports = {};
  evaluateHook((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  const initial = exports.useConversationKeyboardLayout();
  return {
    initial,
    updates,
    get visible() {
      return visible;
    },
    emit: (name, event = { duration: 250, easing: "keyboard", endCoordinates: { screenY: 544, height: 300 } }) =>
      listeners.get(name)?.(event),
    unmount: () => cleanup(),
    listeners,
  };
}

test("opening a composer with an existing keyboard starts with the correct spacing", () => {
  for (const platform of ["ios", "android"]) {
    for (const visible of [true, false]) {
      const keyboard = mountKeyboardVisibility(platform, visible);
      assert.deepEqual(keyboard.initial, { visible, bottom: platform === "ios" && visible ? 300 : 0 });
      keyboard.unmount();
    }
  }
});

test("iOS adjusts spacing before keyboard motion and animates the restored home-indicator inset", () => {
  const keyboard = mountKeyboardVisibility("ios");
  const show = { duration: 250, easing: "keyboard", endCoordinates: { screenY: 544, height: 300 } };
  keyboard.emit("keyboardWillChangeFrame", show);
  assert.deepEqual(keyboard.visible, { visible: true, bottom: 300 });
  keyboard.emit("keyboardDidShow");
  assert.deepEqual(
    keyboard.updates,
    [show, { visible: true, bottom: 300 }],
    "schedule native animation before the combined inset and visibility update",
  );

  const event = { duration: 250, easing: "keyboard", endCoordinates: { screenY: 844, height: 300 } };
  keyboard.emit("keyboardWillHide", event);
  assert.deepEqual(keyboard.visible, { visible: false, bottom: 0 });
  assert.deepEqual(keyboard.updates, [show, { visible: true, bottom: 300 }, event, { visible: false, bottom: 0 }]);
  keyboard.unmount();
});

test("Android uses its available keyboard events without scheduling another window animation", () => {
  const keyboard = mountKeyboardVisibility("android");
  keyboard.emit("keyboardWillShow");
  assert.deepEqual(keyboard.visible, { visible: false, bottom: 0 });
  keyboard.emit("keyboardDidShow");
  assert.deepEqual(keyboard.visible, { visible: true, bottom: 0 });
  keyboard.emit("keyboardDidHide");
  assert.deepEqual(keyboard.visible, { visible: false, bottom: 0 });
  assert.deepEqual(keyboard.updates, [
    { visible: true, bottom: 0 },
    { visible: false, bottom: 0 },
  ]);
  keyboard.unmount();
});

test("iOS follows keyboard frame changes and leaves room below a floating keyboard", () => {
  const keyboard = mountKeyboardVisibility("ios");
  keyboard.emit("keyboardWillChangeFrame", { duration: 250, endCoordinates: { screenY: 444, height: 400 } });
  assert.deepEqual(keyboard.visible, { visible: true, bottom: 400 });
  keyboard.emit("keyboardWillChangeFrame", { duration: 250, endCoordinates: { screenY: 300, height: 250 } });
  assert.deepEqual(keyboard.visible, { visible: true, bottom: 0 });
  keyboard.emit("keyboardWillChangeFrame", { duration: 250, endCoordinates: { screenY: 844, height: 300 } });
  assert.deepEqual(keyboard.visible, { visible: false, bottom: 0 });
  keyboard.unmount();
});

test("leaving a composer removes both keyboard subscriptions", () => {
  for (const platform of ["ios", "android"]) {
    const keyboard = mountKeyboardVisibility(platform);
    assert.equal(keyboard.listeners.size, 2);
    keyboard.unmount();
    assert.equal(keyboard.listeners.size, 0);
    for (const event of ["keyboardWillShow", "keyboardDidShow", "keyboardWillHide", "keyboardDidHide"]) {
      keyboard.emit(event);
    }
    assert.deepEqual(keyboard.updates, []);
  }
});
