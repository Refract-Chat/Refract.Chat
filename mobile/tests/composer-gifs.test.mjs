import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";

import { appendDraftGifs, gifProviders } from "../src/lib/gifDraft.ts";
import * as mentionDraft from "../src/lib/mentionDraft.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/components/Composer.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports, setTimeout, clearTimeout) { ${outputText}\n})`, {
  filename: source.pathname,
});

const wave = {
  provider: "klipy",
  id: "wave",
  title: "Wave",
  token: "<gif:klipy/wave.webp:320x200>",
  previewUrl: "https://static.klipy.com/wave.webp",
  width: 320,
  height: 200,
  previewWidth: 160,
  previewHeight: 100,
};
const cheer = {
  ...wave,
  provider: "gifgooder",
  id: "cheer",
  title: "Cheer",
  token: "<gif:gifgooder@gifs.example.test/cheer.webp:200x160>",
  previewUrl: "https://gif.example.test/media-files/cheer.webp",
};

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!node || typeof node !== "object") return [];
  return [node, ...descendants(node.props?.children)];
}

function composer(t, overrides = {}, options = {}) {
  let conversationFocused = true;
  let props = {
    keyboardVisible: false,
    placeholder: "Message",
    canUpload: false,
    replyingTo: null,
    onCancelReply() {},
    editing: null,
    onCancelEdit: t.mock.fn(),
    onSaveEdit: t.mock.fn(async () => null),
    slowModeUntil: null,
    onSend: t.mock.fn(async () => ({ error: null })),
    onTyping: t.mock.fn(),
    onStopTyping: t.mock.fn(),
    ...overrides,
  };
  let Composer;
  const emojiUses = t.mock.fn();
  const renderer = createHookRenderer(() => Composer(props));
  const modules = {
    react: renderer.react,
    "react-native": {
      ActivityIndicator: "ActivityIndicator",
      Image: "Image",
      Keyboard: { dismiss() {} },
      Platform: { OS: options.platform ?? "android" },
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { absoluteFill: {} },
      TextInput: "TextInput",
      useWindowDimensions: () => ({ width: 390, height: 844 }),
      View: "View",
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) },
    "@react-navigation/native": { useIsFocused: () => conversationFocused },
    "expo-clipboard": {
      isPasteButtonAvailable: false,
      ClipboardPasteButton: "ClipboardPasteButton",
      ...options.clipboard,
    },
    "expo-image": { Image: "GifImage" },
    "@refract-chat/sdk": sdk,
    "../contexts/DeviceSettingsContext": { useDeviceSettings: () => ({ settings: {} }) },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences: options.preferences ?? {} }) },
    "../contexts/SessionContext": {
      useSession: () => ({
        instance: { gifs: options.gifs ?? { enabled: true, providers: ["klipy", "gifgooder"] } },
      }),
    },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../hooks/useNativeImagePaste": { useNativeImagePaste: () => () => {} },
    "../hooks/useCacheOwner": { useCacheOwner: () => ({ instanceUrl: "https://chat.example.com", userId: 7 }) },
    "../hooks/useCustomEmoji": {
      useCustomEmoji: () => ({ byName: new Map([["party-frog", { id: 12, name: "party-frog" }]]) }),
    },
    "../hooks/useEmojiUsage": { useEmojiUsage: () => ({ recordEmojiUse: emojiUses }) },
    "../lib/attachments": {
      UploadRefused: class UploadRefused extends Error {},
      uploadAttachment: options.uploadAttachment,
    },
    "../lib/clipboard": {
      readClipboard: options.readClipboard,
      clipboardImageFile: options.clipboardImageFile,
      insertClipboardText: (value, selection, pasted) => ({
        text: value.slice(0, selection.start) + pasted + value.slice(selection.end),
        selection: { start: selection.start + pasted.length, end: selection.start + pasted.length },
      }),
    },
    "../lib/gifDraft": { appendDraftGifs, gifProviders },
    "../lib/mentionDraft": mentionDraft,
    "../theme": { alpha: () => "", fonts: {}, radius: {} },
    "./GifPickerSheet": { GifPickerSheet: "GifPickerSheet" },
    "./EmojiPickerSheet": { EmojiPickerSheet: "EmojiPickerSheet" },
    "./LocationPickerSheet": { LocationPickerSheet: "LocationPickerSheet" },
    "./MentionSuggestions": { MentionSuggestions: "MentionSuggestions" },
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet", SheetItem: "SheetItem", SheetScrollView: "SheetScrollView" },
    "./Text": { Text: "Text" },
  };
  const exports = {};
  let nextTimer = 0;
  const timers = new Map();
  evaluate(
    (name) => {
      assert.ok(name in modules, `Unexpected native dependency: ${name}`);
      return modules[name];
    },
    exports,
    (callback) => {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    (id) => timers.delete(id),
  );
  Composer = exports.Composer;
  let tree = renderer.flush();
  const nodes = () => descendants(tree);
  const find = (predicate) => {
    const node = nodes().find(predicate);
    assert.ok(node, "Expected composer control to be rendered");
    return node;
  };
  const flush = () => {
    tree = renderer.flush();
  };
  t.after(() => renderer.unmount());
  return {
    emojiUses,
    get props() {
      return props;
    },
    flush,
    update(patch) {
      props = { ...props, ...patch };
      flush();
    },
    focus(value) {
      conversationFocused = value;
      flush();
    },
    dismissOptions() {
      find((node) => node.type === "Sheet" && node.props.title === "Message options").props.onDismiss();
      flush();
    },
    pasteButton() {
      return find((node) => node.type === "ClipboardPasteButton").props;
    },
    text() {
      return find((node) => node.type === "TextInput").props.value;
    },
    type(value) {
      find((node) => node.type === "TextInput").props.onChangeText(value);
      flush();
    },
    pick(gif) {
      find((node) => node.type === "GifPickerSheet").props.onSelect(gif);
      flush();
    },
    picker() {
      return find((node) => node.type === "GifPickerSheet").props;
    },
    emojiPicker() {
      return find((node) => node.type === "EmojiPickerSheet").props;
    },
    locationPicker() {
      return find((node) => node.type === "LocationPickerSheet").props;
    },
    mentionList() {
      return nodes().find((node) => node.type === "MentionSuggestions")?.props;
    },
    selection(start, end = start) {
      find((node) => node.type === "TextInput").props.onSelectionChange({ nativeEvent: { selection: { start, end } } });
      flush();
    },
    menu(label) {
      find((node) => node.type === "SheetItem" && node.props.label === label).props.onPress();
      const pendingTimers = [...timers.values()];
      timers.clear();
      for (const callback of pendingTimers) callback();
      flush();
    },
    previews() {
      return nodes()
        .filter((node) => node.type === "GifImage")
        .map((node) => node.props);
    },
    texts() {
      return nodes()
        .filter((node) => node.type === "Text")
        .flatMap((node) => node.props.children);
    },
    button(label) {
      return nodes().find((node) => node.type === "Pressable" && node.props.accessibilityLabel === label);
    },
    press(label) {
      const button = find((node) => node.type === "Pressable" && node.props.accessibilityLabel === label);
      assert.ok(!button.props.disabled, `${label} must be enabled`);
      const result = button.props.onPress();
      flush();
      return result;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("emoji beside GIF inserts Unicode and custom emoji at the selection", async (t) => {
  const view = composer(t);
  view.type("Hello world");
  view.selection(6, 11);
  view.press("Add emoji");
  assert.equal(view.emojiPicker().visible, true);
  view.emojiPicker().onPick({ emoji: "🎉" });
  view.flush();
  assert.equal(view.emojiPicker().visible, false);
  assert.equal(view.text(), "Hello 🎉");
  view.selection(view.text().length);
  view.press("Add emoji");
  view.emojiPicker().onPick({ customEmojiId: 12, name: "party-frog" });
  view.flush();
  assert.equal(view.text(), "Hello 🎉:party-frog:");
  await view.press("Send");
  assert.deepEqual(view.props.onSend.mock.calls[0].arguments, ["Hello 🎉:party-frog:", []]);
  assert.deepEqual(view.emojiUses.mock.calls[0].arguments, [["custom:12", "🎉"]], "sent emoji count, as on the web");
});

test("emoji works without GIFs and preserves the set-aside draft during editing", async (t) => {
  const view = composer(t, {}, { gifs: { enabled: false, providers: [] } });
  assert.equal(view.button("Add GIF"), undefined);
  assert.ok(view.button("Add emoji"));
  view.type("draft");
  view.update({ editing: { id: 4, content: "original" } });
  view.selection(8);
  view.press("Add emoji");
  view.emojiPicker().onPick({ customEmojiId: 12, name: "party-frog" });
  view.flush();
  assert.equal(view.text(), "original:party-frog:");
  await view.press("Save");
  assert.equal(view.props.onSaveEdit.mock.calls[0].arguments[0], "original:party-frog:");
  assert.equal(view.emojiUses.mock.callCount(), 0, "an edit is not a use");
  view.update({ editing: null });
  assert.equal(view.text(), "draft");
  view.press("Add emoji");
  view.focus(false);
  assert.equal(view.emojiPicker().visible, false);
});

test("a GIF-only message can be previewed and sent without file-upload permission", async (t) => {
  const view = composer(t);
  assert.equal(view.button("Send"), undefined);
  view.press("Add GIF");
  assert.equal(view.picker().visible, true);
  view.pick(wave);
  assert.equal(view.picker().visible, false);
  assert.equal(view.text(), "");
  assert.equal(view.previews()[0].source.uri, wave.previewUrl);
  assert.equal(view.props.onTyping.mock.callCount(), 1);

  await view.press("Send");
  view.flush();
  assert.deepEqual(view.props.onSend.mock.calls[0].arguments, [wave.token, []]);
  assert.equal(view.previews().length, 0);
  assert.equal(view.button("Send"), undefined);
});

test("text and several picked GIFs serialize together in the order selected", async (t) => {
  const view = composer(t, {}, { preferences: { autoplayGifs: false } });
  view.type("Hello 👋");
  view.pick(wave);
  view.pick(cheer);
  assert.equal(view.text(), "Hello 👋");
  assert.deepEqual(
    view.previews().map((preview) => preview.autoplay),
    [false, false],
  );

  await view.press("Send");
  view.flush();
  assert.deepEqual(view.props.onSend.mock.calls[0].arguments, [`Hello 👋 ${wave.token} ${cheer.token}`, []]);
  assert.equal(view.text(), "");
  assert.equal(view.previews().length, 0);
});

test("removing previews changes the draft and removes Send when the last GIF is removed", (t) => {
  const view = composer(t);
  view.pick(wave);
  view.pick(cheer);
  view.press("Remove Wave");
  assert.deepEqual(
    view.previews().map((preview) => preview.source.uri),
    [cheer.previewUrl],
  );
  view.press("Remove Cheer");
  assert.equal(view.previews().length, 0);
  assert.equal(view.button("Send"), undefined);
  assert.equal(view.props.onSend.mock.callCount(), 0);
});

test("saving an edit with a new GIF restores the separate unsent text and GIF draft", async (t) => {
  const view = composer(t);
  view.type("My unsent draft");
  view.pick(wave);
  view.update({ editing: { id: 7, content: "Original message" } });
  assert.equal(view.text(), "Original message");
  assert.equal(view.previews().length, 0);
  view.type("Edited message");
  view.pick(cheer);
  await view.press("Save");
  assert.deepEqual(view.props.onSaveEdit.mock.calls[0].arguments, [`Edited message ${cheer.token}`]);
  assert.equal(view.props.onCancelEdit.mock.callCount(), 1);
  assert.equal(view.props.onSend.mock.callCount(), 0);

  // The channel closes editing when the composer reports a successful save.
  view.update({ editing: null });
  assert.equal(view.text(), "My unsent draft");
  assert.deepEqual(
    view.previews().map((preview) => preview.source.uri),
    [wave.previewUrl],
  );
});

test("a slow-mode refusal restores a cleared text and GIF draft for retry", async (t) => {
  const request = deferred();
  const view = composer(t, { onSend: t.mock.fn(() => request.promise) });
  view.type("Wait for me");
  view.pick(wave);
  const sending = view.press("Send");
  assert.equal(view.text(), "");
  assert.equal(view.previews().length, 0);

  request.resolve({ error: "Slow mode is on.", restoreDraft: true });
  await sending;
  view.flush();
  assert.equal(view.text(), "Wait for me");
  assert.equal(view.previews()[0].source.uri, wave.previewUrl);
  assert.ok(view.button("Send"));
});

test("a delayed refusal never replaces a newer text and GIF draft", async (t) => {
  const request = deferred();
  const view = composer(t, { onSend: t.mock.fn(() => request.promise) });
  view.type("Earlier draft");
  view.pick(wave);
  const sending = view.press("Send");
  view.type("Newer draft");
  view.pick(cheer);

  request.resolve({ error: "Slow mode is on.", restoreDraft: true });
  await sending;
  view.flush();
  assert.equal(view.text(), "Newer draft");
  assert.deepEqual(
    view.previews().map((preview) => preview.source.uri),
    [cheer.previewUrl],
  );
});

test("instances without GIF search hide the composer GIF control", (t) => {
  const view = composer(t, {}, { gifs: { enabled: false, provider: "klipy" } });
  assert.equal(view.button("Add GIF"), undefined);
  assert.equal(view.picker().visible, false);
});

test("the plus menu adds an OpenStreetMap pin to the draft even without upload permission", async (t) => {
  const view = composer(t);
  view.type("Meet here:");
  view.selection(10);
  view.press("Message options");
  view.menu("Share a location");
  assert.equal(view.locationPicker().visible, true);
  const url = sdk.buildOpenStreetMapLocation(-31.9523, 115.8613, 15);
  view.locationPicker().onSelect(url);
  view.flush();
  assert.equal(view.locationPicker().visible, false);
  assert.equal(view.text(), `Meet here: ${url} `);
  assert.equal(view.props.onSend.mock.callCount(), 0, "picking a pin only edits the draft");
  await view.press("Send");
  assert.deepEqual(view.props.onSend.mock.calls[0].arguments, [`Meet here: ${url} `, []]);
});

test("cancelling a location picker preserves the message draft", (t) => {
  const view = composer(t);
  view.type("Still thinking");
  view.press("Message options");
  view.menu("Share a location");
  view.locationPicker().onClose();
  view.flush();
  assert.equal(view.text(), "Still thinking");
  assert.equal(view.props.onSend.mock.callCount(), 0);
});

test("iOS waits for the options modal's native dismissal before opening location", (t) => {
  const view = composer(t, {}, { platform: "ios" });
  view.press("Message options");
  view.menu("Share a location");
  assert.equal(view.locationPicker().visible, false, "a timer cannot finish UIKit's modal dismissal");
  view.dismissOptions();
  assert.equal(view.locationPicker().visible, true);
  view.locationPicker().onClose();
  view.flush();
  view.dismissOptions();
  assert.equal(view.locationPicker().visible, false, "one dismissal cannot present the picker twice");
});

test("leaving or losing message access cancels a pending iOS location presentation", (t) => {
  for (const cancel of [(view) => view.focus(false), (view) => view.update({ disabledReason: "Read only" })]) {
    const view = composer(t, {}, { platform: "ios" });
    view.press("Message options");
    view.menu("Share a location");
    cancel(view);
    view.focus(true);
    view.update({ disabledReason: null });
    view.dismissOptions();
    assert.equal(view.locationPicker().visible, false, "returning to the conversation must not reopen an old action");
  }
});

test("reopening options cancels an earlier location handoff before a late iOS dismissal", (t) => {
  const view = composer(t, {}, { platform: "ios" });
  view.press("Message options");
  view.menu("Share a location");
  view.press("Message options");
  view.dismissOptions();
  assert.equal(view.locationPicker().visible, false);
});

test("the iOS system Paste button inserts its text payload without programmatic clipboard access", (t) => {
  const readClipboard = t.mock.fn();
  const view = composer(
    t,
    {},
    {
      platform: "ios",
      clipboard: { isPasteButtonAvailable: true },
      readClipboard,
    },
  );
  view.type("hello old friend");
  view.selection(6, 9);
  view.press("Message options");
  const button = view.pasteButton();
  assert.deepEqual(button.acceptedContentTypes, ["plain-text", "url"]);
  assert.equal(readClipboard.mock.callCount(), 0);
  button.onPress({ type: "text", text: "new" });
  view.flush();
  assert.equal(view.text(), "hello new friend");
  assert.equal(readClipboard.mock.callCount(), 0);
  assert.equal(view.props.onSend.mock.callCount(), 0);
});

test("the iOS system Paste button sends an image through attachment upload without replacing typed text", async (t) => {
  const file = { uri: "file:///pasted.png", name: "pasted.png", mimeType: "image/png", isImage: true };
  const clipboardImageFile = t.mock.fn(() => file);
  const uploadAttachment = t.mock.fn(async () => ({ id: 12 }));
  const view = composer(
    t,
    { canUpload: true },
    {
      platform: "ios",
      clipboard: { isPasteButtonAvailable: true },
      clipboardImageFile,
      uploadAttachment,
    },
  );
  view.type("Photo caption");
  assert.deepEqual(view.pasteButton().acceptedContentTypes, ["plain-text", "url", "image"]);
  view.pasteButton().onPress({ type: "image", data: "data:image/png;base64,aW1hZ2U=" });
  await Promise.resolve();
  view.flush();
  assert.equal(view.text(), "Photo caption");
  assert.deepEqual(clipboardImageFile.mock.calls[0].arguments, ["data:image/png;base64,aW1hZ2U="]);
  assert.deepEqual(uploadAttachment.mock.calls[0].arguments[0], file);
  assert.equal(view.props.onSend.mock.callCount(), 0);
  view.update({ editing: { id: 7, content: "Original" } });
  assert.deepEqual(view.pasteButton().acceptedContentTypes, ["plain-text", "url"]);
});

test("a share from another app joins the draft and starts its files uploading, once", async (t) => {
  const photo = { uri: "file:///shared/photo.jpg", name: "photo.jpg", mimeType: "image/jpeg", isImage: true };
  const uploadAttachment = t.mock.fn(async () => ({ id: 31, media: { guid: "m", url: photo.uri } }));
  const onIncomingTaken = t.mock.fn();
  const view = composer(t, { canUpload: true, onIncomingTaken }, { uploadAttachment });
  view.type("Look at this");
  const share = { id: "share-1", text: "https://example.test/page", files: [photo], dropped: 0 };
  view.update({ incoming: share });
  await Promise.resolve();
  view.flush();
  assert.equal(view.text(), "Look at this" + String.fromCharCode(10) + "https://example.test/page");
  assert.deepEqual(
    onIncomingTaken.mock.calls.map((call) => call.arguments),
    [["share-1"]],
  );
  assert.deepEqual(uploadAttachment.mock.calls[0].arguments[0], photo);
  // the same share drawn again is not taken twice
  view.update({ incoming: share });
  assert.equal(uploadAttachment.mock.callCount(), 1);
  assert.equal(onIncomingTaken.mock.callCount(), 1);
});

test("a shared file where files can't be attached says so, and the shared text still arrives", (t) => {
  const uploadAttachment = t.mock.fn();
  const view = composer(t, { canUpload: false }, { uploadAttachment });
  const file = { uri: "file:///shared/a.pdf", name: "a.pdf", mimeType: "application/pdf", isImage: false };
  view.update({ incoming: { id: "share-2", text: "notes", files: [file], dropped: 2 } });
  assert.equal(view.text(), "notes");
  assert.equal(uploadAttachment.mock.callCount(), 0);
  assert.ok(
    view.texts().includes("Files can't be attached here. 2 shared files couldn't be added."),
    "the reason is shown",
  );
});

const alice = { id: 5, guid: "g5", username: "alice", icon: null, banner: null };
const mentionable = mentionDraft.mentionCandidates({
  everyone: true,
  roles: [{ id: 3, name: "Moderators" }],
  users: [{ user: alice, name: "Alice Smith" }],
});

test("typing @ offers who matches, and a picked name is sent as their mention", async (t) => {
  const view = composer(t, { mentions: mentionable, onMentionSearch: t.mock.fn() });
  view.type("hi @al");
  view.selection(6);
  assert.equal(view.props.onMentionSearch.mock.callCount(), 1, "the full lists are asked for once the @ is typed");
  assert.deepEqual(
    view.mentionList().suggestions.map((candidate) => candidate.token),
    ["<@user:5>"],
  );
  view.mentionList().onPick(view.mentionList().suggestions[0]);
  view.flush();
  assert.equal(view.text(), "hi @Alice Smith ");
  assert.equal(view.mentionList(), undefined);
  assert.equal(view.props.onTyping.mock.callCount() > 0, true);

  view.type("hi @Alice Smith, ping @every");
  view.selection(28);
  view.mentionList().onPick(view.mentionList().suggestions[0]);
  view.flush();
  assert.equal(view.text(), "hi @Alice Smith, ping @everyone ");
  await view.press("Send");
  assert.deepEqual(view.props.onSend.mock.calls[0].arguments, ["hi <@user:5>, ping @everyone ", []]);
});

test("nothing is offered without candidates, after a space, or while a range is selected", (t) => {
  const bare = composer(t);
  bare.type("@al");
  bare.selection(3);
  assert.equal(bare.mentionList(), undefined);

  const view = composer(t, { mentions: mentionable });
  view.type("email me @ home");
  view.selection(15);
  assert.equal(view.mentionList(), undefined);
  view.type("@mod");
  view.selection(1, 4);
  assert.equal(view.mentionList(), undefined);
  view.selection(4);
  assert.deepEqual(
    view.mentionList().suggestions.map((candidate) => candidate.token),
    ["<@role:3>"],
  );
});

test("editing reads mentions as names and saves them as the same mentions", async (t) => {
  const view = composer(t, { mentions: mentionable });
  view.type("draft");
  view.update({ editing: { id: 4, content: "thanks <@user:5> and <@user:99>" } });
  assert.equal(view.text(), "thanks @Alice Smith and <@user:99>");
  view.selection(19);
  assert.equal(view.mentionList(), undefined, "a name already picked is not offered again");
  await view.press("Save");
  assert.equal(view.props.onSaveEdit.mock.calls[0].arguments[0], "thanks <@user:5> and <@user:99>");
  view.update({ editing: null });
  assert.equal(view.text(), "draft");
});
