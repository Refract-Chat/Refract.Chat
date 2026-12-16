import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { shouldDismissSheet } from "../src/lib/sheetGesture.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/components/Sheet.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const evaluate = runInThisContext(
  `(function(require, exports, requestAnimationFrame, cancelAnimationFrame) { ${outputText}\n})`,
  { filename: source.pathname },
);
const style = (value) => Object.assign({}, ...(Array.isArray(value) ? value.flat(Infinity) : [value]).filter(Boolean));

function components(overrides = {}, frame = () => 1) {
  class Value {
    constructor(value) {
      this.value = value;
    }
    setValue(value) {
      this.value = value;
    }
    stopAnimation() {}
    interpolate(options) {
      return options;
    }
  }
  const react = {
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, () => {}],
    useCallback: (callback) => callback,
    useMemo: (callback) => callback(),
    useEffect() {},
    useLayoutEffect() {},
  };
  const modules = {
    react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "react-native": {
      Animated: {
        Value,
        View: "AnimatedView",
        ScrollView: "AnimatedScrollView",
        event: () => () => {},
        spring: () => ({ start() {} }),
      },
      KeyboardAvoidingView: "KeyboardAvoidingView",
      Modal: "Modal",
      Platform: { OS: "ios" },
      Pressable: "Pressable",
      StyleSheet: { absoluteFill: {} },
      View: "View",
      useWindowDimensions: () => ({ height: 800, width: 400 }),
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) },
    "react-native-gesture-handler": {},
    "react-native-reanimated": {},
    "react-native-worklets": {},
    "../contexts/ThemeContext": { makeStyles: (create) => () => create({}, { label: {} }) },
    "../lib/sheetGesture": { shouldDismissSheet },
    "../theme": { alpha: () => "", radius: {} },
    "./Text": { Text: "Text" },
    ...overrides,
  };
  const exports = {};
  evaluate(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    frame,
    () => {},
  );
  return exports;
}

test("bounded picker scrolling grows both native containers instead of inheriting content-sized flexGrow zero", () => {
  const { SheetScrollView } = components();
  const body = SheetScrollView({ fill: true, children: "Map and controls" });
  const scroll = body.props.children[0];
  assert.equal(scroll.type, "AnimatedScrollView");
  assert.equal(style(body.props.style).flexGrow, 1);
  assert.equal(style(scroll.props.style).flexGrow, 1);
  assert.equal(style(body.props.style).flexBasis, 0);
  assert.equal(style(scroll.props.style).flexBasis, 0);
  assert.equal(style(body.props.style).minHeight, 0);
  assert.equal(style(scroll.props.style).minHeight, 0);
  assert.equal(scroll.props.children, "Map and controls");
});

test("ordinary sheet menus keep content-sized scrolling unless filling was requested", () => {
  const { SheetScrollView } = components();
  const menu = SheetScrollView({ children: "Menu options", keyboardShouldPersistTaps: "handled" });
  const scroll = menu.props.children[0];
  assert.equal(style(menu.props.style).flexGrow, 0);
  assert.equal(style(scroll.props.style).flexGrow, 0);
  assert.equal(scroll.props.keyboardShouldPersistTaps, "handled");
});

