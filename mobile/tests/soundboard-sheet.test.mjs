import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...(tree.props?.children ?? []).flatMap(nodes)];
}

function app({
  call = { channel: null },
  soundboard = { canPlay: false, playingSoundId: null },
  // the call's control, in place of the sheet it opens
  button = null,
} = {}) {
  let SheetComponent;
  const requests = [];
  const writes = [];
  const alerts = [];
  const preferences = { entranceSounds: { 2: 81 } };
  let listener;
  const props = button ?? { serverId: 1, visible: true, onClose() {} };
  const renderer = createHookRenderer(() => SheetComponent(props));
  const modules = {
    react: renderer.react,
    "react-native": {
      ActivityIndicator: "ActivityIndicator",
      Alert: { alert: (title, message, buttons) => alerts.push({ title, message, buttons }) },
      Image: "Image",
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      TextInput: "TextInput",
      View: "View",
    },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        soundboard: {
          list: (serverId) => new Promise((resolve, reject) => requests.push({ serverId, resolve, reject })),
        },
      },
    },
    "../contexts/CallContext": { useCall: () => call },
    "../contexts/PreferencesContext": {
      usePreferences: () => ({
        preferences,
        updatePreferences(changes, options) {
          writes.push({ changes, options });
          Object.assign(preferences, changes);
        },
      }),
    },
    "../contexts/SocketContext": { useSocket: () => ({ socket }) },
    "../contexts/SoundboardContext": { useSoundboard: () => soundboard },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../hooks/useCustomEmoji": { useCustomEmoji: () => ({ byId: new Map() }) },
    "../theme": { radius: {} },
    "./Button": { Button: "Button" },
    "./MediaImage": { MediaImage: "MediaImage" },
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet" },
    "./Text": { Text: "Text" },
  };
  const socket = {
    on(event, callback) {
      assert.equal(event, sdk.SocketEventType.SOUNDBOARD_UPDATED);
      listener = callback;
      return () => {
        listener = undefined;
      };
    },
  };
  const source = readFileSync(new URL("../src/components/SoundboardSheet.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(`${source}\nexport { SoundboardSheet };`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const module = { exports: {} };
  runInThisContext(`(function(require,module,exports){${code}\n})`)(
    (name) => {
      if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
      return modules[name];
    },
    module,
    module.exports,
  );
  SheetComponent = button ? module.exports.SoundboardButton : module.exports.SoundboardSheet;
  renderer.flush();
  return {
    requests,
    writes,
    preferences,
    update(sounds, serverId = 1, categories = []) {
      listener({ serverId, sounds, categories });
      renderer.flush();
    },
    sheet: () => renderer.tree,
    /** Hold a sound, then answer with the named button, as the system's prompt would. */
    hold(label, answer) {
      nodes(renderer.tree)
        .find((node) => node.props.accessibilityLabel === label)
        .props.onLongPress();
      const prompt = alerts.at(-1);
      prompt.buttons.find((button) => button.text === answer).onPress?.();
      renderer.flush();
      return prompt;
    },
    setVisible(visible) {
      props.visible = visible;
      renderer.flush();
    },
    render: () => renderer.flush(),
    find: (label) =>
      nodes(renderer.tree).find((node) => node.props.accessibilityLabel === label || node.props.title === label),
    close: () => renderer.unmount(),
  };
}

const sound = (name) => ({ id: 81, serverId: 1, name, emoji: null, url: "https://remote.example/chime.wav" });

test("a host soundboard update wins over an older list, and holding a sound sets or removes the entrance", async () => {
  const client = app();
  assert.equal(client.requests[0].serverId, 1);
  client.update([sound("New chime")]);
  client.requests[0].resolve({ sounds: [sound("Old chime")] });
  await tick();
  client.render();
  assert.equal(client.find("Play Old chime"), undefined);
  assert.equal(client.find("Play New chime").props.accessibilityState.disabled, true);
  assert.equal(client.find("Your entrance sound"), undefined, "another server's entrance marks nothing here");
  assert.equal(client.find("Use New chime as entrance sound"), undefined, "no entrance button sits beside each sound");

  const offered = client.hold("Play New chime", "Cancel");
  assert.equal(offered.title, "New chime");
  assert.deepEqual(
    offered.buttons.map((button) => button.text),
    ["Set as entrance sound", "Cancel"],
  );
  assert.deepEqual(client.writes, [], "cancelling changes nothing");

  client.hold("Play New chime", "Set as entrance sound");
  assert.deepEqual(client.writes, [{ changes: { entranceSounds: { 1: 81, 2: 81 } }, options: { immediate: true } }]);
  assert.ok(client.find("Your entrance sound"), "the door marks the chosen sound");

  const chosen = client.hold("Play New chime", "Cancel");
  assert.deepEqual(
    chosen.buttons.map((button) => button.text),
    ["Remove as entrance sound", "Cancel"],
  );
  assert.ok(client.find("Your entrance sound"));
  client.hold("Play New chime", "Remove as entrance sound");
  assert.deepEqual(client.preferences.entranceSounds, { 2: 81 });
  assert.equal(client.find("Your entrance sound"), undefined);
  client.close();
});

test("failed soundboard loading can be retried without closing the sheet", async () => {
  const client = app();
  client.requests[0].reject(new Error("Host unavailable"));
  await tick();
  client.render();
  client.find("Retry loading sounds").props.onPress();
  client.render();
  assert.equal(client.requests.length, 2);
  client.requests[1].resolve({ sounds: [sound("Chime")] });
  await tick();
  client.render();
  assert.ok(client.find("Play Chime"));
  assert.equal(client.find("Retry loading sounds"), undefined);
  client.update([], 2);
  assert.ok(client.find("Play Chime"), "another server's event does not replace these sounds");
  client.close();
});

test("opening the soundboard leaves the keyboard down, and reopening clears the last search", () => {
  const client = app();
  const input = client.find("Search sounds");
  assert.ok(!input.props.autoFocus, "the search box does not take focus as the sheet opens");
  assert.equal(client.sheet().props.onShow, undefined, "nor once the sheet has slid up");
  input.props.onChangeText("airhorn");
  client.render();
  assert.equal(client.find("Search sounds").props.value, "airhorn");
  client.setVisible(false);
  client.setVisible(true);
  assert.equal(client.find("Search sounds").props.value, "");
  client.close();
});

test("the volume controls and the separate entrance and stop buttons are gone from the sheet", () => {
  const client = app();
  client.update([sound("Chime")]);
  for (const label of [
    "Lower soundboard volume",
    "Raise soundboard volume",
    "Reset soundboard volume",
    "Clear entrance sound",
    "Stop sound",
  ]) {
    assert.equal(client.find(label), undefined, label);
  }
  client.close();
});

test("the soundboard is drawn by the call's controls as one of theirs, only while in a call in that server", () => {
  const drawn = [];
  const call = { channelId: 9, channel: { serverId: 1 } };
  const soundboard = { canPlay: false, playingSoundId: null };
  const client = app({
    call,
    soundboard,
    button: {
      serverId: 1,
      children: (control) => {
        drawn.push(control);
        return { type: "Control", props: {} };
      },
    },
  });
  const [control, sheet] = client.sheet().props.children;
  assert.equal(control.type, "Control", "the button is whatever the controls draw, not one of the sheet's own");
  assert.equal(sheet.props.visible, false);
  assert.equal(drawn.at(-1).canPlay, false, "the control can show that sounds can't be played yet");
  drawn.at(-1).open();
  client.render();
  assert.equal(client.sheet().props.children[1].props.visible, true);
  soundboard.canPlay = true;
  client.render();
  assert.equal(drawn.at(-1).canPlay, true);

  // another server's call, then no call at all: nothing to draw, and the sheet goes with it
  call.channel = { serverId: 2 };
  client.render();
  assert.equal(client.sheet(), null);
  call.channel = { serverId: 1 };
  client.render();
  assert.equal(client.sheet().props.children[1].props.visible, false, "it does not come back open");
  call.channelId = null;
  client.render();
  assert.equal(client.sheet(), null);
  client.close();
});

test("a sound with no emoji shows the web's stand-in for one", () => {
  const client = app();
  client.update([sound("Chime"), { ...sound("Horn"), id: 82, emoji: "📯" }]);
  const marks = (label) =>
    nodes(client.find(label))
      .filter((node) => node.type === "Text")
      .map((node) => node.props.children.flat().join(""));
  assert.deepEqual(marks("Play Chime"), ["🔊", "Chime"]);
  assert.deepEqual(marks("Play Horn"), ["📯", "Horn"]);
  client.close();
});

test("a playing sound's own row stops it, and a sound that can't be played still takes a hold", async () => {
  const played = [];
  let stopped = 0;
  const soundboard = {
    canPlay: true,
    playingSoundId: null,
    play: async (clip) => played.push(clip.name),
    stop: async () => stopped++,
  };
  const client = app({ call: { channel: { serverId: 1 } }, soundboard });
  client.update([sound("Chime"), { ...sound("Horn"), id: 82 }]);
  assert.equal(client.find("Play Chime").props.accessibilityState.disabled, false);
  client.find("Play Chime").props.onPress();
  assert.deepEqual(played, ["Chime"]);

  soundboard.playingSoundId = 81;
  client.render();
  assert.equal(client.find("Play Chime"), undefined);
  assert.ok(client.find("Play Horn"), "only the playing sound becomes a stop control");
  const icons = (label) =>
    nodes(client.find(label))
      .filter((node) => node.type === "Icon")
      .map((node) => node.props.name);
  assert.deepEqual(icons("Stop Chime"), ["square"]);
  assert.deepEqual(icons("Play Horn"), ["play"]);
  client.find("Stop Chime").props.onPress();
  assert.equal(stopped, 1);
  assert.deepEqual(played, ["Chime"]);

  // another server's call is playing that id: nothing here is marked as playing, or playable
  const elsewhere = app({ call: { channel: { serverId: 2 } }, soundboard });
  elsewhere.update([sound("Chime")]);
  const row = elsewhere.find("Play Chime");
  assert.equal(row.props.accessibilityState.disabled, true);
  row.props.onPress();
  assert.deepEqual(played, ["Chime"]);
  assert.equal(elsewhere.hold("Play Chime", "Set as entrance sound").title, "Chime");
  assert.deepEqual(elsewhere.preferences.entranceSounds, { 1: 81, 2: 81 });
  elsewhere.close();
  client.close();
});

test("search reveals matching collapsed categories and keeps the entrance mark", () => {
  const client = app();
  const airhorn = { ...sound("Airhorn"), categoryId: 7 };
  const welcome = { ...sound("Welcome"), id: 82, categoryId: 8 };
  client.update([airhorn, welcome], 1, [
    { id: 7, name: "Reactions" },
    { id: 8, name: "Entrances" },
  ]);
  client.find("Reactions category").props.onPress();
  client.render();
  assert.equal(client.find("Play Airhorn"), undefined);
  assert.ok(client.find("Play Welcome"));
  client.find("Search sounds").props.onChangeText(" REACTions ");
  client.render();
  assert.ok(client.find("Play Airhorn"));
  assert.equal(client.find("Play Welcome"), undefined);
  client.hold("Play Airhorn", "Set as entrance sound");
  assert.ok(client.find("Your entrance sound"));
  client.find("Search sounds").props.onChangeText("airh");
  client.render();
  assert.ok(client.find("Play Airhorn"));
  assert.ok(client.find("Your entrance sound"));
  client.find("Search sounds").props.onChangeText("missing");
  client.render();
  assert.equal(client.find("Play Airhorn"), undefined);
  client.find("Clear sound search").props.onPress();
  client.render();
  assert.equal(client.find("Play Airhorn"), undefined, "clearing the query restores the collapsed category");
  client.update([{ ...airhorn, categoryId: null }]);
  assert.ok(client.find("Uncategorized category"));
  assert.ok(client.find("Play Airhorn"), "deleting the category keeps its sounds reachable");
  client.close();
});
