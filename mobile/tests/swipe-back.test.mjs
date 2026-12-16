import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { shouldGoBack } from "../src/lib/swipe.ts";
import { backFromChannel, swipeBackScreenOptions } from "../src/navigation/swipeBack.ts";

function harness() {
  const gestures = [];
  let focus;
  let blur;
  let backs = 0;
  let keyboardDismissals = 0;
  const values = [];
  const animations = [];
  const options = [];
  function pan() {
    const handlers = {};
    const settings = {};
    const gesture = { handlers, settings };
    for (const name of ["activeOffsetX", "failOffsetX", "failOffsetY"]) {
      gesture[name] = (value) => {
        settings[name] = value;
        return gesture;
      };
    }
    for (const name of ["onStart", "onUpdate", "onEnd", "onFinalize", "onTouchesDown"]) {
      gesture[name] = (handler) => {
        handlers[name] = handler;
        return gesture;
      };
    }
    gestures.push(gesture);
    return gesture;
  }
  const modules = {
    react: { useCallback: (fn) => fn, useMemo: (fn) => fn(), useRef: (current) => ({ current }) },
    "react-native": {
      Keyboard: { dismiss: () => keyboardDismissals++ },
      useWindowDimensions: () => ({ width: 400 }),
    },
    "@react-navigation/native": {
      useNavigation: () => ({ setOptions: (value) => options.push(value) }),
      useFocusEffect: (callback) => {
        focus = callback;
        blur = callback();
      },
    },
    "react-native-gesture-handler": { Gesture: { Pan: pan, Race: (...children) => children } },
    "react-native-reanimated": {
      useSharedValue: (value) => {
        let current = value;
        const shared = {
          animation: null,
          get value() {
            return current;
          },
          set value(next) {
            if (next?.kind === "animation") {
              shared.animation = next;
              animations.push({ shared, animation: next });
            } else {
              current = next;
            }
          },
        };
        values.push(shared);
        return shared;
      },
      useAnimatedStyle: (fn) => fn,
      withSpring: (target, _config, callback) => ({ kind: "animation", target, callback }),
      withTiming: (target, _config, callback) => ({ kind: "animation", target, callback }),
      cancelAnimation: (shared) => {
        if (shared.animation) {
          shared.animation.cancelled = true;
          shared.animation.callback?.(false);
          shared.animation = null;
        }
      },
    },
    "react-native-worklets": { scheduleOnRN: (fn) => fn() },
    "../lib/swipe": { shouldGoBack },
  };
  const source = new URL("../src/hooks/useSwipeBack.ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`)((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);
  const swipe = exports.useSwipeBack(() => backs++);
  return {
    swipe,
    gestures,
    options,
    offset: values[0],
    backs: () => backs,
    keyboardDismissals: () => keyboardDismissals,
    focus: () => focus(),
    blur: () => blur(),
    finishAnimation() {
      const { shared, animation } = animations.at(-1);
      if (animation.cancelled) return;
      shared.value = animation.target;
      shared.animation = null;
      animation.callback?.(true);
    },
  };
}

test("left header swipe and right-edge left swipe go back while message left swipes stay available", () => {
  const view = harness();
  const header = view.swipe.headerGesture;
  header.handlers.onStart();
  header.handlers.onUpdate({ translationX: -160 });
  assert.equal(view.offset.value, -160);
  header.handlers.onEnd({ translationX: -160, velocityX: 0 }, true);
  assert.equal(view.backs(), 0, "the previous route must remain underneath until the slide finishes");
  assert.deepEqual(view.options.at(-1), { animation: "none" });
  assert.equal(view.keyboardDismissals(), 1);
  view.finishAnimation();
  assert.equal(view.backs(), 1);
  assert.equal(view.offset.value, -400);
  const body = harness();
  const [right, leftEdge] = body.swipe.bodyGesture;
  assert.equal(right.settings.failOffsetX, -12);
  let failed = false;
  leftEdge.handlers.onTouchesDown({ allTouches: [{ absoluteX: 200 }] }, { fail: () => (failed = true) });
  assert.equal(failed, true);
  failed = false;
  leftEdge.handlers.onTouchesDown({ allTouches: [{ absoluteX: 390 }] }, { fail: () => (failed = true) });
  assert.equal(failed, false);
  leftEdge.handlers.onStart();
  leftEdge.handlers.onUpdate({ translationX: -45 });
  leftEdge.handlers.onEnd({ translationX: -45, velocityX: -900 }, true);
  body.finishAnimation();
  assert.equal(body.backs(), 1);
});

test("cancelled gestures and leaving/reopening the screen restore its horizontal position", () => {
  const view = harness();
  const header = view.swipe.headerGesture;
  header.handlers.onStart();
  header.handlers.onUpdate({ translationX: 170 });
  view.swipe.bodyGesture[0].handlers.onFinalize({}, false);
  assert.equal(view.offset.value, 170, "a losing gesture cannot reset the active pan");
  header.handlers.onFinalize({ translationX: 170 }, false);
  view.finishAnimation();
  assert.equal(view.offset.value, 0);
  assert.equal(view.backs(), 0);
  assert.deepEqual(view.options.at(-1), { animation: "slide_from_right" });
  header.handlers.onStart();
  header.handlers.onUpdate({ translationX: -170 });
  header.handlers.onFinalize({ translationX: -170 }, false);
  view.finishAnimation();
  assert.equal(view.offset.value, 0);
  header.handlers.onStart();
  header.handlers.onUpdate({ translationX: 170 });
  view.blur();
  assert.equal(view.offset.value, 170, "blur must not flash the departing screen back into view");
  view.offset.value = 400;
  view.focus();
  assert.equal(view.offset.value, 0);
});

test("the left edge uses the same interactive route transition as the rest of the screen", () => {
  const view = harness();
  const right = view.swipe.bodyGesture[0];
  right.handlers.onStart({ absoluteX: 10 });
  right.handlers.onUpdate({ translationX: 170 });
  right.handlers.onEnd({ translationX: 170, velocityX: 900 }, true);
  assert.equal(view.offset.value, 170);
  assert.equal(view.backs(), 0);
  view.finishAnimation();
  assert.equal(view.offset.value, 400);
  assert.equal(view.backs(), 1);
  view.blur();
  assert.equal(view.offset.value, 400);
});

test("short drags spring back and a screen losing focus cancels a pending back action", () => {
  const view = harness();
  const header = view.swipe.headerGesture;
  header.handlers.onStart();
  header.handlers.onUpdate({ translationX: 30 });
  header.handlers.onEnd({ translationX: 30, velocityX: 0 }, true);
  view.finishAnimation();
  assert.equal(view.offset.value, 0);
  assert.equal(view.backs(), 0);
  assert.deepEqual(view.options.at(-1), { animation: "slide_from_right" });
  header.handlers.onStart();
  header.handlers.onUpdate({ translationX: -170 });
  header.handlers.onEnd({ translationX: -170, velocityX: 0 }, true);
  view.blur();
  view.finishAnimation();
  assert.equal(view.backs(), 0);
});

test("video edge pans leave the middle available for native playback controls", () => {
  const view = harness();
  const [leftEdge, rightEdge] = view.swipe.edgeGesture;
  for (const [gesture, x, shouldFail] of [
    [leftEdge, 10, false],
    [leftEdge, 200, true],
    [rightEdge, 390, false],
    [rightEdge, 200, true],
  ]) {
    let failed = false;
    gesture.handlers.onTouchesDown({ allTouches: [{ absoluteX: x }] }, { fail: () => (failed = true) });
    assert.equal(failed, shouldFail);
  }
});

test("interactive routes retain the live destination and leave their native container transparent", () => {
  assert.equal(swipeBackScreenOptions.presentation, "transparentModal");
  assert.equal(swipeBackScreenOptions.contentStyle.backgroundColor, "transparent");
  assert.equal(swipeBackScreenOptions.gestureEnabled, false, "one gesture owns both platform edges");
  assert.equal(swipeBackScreenOptions.freezeOnBlur, false);
});

test("conversation back follows the revealed history entry and only falls back to a list without history", () => {
  const actions = [];
  const navigation = {
    canGoBack: () => true,
    goBack: () => actions.push("history"),
    navigate: (...args) => actions.push(args),
  };
  const selectServer = (serverId) => actions.push({ serverId });
  backFromChannel(navigation, 7, selectServer);
  assert.deepEqual(actions, ["history"]);
  navigation.canGoBack = () => false;
  backFromChannel(navigation, 7, selectServer);
  backFromChannel(navigation, null, selectServer);
  assert.deepEqual(actions, [
    "history",
    { serverId: 7 },
    ["Main", { screen: "Server" }],
    ["Main", { screen: "Friends" }],
  ]);
});