function sheet(t, platform = "ios", initiallyVisible = true) {
  let exports;
  let closes = 0;
  let dismissed = 0;
  let props = {
    visible: initiallyVisible,
    onClose: () => closes++,
    onDismiss: () => dismissed++,
    title: "Add friends",
    children: "Content",
  };
  const renderer = createHookRenderer(() => exports.Sheet(props));
  const react = renderer.react;
  react.useLayoutEffect = react.useEffect;
  react.useMemo = (fn, deps) => react.useCallback(fn, deps)();
  const animations = [];
  const scheduled = [];
  const frames = [];
  const shared = [];
  function pan() {
    const gesture = { settings: {}, handlers: {} };
    for (const name of ["enabled", "maxPointers", "activeOffsetY", "failOffsetY", "failOffsetX"]) {
      gesture[name] = (value) => {
        gesture.settings[name] = value;
        return gesture;
      };
    }
    for (const name of ["onBegin", "onUpdate", "onEnd", "onFinalize"]) {
      gesture[name] = (callback) => {
        gesture.handlers[name] = callback;
        return gesture;
      };
    }
    return gesture;
  }
  exports = components(
    {
      react,
      "react-native": {
        Modal: "Modal",
        View: "View",
        Pressable: "Pressable",
        KeyboardAvoidingView: "KeyboardAvoidingView",
        Platform: { OS: platform },
        StyleSheet: { absoluteFill: {} },
        useWindowDimensions: () => ({ width: 400, height: 800 }),
      },
      "react-native-gesture-handler": {
        Gesture: { Pan: pan },
        GestureDetector: "Detector",
        GestureHandlerRootView: "GestureRoot",
      },
      "react-native-reanimated": {
        default: { View: "Panel" },
        __esModule: true,
        cancelAnimation() {},
        useSharedValue: (initial) => {
          const value = react.useRef({ value: initial }).current;
          if (!shared.includes(value)) shared.push(value);
          return value;
        },
        useAnimatedStyle: (callback) => callback,
        withSpring: (value) => value,
        withTiming: (value, _config, callback) => {
          if (callback) animations.push(callback);
          return value;
        },
      },
      "react-native-worklets": { scheduleOnRN: (fn, ...args) => scheduled.push(() => fn(...args)) },
    },
    (callback) => frames.push(callback),
  );
  function nodes(node) {
    return !node || typeof node !== "object" ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
  }
  const find = (type) => nodes(renderer.tree).find((node) => node.type === type);
  renderer.flush();
  if (initiallyVisible) renderer.tree.props.onShow();
  // The second Panel is the actual sheet; the first is the stationary scrim.
  const panel = () => nodes(renderer.tree).filter((node) => node.type === "Panel")[1];
  panel().props.onLayout({ nativeEvent: { layout: { height: 400 } } });
  t.after(() => renderer.unmount());
  return {
    get modal() {
      return renderer.tree;
    },
    get panel() {
      return panel();
    },
    get header() {
      return find("Detector").props.children;
    },
    get offset() {
      return shared[0].value;
    },
    get opacity() {
      return shared[1].value;
    },
    closes: () => closes,
    dismissed: () => dismissed,
    update(patch) {
      props = { ...props, ...patch };
      renderer.flush();
    },
    show() {
      renderer.tree.props.onShow();
    },
    gesture(name, event = {}, success = true) {
      find("Detector").props.gesture.handlers[name](event, success);
    },
    finishAnimation() {
      assert.ok(animations.length);
      animations.shift()(true);
    },
    runRN(flush = true) {
      while (scheduled.length) scheduled.shift()();
      if (flush) renderer.flush();
    },
    runFrames() {
      while (frames.length) frames.shift()();
      renderer.flush();
    },
    nativeDismiss() {
      renderer.tree.props.onDismiss();
      renderer.flush();
    },
    unmount() {
      renderer.unmount();
    },
  };
}

test("the entire header drags the sheet on the UI thread and a short pull springs back", (t) => {
  const view = sheet(t);
  assert.equal(view.modal.props.children.type, "GestureRoot");
  assert.equal(view.modal.props.animationType, "none");
  assert.equal(view.header.props.collapsable, false);
  const [handle, title] = view.header.props.children;
  assert.ok(style(handle.props.style).height >= 44);
  assert.equal(title.props.children, "Add friends");
  view.gesture("onBegin");
  view.gesture("onUpdate", { translationY: 30 });
  assert.equal(view.offset, 30);
  assert.ok(view.opacity < 1 && view.opacity > 0);
  view.gesture("onEnd", { translationY: 30, velocityY: 100 });
  assert.equal(view.offset, 0);
  assert.equal(view.opacity, 1);
  view.runRN();
  assert.equal(view.closes(), 0);
});

test("downward flick velocity is converted to points per millisecond and busy sheets restore their position", (t) => {
  const view = sheet(t);
  view.gesture("onBegin");
  view.gesture("onUpdate", { translationY: 24 });
  view.gesture("onEnd", { translationY: 24, velocityY: 200 });
  view.runRN();
  assert.equal(view.closes(), 0, "a slow short pull must not be treated as a 200pt/ms flick");
  view.gesture("onBegin");
  view.gesture("onUpdate", { translationY: 24 });
  view.gesture("onEnd", { translationY: 24, velocityY: 900 });
  view.runRN();
  assert.equal(view.closes(), 1);
  view.runFrames();
  assert.equal(view.offset, 0, "an onClose handler may decline while busy");
});

