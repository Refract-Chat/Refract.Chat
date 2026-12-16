import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { gifMediaUrl } from "@refract-chat/sdk";

const GIF = { provider: "klipy", path: "a.webp", width: 400, height: 200 };

// Native image commands are mocked; state and effects survive each render so
// loading, preference changes and app backgrounding exercise the real component.
function gifHarness({ preferences = {}, origins } = {}) {
  const hooks = [];
  const effects = [];
  const pendingEffects = [];
  const playback = [];
  const listeners = new Set();
  let index = 0;
  let element;
  let component;
  let props;
  const image = {
    startAnimating: async () => playback.push("start"),
    stopAnimating: async () => playback.push("stop"),
  };
  const createElement = (type, input, ...children) => {
    const props = { ...input, children };
    if (type === "ExpoImage" && props.ref) props.ref.current = image;
    return { type, props };
  };
  const dependencies = {
    react: {
      __esModule: true,
      default: { createElement },
      useState: (initial) => {
        const slot = index++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [hooks[slot], (next) => (hooks[slot] = typeof next === "function" ? next(hooks[slot]) : next)];
      },
      useRef: (initial) => {
        const slot = index++;
        return (hooks[slot] ??= { current: initial });
      },
      useEffect: (effect, deps) => {
        const slot = index++;
        const prior = effects[slot];
        if (!prior || deps.some((value, i) => value !== prior.deps[i])) {
          pendingEffects.push(() => {
            prior?.cleanup?.();
            effects[slot] = { deps, cleanup: effect() };
          });
        }
      },
    },
    "react-native": {
      ActivityIndicator: "Spinner",
      Pressable: "Pressable",
      View: "View",
      StyleSheet: { absoluteFill: {} },
      AppState: {
        currentState: "active",
        addEventListener: (_name, listener) => {
          listeners.add(listener);
          return { remove: () => listeners.delete(listener) };
        },
      },
    },
    "expo-image": { Image: "ExpoImage" },
    "@refract-chat/sdk": { gifMediaUrl },
    "../contexts/SessionContext": { useSession: () => ({ instance: { gifs: { origins } } }) },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences }) },
    "../contexts/ThemeContext": {
      makeStyles: () => () => ({}),
      useTheme: () => ({ colors: {} }),
    },
    "../theme": { radius: {}, alpha: () => "" },
    "./Text": { Text: "Text" },
  };
  const source = new URL("../src/components/MessageGif.tsx", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in dependencies, `Unexpected native dependency: ${name}`);
    return dependencies[name];
  }, exports);
  function render() {
    index = 0;
    element = component(props);
    for (const effect of pendingEffects.splice(0)) effect();
    return element;
  }
  return {
    playback,
    preferences,
    listeners,
    mount(gif = GIF, onLongPress) {
      element = exports.MessageGif({ gif, onLongPress });
      if (typeof element.type === "function") {
        component = element.type;
        props = element.props;
        return render();
      }
      return element;
    },
    render,
    image() {
      return element.props.children.find((child) => child?.type === "ExpoImage");
    },
    press() {
      let stopped = false;
      element.props.onPress({ stopPropagation: () => (stopped = true) });
      assert.equal(stopped, true, "the GIF control must not trigger its message's press action");
      return render();
    },
    appState(state) {
      for (const listener of listeners) listener(state);
      return render();
    },
    unmount() {
      for (const effect of effects) effect?.cleanup?.();
    },
  };
}

test("message GIFs load from provider origins, reserve bounded space and keep WebP animation enabled", () => {
  const harness = gifHarness();
  let element = harness.mount();
  assert.equal(element.props.accessibilityLabel, "Loading GIF");
  assert.deepEqual(element.props.style[1], { width: 260, height: 130 });
  let image = harness.image();
  assert.deepEqual(image.props.source, { uri: "https://static.klipy.com/a.webp" });
  assert.equal(image.props.useAppleWebpCodec, false);
  assert.equal(image.props.autoplay, true);
  assert.equal(image.props.cachePolicy, "disk");
  image.props.onLoad();
  element = harness.render();
  assert.equal(element.props.accessibilityLabel, "Pause GIF");
  assert.deepEqual(harness.playback, ["start"]);
  element = harness.press();
  assert.equal(element.props.accessibilityLabel, "Play GIF");
  assert.deepEqual(harness.playback, ["start", "stop"]);
  harness.press();
  assert.deepEqual(harness.playback, ["start", "stop", "start"]);

  const tall = gifHarness();
  element = tall.mount({ ...GIF, width: 100, height: 1000 });
  assert.deepEqual(element.props.style[1], { width: 20, height: 200 });
  const small = gifHarness();
  element = small.mount({ ...GIF, width: 40, height: 30 });
  assert.deepEqual(element.props.style[1], { width: 40, height: 30 });
});

test("GIFs respect autoplay preferences, pause in the background, and remove their listener", () => {
  const harness = gifHarness({ preferences: { autoplayGifs: false } });
  harness.mount();
  assert.equal(harness.image().props.autoplay, false);
  harness.image().props.onLoad();
  harness.render();
  assert.deepEqual(harness.playback, ["stop"]);
  harness.preferences.autoplayGifs = true;
  harness.render();
  assert.deepEqual(harness.playback, ["stop", "start"]);
  harness.appState("background");
  assert.deepEqual(harness.playback, ["stop", "start", "stop"]);
  harness.appState("active");
  assert.deepEqual(harness.playback, ["stop", "start", "stop", "start"]);
  harness.press();
  harness.appState("background");
  harness.appState("active");
  assert.equal(harness.image().props.autoplay, false, "a manually paused GIF stays paused after foregrounding");
  assert.equal(harness.listeners.size, 1);
  harness.unmount();
  assert.equal(harness.listeners.size, 0);
});

test("GIF failures offer a fresh retry and preserve long-press message actions", () => {
  let actions = 0;
  const harness = gifHarness();
  harness.mount(GIF, () => actions++);
  const firstKey = harness.image().props.key;
  harness.image().props.onError();
  let element = harness.render();
  assert.match(element.props.accessibilityLabel, /Tap to retry/);
  assert.equal(harness.image(), undefined);
  element = harness.press();
  assert.equal(element.props.accessibilityLabel, "Loading GIF");
  assert.notEqual(harness.image().props.key, firstKey);
  harness.image().props.onLoad();
  element = harness.render();
  let stopped = false;
  element.props.onLongPress({ stopPropagation: () => (stopped = true) });
  assert.equal(actions, 1);
  assert.equal(stopped, true);
});

test("a gifgooder GIF without a host remains visible as unavailable", () => {
  const missing = gifHarness();
  const element = missing.mount({ ...GIF, provider: "gifgooder", path: "face.webp" });
  assert.equal(element.props.accessibilityLabel, "GIF unavailable");
  assert.equal(missing.listeners.size, 0);
});

test("gifgooder GIFs load directly from the host their token names", () => {
  const harness = gifHarness();
  harness.mount({ ...GIF, provider: "gifgooder", host: "remote-gifs.example.test", path: "reactions/face.webp" });
  assert.deepEqual(harness.image().props.source, {
    uri: "https://remote-gifs.example.test/media-files/reactions/face.webp",
  });
  assert.equal(harness.image().props.useAppleWebpCodec, false);
});
