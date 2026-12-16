import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

function component(relative, name, dependencies, initialProps) {
  const hooks = [];
  const effects = [];
  let pendingEffects = [];
  let index = 0;
  let dirty = false;
  let props = initialProps;
  const react = {
    __esModule: true,
    default: { createElement: (type, input, ...children) => ({ type, props: { ...input, children } }) },
    useState: (initial) => {
      const slot = index++;
      if (!(slot in hooks)) hooks[slot] = typeof initial === "function" ? initial() : initial;
      return [
        hooks[slot],
        (next) => {
          const value = typeof next === "function" ? next(hooks[slot]) : next;
          if (value !== hooks[slot]) {
            hooks[slot] = value;
            dirty = true;
          }
        },
      ];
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
  };
  const source = new URL(relative, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  const modules = { react, ...dependencies };
  runInThisContext(`(function(require, exports) { ${outputText}\n})`)((dependency) => {
    assert.ok(dependency in modules, `Unexpected dependency: ${dependency}`);
    return modules[dependency];
  }, exports);
  return {
    render(changes = {}) {
      props = { ...props, ...changes };
      let tree;
      do {
        dirty = false;
        index = 0;
        tree = exports[name](props);
        for (const effect of pendingEffects.splice(0)) effect();
      } while (dirty);
      return tree;
    },
    unmount() {
      for (const effect of effects) effect?.cleanup?.();
    },
  };
}

function find(node, type) {
  if (!node || typeof node !== "object") return;
  if (node.type === type) return node;
  for (const child of node.props?.children ?? []) {
    const match = find(child, type);
    if (match) return match;
  }
}

function gate(t, { channel = { id: 10, name: "adults", isNsfw: true }, load, refresh: refreshData } = {}) {
  const preferences = {};
  const session = { user: { id: 1 } };
  const channels = new Map(channel ? [[channel.id, channel]] : []);
  const children = { type: "ConversationHooks", props: {} };
  const loadServerChannels = t.mock.fn(load ?? (async () => {}));
  const refresh = t.mock.fn(refreshData ?? (async () => {}));
  const onBack = t.mock.fn();
  const create = () =>
    component(
      "../src/components/NsfwChannelGate.tsx",
      "NsfwChannelGate",
      {
        "react-native": { ActivityIndicator: "Spinner", View: "View" },
        "../contexts/DataContext": {
          useData: () => ({ findChannel: (id) => channels.get(id), loadServerChannels, refresh }),
        },
        "../contexts/PreferencesContext": { usePreferences: () => ({ preferences }) },
        "../contexts/SessionContext": { useSession: () => session },
        "./Button": { Button: "Button" },
        "./NsfwChannelWarning": { NsfwChannelWarning: "Warning" },
        "./Screen": { Screen: "Screen" },
        "./ScreenHeader": { ScreenHeader: "Header" },
      },
      { channelId: 10, serverId: 2, onBack, children },
    );
  return { preferences, session, channels, children, loadServerChannels, refresh, onBack, create };
}

test("NSFW channel content stays unmounted until accepted and unchecked consent lasts only this visit", (t) => {
  const state = gate(t);
  let view = state.create();
  let tree = view.render();
  assert.equal(find(tree, "ConversationHooks"), undefined);
  assert.equal(find(tree, "Header").props.title, "18+ channel");
  find(tree, "Header").props.onBack();
  assert.equal(state.onBack.mock.callCount(), 1);
  find(tree, "Warning").props.onAccept();
  assert.equal(view.render(), state.children);
  assert.deepEqual(state.preferences, {});
  assert.equal(view.render(), state.children, "an ordinary rerender within the visit must preserve consent");
  view.unmount();
  view = state.create();
  tree = view.render();
  assert.ok(find(tree, "Warning"), "reopening from the channel list must ask again");
  assert.equal(find(tree, "ConversationHooks"), undefined);
});

test("always show bypasses future gates and disabling it discards earlier one-visit consent", (t) => {
  const state = gate(t);
  const view = state.create();
  find(view.render(), "Warning").props.onAccept();
  assert.equal(view.render(), state.children);
  state.preferences.alwaysShowNsfwChannels = true;
  assert.equal(view.render(), state.children);
  const reopened = state.create();
  assert.equal(reopened.render(), state.children);
  state.preferences.alwaysShowNsfwChannels = false;
  assert.ok(find(view.render(), "Warning"));
  assert.ok(find(reopened.render(), "Warning"));
});

test("consent for one channel/account never grants access to another", (t) => {
  const state = gate(t);
  const view = state.create();
  find(view.render(), "Warning").props.onAccept();
  assert.equal(view.render(), state.children);
  state.session.user = { id: 3 };
  assert.ok(find(view.render(), "Warning"));
  state.channels.set(11, { id: 11, isNsfw: true });
  assert.ok(find(view.render({ channelId: 11 }), "Warning"));
});

test("server channel metadata is loaded through DataContext before message or voice children mount", async (t) => {
  let finish;
  const loaded = new Promise((resolve) => (finish = resolve));
  const state = gate(t, { channel: null, load: () => loaded });
  const view = state.create();
  const tree = view.render();
  assert.ok(find(tree, "Spinner"));
  assert.equal(find(tree, "ConversationHooks"), undefined);
  assert.deepEqual(state.loadServerChannels.mock.calls[0].arguments, [2]);
  state.channels.set(10, { id: 10, name: "adults", isNsfw: true });
  finish();
  await new Promise(setImmediate);
  assert.ok(find(view.render(), "Warning"));
  const safe = gate(t, { channel: { id: 10, isNsfw: false } });
  assert.equal(safe.create().render(), safe.children);
});

test("a missing channel offers retry without mounting its content", async (t) => {
  const state = gate(t, { channel: null });
  const view = state.create();
  view.render();
  await new Promise(setImmediate);
  const tree = view.render();
  assert.equal(find(tree, "ConversationHooks"), undefined);
  assert.equal(find(tree, "Button").props.title, "Retry loading channel");
  find(tree, "Button").props.onPress();
  view.render();
  assert.equal(state.loadServerChannels.mock.callCount(), 2);
});

test("unknown voice channels refresh DataContext and stay blocked until metadata is available", async (t) => {
  const state = gate(t, { channel: null });
  const view = state.create();
  let tree = view.render({ serverId: null, requireChannel: true });
  assert.ok(find(tree, "Spinner"));
  assert.equal(find(tree, "ConversationHooks"), undefined);
  assert.equal(state.refresh.mock.callCount(), 1);
  assert.equal(state.loadServerChannels.mock.callCount(), 0);
  await new Promise(setImmediate);
  state.preferences.alwaysShowNsfwChannels = true;
  tree = view.render();
  assert.ok(find(tree, "Button"), "always show cannot bypass missing channel metadata");
  assert.equal(find(tree, "ConversationHooks"), undefined);
  state.channels.set(10, { id: 10, name: "voice", isNsfw: true });
  state.preferences.alwaysShowNsfwChannels = false;
  assert.ok(find(view.render(), "Warning"));
});

test("matching temporary call metadata receives the NSFW warning while mismatched fallback is ignored", async (t) => {
  const state = gate(t, { channel: null });
  const view = state.create();
  const tree = view.render({
    serverId: null,
    requireChannel: true,
    fallbackChannel: { id: 10, name: "temporary", isNsfw: true },
  });
  assert.ok(find(tree, "Warning"));
  assert.equal(find(tree, "ConversationHooks"), undefined);
  assert.equal(state.refresh.mock.callCount(), 0);
  find(tree, "Warning").props.onAccept();
  assert.equal(view.render(), state.children);

  const mismatch = state.create();
  const hidden = mismatch.render({
    serverId: null,
    requireChannel: true,
    fallbackChannel: { id: 11, name: "other", isNsfw: false },
  });
  assert.equal(find(hidden, "ConversationHooks"), undefined);
  assert.ok(find(hidden, "Spinner"));
  assert.equal(state.refresh.mock.callCount(), 1);
  await new Promise(setImmediate);
  assert.ok(find(mismatch.render(), "Button"));
});

test("shared channel metadata takes precedence over an older call fallback", (t) => {
  const state = gate(t);
  const tree = state.create().render({
    requireChannel: true,
    fallbackChannel: { id: 10, isNsfw: false },
  });
  assert.ok(find(tree, "Warning"));
  assert.equal(find(tree, "ConversationHooks"), undefined);
});

test("a failed channel refresh remains recoverable without unhandled rejection or exposing content", async (t) => {
  const state = gate(t, {
    channel: null,
    refresh: async () => {
      throw new Error("Offline");
    },
  });
  const view = state.create();
  view.render({ serverId: null, requireChannel: true });
  await new Promise(setImmediate);
  const tree = view.render();
  assert.equal(find(tree, "ConversationHooks"), undefined);
  assert.ok(find(tree, "Button"));
  find(tree, "Button").props.onPress();
  view.render();
  assert.equal(state.refresh.mock.callCount(), 2);
  await new Promise(setImmediate);
});

test("the warning wears the web's glyph in the web's tone, not the accent", () => {
  const view = component(
    "../src/components/NsfwChannelWarning.tsx",
    "NsfwChannelWarning",
    {
      "react-native": { Pressable: "Checkbox", View: "View" },
      "../contexts/PreferencesContext": { usePreferences: () => ({ updatePreferences() {} }) },
      "../contexts/ThemeContext": {
        makeStyles: () => () => ({}),
        useTheme: () => ({ colors: { muted: "muted", accent: "accent", text: "text" } }),
      },
      "./Button": { Button: "Button" },
      "./Icon": { Icon: "Icon" },
      "./Text": { Text: "Text" },
    },
    { onAccept() {} },
  );
  const icon = find(view.render(), "Icon");
  assert.equal(icon.props.name, "shield-alert");
  assert.equal(icon.props.color, "muted");
});

test("text with no colour of its own is drawn in the theme's, as the checkbox's label is", () => {
  let nested = false;
  const text = (props) =>
    component(
      "../src/components/Text.tsx",
      "Text",
      {
        react: {
          __esModule: true,
          default: { createElement: (type, input, ...children) => ({ type, props: { ...input, children } }) },
          createContext: () => ({ Provider: "Provider" }),
          useContext: () => nested,
        },
        "react-native": {
          Text: "NativeText",
          StyleSheet: { flatten: (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean)) },
        },
        "../contexts/ThemeContext": { useTheme: () => ({ colors: { text: "#f3e9c6" } }) },
        "../theme": { fonts: { regular: "regular", medium: "medium", semibold: "semibold", bold: "bold" } },
      },
      props,
    ).render();
  const drawn = (tree) => {
    const node = find(tree, "NativeText") ?? tree;
    return Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
  };
  // a phone's own default is black, whatever the theme
  assert.equal(drawn(text({ children: "Always show 18+ channels" })).color, "#f3e9c6");
  assert.equal(drawn(text({ style: { fontSize: 22 }, children: "♪" })).color, "#f3e9c6");
  assert.equal(drawn(text({ style: [{ fontSize: 13 }, { color: "#ff6467" }], children: "Failed" })).color, "#ff6467");
  assert.equal(drawn(text({ style: { fontWeight: "600" }, children: "Bold" })).fontFamily, "semibold");
  nested = true;
  assert.equal(drawn(text({ children: " you" })).color, undefined, "text inside text keeps its parent's colour");
});

test("warning checkbox saves the account preference only when acceptance is pressed", (t) => {
  for (const remember of [false, true]) {
    const updatePreferences = t.mock.fn();
    const onAccept = t.mock.fn();
    const view = component(
      "../src/components/NsfwChannelWarning.tsx",
      "NsfwChannelWarning",
      {
        "react-native": { Pressable: "Checkbox", View: "View" },
        "../contexts/PreferencesContext": { usePreferences: () => ({ updatePreferences }) },
        "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
        "./Button": { Button: "Button" },
        "./Icon": { Icon: "Icon" },
        "./Text": { Text: "Text" },
      },
      { onAccept },
    );
    let tree = view.render();
    assert.deepEqual(find(tree, "Checkbox").props.accessibilityState, { checked: false });
    assert.equal(onAccept.mock.callCount(), 0);
    if (remember) {
      find(tree, "Checkbox").props.onPress();
      tree = view.render();
      assert.deepEqual(find(tree, "Checkbox").props.accessibilityState, { checked: true });
      assert.equal(updatePreferences.mock.callCount(), 0);
    }
    find(tree, "Button").props.onPress();
    assert.equal(onAccept.mock.callCount(), 1);
    assert.equal(updatePreferences.mock.callCount(), remember ? 1 : 0);
    if (remember) assert.deepEqual(updatePreferences.mock.calls[0].arguments, [{ alwaysShowNsfwChannels: true }]);
  }
});