test("cancelled pulls restore the sheet, while cancellation during exit cannot spring it back onscreen", (t) => {
  const view = sheet(t);
  view.gesture("onBegin");
  view.gesture("onUpdate", { translationY: 80 });
  view.gesture("onFinalize", {}, false);
  assert.equal(view.offset, 0);
  view.update({ visible: false });
  assert.equal(view.offset, 434, "exit covers the measured panel and bottom inset");
  view.gesture("onBegin");
  view.gesture("onUpdate", { translationY: 80 });
  view.gesture("onFinalize", {}, false);
  assert.equal(view.offset, 434);
});

test("opening from hidden waits for native presentation, and a close before onShow cannot restart entrance", (t) => {
  const view = sheet(t, "ios", false);
  assert.equal(view.modal.props.visible, false);
  view.update({ visible: true });
  assert.equal(view.modal.props.visible, true);
  assert.equal(view.offset, 800);
  view.update({ visible: false });
  view.show();
  assert.equal(view.offset, 434);
  view.finishAnimation();
  view.runRN();
  assert.equal(view.modal.props.visible, false);
});

test("a deliberate drag calls the latest close callback, and the scrim stays fixed", (t) => {
  const view = sheet(t);
  let latestCalls = 0;
  view.update({ onClose: () => latestCalls++ });
  view.gesture("onBegin");
  view.gesture("onUpdate", { translationY: 120 });
  const scrim = view.modal.props.children.props.children[0];
  assert.equal(style(scrim.props.style).transform, undefined);
  view.gesture("onEnd", { translationY: 120, velocityY: 0 });
  view.runRN();
  assert.equal(latestCalls, 1);
  assert.equal(view.closes(), 0);
});

test("iOS retains content until its exit and waits for native Modal dismissal before opening another presentation", (t) => {
  const view = sheet(t);
  view.update({ visible: false, children: null, title: "Changed after selection cleared" });
  assert.equal(view.modal.props.visible, true);
  assert.equal(view.panel.props.children[1], "Content");
  assert.equal(view.header.props.children[1].props.children, "Add friends");
  assert.equal(view.panel.props.pointerEvents, "none");
  assert.equal(view.dismissed(), 0);
  view.finishAnimation();
  view.runRN();
  assert.equal(view.modal.props.visible, false);
  assert.equal(view.dismissed(), 0);
  view.nativeDismiss();
  assert.equal(view.dismissed(), 1);
  view.nativeDismiss();
  assert.equal(view.dismissed(), 1);
});

test("a stale exit completion cannot hide a reopened sheet, including a second close", (t) => {
  const view = sheet(t);
  view.update({ visible: false });
  view.finishAnimation();
  view.update({ visible: true, children: "Reopened" });
  assert.equal(view.offset, 0);
  view.update({ visible: false });
  view.runRN();
  assert.equal(view.modal.props.visible, true, "the queued completion belongs to the first close");
  view.finishAnimation();
  view.runRN();
  assert.equal(view.modal.props.visible, false);
});

test("iOS queues a reopen after hiding until native dismissal has actually completed", (t) => {
  const view = sheet(t);
  view.update({ visible: false });
  view.finishAnimation();
  view.runRN();
  assert.equal(view.modal.props.visible, false);
  view.update({ visible: true, children: "New presentation" });
  assert.equal(view.modal.props.visible, false, "UIKit is still dismissing the previous controller");
  view.nativeDismiss();
  assert.equal(view.modal.props.visible, true);
  assert.equal(view.dismissed(), 0, "the old dismissal must not trigger a queued action after reopening");
  view.panel.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
  view.show();
  assert.equal(view.offset, 0);
  assert.equal(view.panel.props.children[1], "New presentation");
});

test("Android completes dismissal after the hidden modal state commits", (t) => {
  const view = sheet(t, "android");
  view.update({ visible: false });
  assert.equal(view.dismissed(), 0);
  view.finishAnimation();
  view.runRN();
  assert.equal(view.modal.props.visible, false);
  assert.equal(view.dismissed(), 1);
  view.nativeDismiss();
  assert.equal(view.dismissed(), 1);
});

test("queued exit callbacks cannot dismiss or update an unmounted presentation", (t) => {
  const view = sheet(t);
  view.update({ visible: false });
  view.finishAnimation();
  view.unmount();
  // The queued callback checks the mount before touching state.
  assert.doesNotThrow(() => view.runRN(false));
  assert.equal(view.dismissed(), 0);
});
