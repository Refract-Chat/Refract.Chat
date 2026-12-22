import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/components/MessageActionsSheet.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });
const nodes = (tree) =>
  Array.isArray(tree)
    ? tree.flatMap(nodes)
    : tree && typeof tree === "object"
      ? [tree, ...nodes(tree.props?.children)]
      : [];

function menu(t, { heldImage = false, share = null } = {}) {
  let message = { id: 101, content: "Chosen message" };
  const events = [];
  let Sheet;
  const renderer = createHookRenderer(() => {
    const chosen = message;
    const action = (name) => () => events.push([name, chosen?.id]);
    return Sheet({
      message,
      allowed: { react: true, reply: true, edit: true, pin: true, delete: true },
      pinned: false,
      onClose: () => {
        events.push(["close"]);
        message = null;
      },
      onReact: (emoji) => events.push(["react", chosen?.id, emoji]),
      onMoreReactions: action("more"),
      onReply: action("reply"),
      onEdit: action("edit"),
      onCopy: action("copy"),
      onPin: action("pin"),
      onDelete: action("delete"),
      image: heldImage
        ? { onSave: action("saveImage"), onCopy: action("copyImage"), onShare: action("shareImage") }
        : null,
      share: share && {
        onText: share.text ? action("shareText") : null,
        onLink: share.link ? action("shareLink") : null,
        files: (share.files ?? []).map((name, index) => ({
          key: String(index),
          name,
          icon: name === "image" ? "image" : "file",
          onSave: name === "image" ? null : action(`saveFile${index}`),
          onShare: action(`shareFile${index}`),
        })),
      },
    });
  });
  const modules = {
    react: renderer.react,
    "react-native": { Pressable: "Pressable", View: "View" },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../theme": { radius: {} },
    "../hooks/useEmojiUsage": {
      useQuickReactions: () => [
        { key: "👍", reaction: { emoji: "👍" }, label: "👍", pinned: false },
        { key: "custom:4", reaction: { customEmojiId: 4 }, customEmoji: { id: 4, media: {} }, label: ":parrot:" },
      ],
    },
    "./MediaImage": { MediaImage: "MediaImage" },
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet", SheetItem: "SheetItem", SheetScrollView: "Scroll" },
    "./Text": { Text: "Text" },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);
  Sheet = exports.MessageActionsSheet;
  renderer.flush();
  t.after(() => renderer.unmount());
  return {
    events,
    renderer,
    get sheet() {
      return renderer.tree;
    },
    press(name) {
      const button = nodes(renderer.tree).find(
        (node) => node.props.label === name || node.props.accessibilityLabel === name,
      );
      assert.ok(button, `Missing action: ${name}`);
      button.props.onPress();
      renderer.flush();
    },
    open(id) {
      message = { id, content: "Another message" };
      renderer.flush();
    },
  };
}

for (const [label, action] of [
  ["Reply", "reply"],
  ["Edit", "edit"],
  ["More reactions", "more"],
  ["Delete", "delete"],
  ["Copy text", "copy"],
  ["Pin", "pin"],
]) {
  test(`${label} waits for native dismissal and retains the chosen message callback`, (t) => {
    const app = menu(t);
    app.press(label);
    assert.equal(app.sheet.props.visible, false);
    assert.deepEqual(app.events, [["close"]]);
    app.sheet.props.onDismiss();
    assert.deepEqual(app.events, [["close"], [action, 101]]);
    app.sheet.props.onDismiss();
    assert.equal(app.events.length, 2, "duplicate dismissal does not repeat the action");
  });
}

for (const [label, action] of [
  ["Save image", "saveImage"],
  ["Copy image", "copyImage"],
  ["Share image", "shareImage"],
]) {
  test(`${label} is offered for a held picture, and waits for the sheet to go like any other action`, (t) => {
    const app = menu(t, { heldImage: true });
    app.press(label);
    assert.deepEqual(app.events, [["close"]]);
    app.sheet.props.onDismiss();
    assert.deepEqual(app.events, [["close"], [action, 101]]);
  });
}

test("a message held anywhere but on a picture offers nothing for a picture", (t) => {
  const app = menu(t);
  const labels = nodes(app.sheet).map((node) => node.props.label);
  for (const label of ["Save image", "Copy image", "Share image"]) assert.equal(labels.includes(label), false);
  assert.ok(labels.includes("Copy text"));
});

test("quick reactions retain their emoji and chosen message while the sheet closes", (t) => {
  const app = menu(t);
  app.press("React with 👍");
  assert.deepEqual(app.events, [["close"]]);
  app.sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"], ["react", 101, { emoji: "👍" }]]);
});

test("reopening a message menu cancels an action waiting for the previous dismissal", (t) => {
  const app = menu(t);
  app.press("Reply");
  app.open(202);
  app.sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"]]);
  app.press("Edit");
  app.sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"], ["close"], ["edit", 202]]);
});

test("reopening the same message cancels its previous queued action", (t) => {
  const app = menu(t);
  app.press("More reactions");
  app.open(101);
  app.sheet.props.onClose();
  app.renderer.flush();
  app.sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"], ["close"]]);
});

test("unmounting the conversation cancels a queued message action", (t) => {
  const app = menu(t);
  app.press("Delete");
  const sheet = app.sheet;
  app.renderer.unmount();
  sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"]]);
});

test("ordinary backdrop dismissal runs no message action", (t) => {
  const app = menu(t);
  app.sheet.props.onClose();
  app.renderer.flush();
  app.sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"]]);
});

test("sharing a message's text, its link or one of its files waits for the sheet to go like any other action", (t) => {
  for (const [label, action] of [
    ["Share text", "shareText"],
    ["Share link", "shareLink"],
    ["Share report.pdf", "shareFile1"],
    ["Save report.pdf", "saveFile1"],
  ]) {
    const app = menu(t, { share: { text: true, link: true, files: ["video", "report.pdf"] } });
    app.press(label);
    assert.deepEqual(app.events, [["close"]]);
    app.sheet.props.onDismiss();
    assert.deepEqual(app.events, [["close"], [action, 101]]);
  }
});

test("a message with nothing to share, or not sent yet, offers only what it has", (t) => {
  const labels = (share) =>
    nodes(menu(t, { share }).sheet)
      .map((node) => node.props.label)
      .filter((label) => label?.startsWith("Share"));
  assert.deepEqual(labels(null), []);
  assert.deepEqual(labels({ text: true, link: false }), ["Share text"]);
  assert.deepEqual(labels({ text: false, link: true, files: ["file"] }), ["Share link", "Share file"]);
});

test("each file can be saved as well as shared, but a picture saves to the photos from the picture itself", (t) => {
  const labels = nodes(menu(t, { share: { files: ["report.pdf", "image"] } }).sheet)
    .map((node) => node.props.label)
    .filter((label) => /^(Save|Share) /.test(label ?? ""));
  assert.deepEqual(labels, ["Save report.pdf", "Share report.pdf", "Share image"]);
});

test("a custom quick reaction shows its picture and reacts by id", (t) => {
  const app = menu(t);
  assert.ok(nodes(app.sheet).some((node) => node.type === "MediaImage"));
  app.press("React with :parrot:");
  app.sheet.props.onDismiss();
  assert.deepEqual(app.events, [["close"], ["react", 101, { customEmojiId: 4 }]]);
});
