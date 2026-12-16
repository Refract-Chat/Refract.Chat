import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/components/PeopleSheet.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });
const person = (id) => ({ id, guid: `user:local.example:${id}`, username: `user${id}`, displayName: `Person ${id}` });
const friendship = (id, userId) => ({ id, user: person(userId) });
const nodes = (tree) =>
  Array.isArray(tree)
    ? tree.flatMap(nodes)
    : tree && typeof tree === "object"
      ? [tree, ...nodes(tree.props?.children)]
      : [];

function people(t, mode, overrides = {}) {
  const opened = [];
  const data = {
    friends: [friendship(101, 1), friendship(102, 2)],
    incomingRequests: [friendship(201, 3)],
    outgoingRequests: [friendship(301, 4)],
    friendsLoaded: true,
    friendsError: null,
    loadFriends: t.mock.fn(async () => {}),
    searchUsers: t.mock.fn(async () => []),
    sendFriendRequest: t.mock.fn(async () => {}),
    acceptFriendRequest: t.mock.fn(async () => {}),
    rejectFriendRequest: t.mock.fn(async () => {}),
    cancelFriendRequest: t.mock.fn(async () => {}),
    createPrivateChannel: t.mock.fn(async () => 42),
    ...overrides,
  };
  let inner;
  const renderer = createHookRenderer(() => inner.type(inner.props));
  const modules = {
    react: renderer.react,
    "react-native": { ActivityIndicator: "Spinner", Pressable: "Pressable", View: "View" },
    "@refract-chat/sdk": { toApiErrorResponse: (error) => ({ message: error.message }) },
    "../contexts/DataContext": { useData: () => data },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../lib/format": { userDisplayName: (user) => user.displayName || user.username },
    "../theme": {},
    "./Avatar": { Avatar: "Avatar" },
    "./Button": { Button: "Button" },
    "./DeliveryMark": { DeliveryMark: "DeliveryMark" },
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet", SheetScrollView: "Scroll" },
    "./Text": { Text: "Text" },
    "./TextField": { TextField: "TextField" },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);
  const sheet = exports.PeopleSheet({ mode, onOpenChannel: (id) => opened.push(id), onClose() {}, onDismiss() {} });
  inner = sheet.props.children.find((child) => typeof child?.type === "function");
  renderer.flush();
  t.after(() => renderer.unmount());
  const find = (predicate) => {
    const result = nodes(renderer.tree).find(predicate);
    assert.ok(result, "Expected people control");
    return result;
  };
  return {
    data,
    opened,
    get tree() {
      return renderer.tree;
    },
    query(value) {
      find((node) => node.type === "TextField").props.onChangeText(value);
      renderer.flush();
    },
    select(name) {
      find((node) => node.type === "Pressable" && node.props.accessibilityLabel === name).props.onPress();
      renderer.flush();
    },
    async press(title) {
      const button = find((node) => node.type === "Button" && node.props.title === title);
      assert.ok(!button.props.disabled);
      button.props.onPress();
      await new Promise(setImmediate);
      renderer.flush();
    },
    async settle() {
      await new Promise(setImmediate);
      renderer.flush();
    },
    flush() {
      renderer.flush();
    },
  };
}

test("new chat uses shared mutations for direct messages and group participants", async (t) => {
  const view = people(t, "chat");
  view.select("Select Person 1");
  await view.press("Start chat");
  assert.deepEqual(view.data.createPrivateChannel.mock.calls[0].arguments, [["user:local.example:1"]]);
  assert.deepEqual(view.opened, [42]);
  view.select("Select Person 2");
  await view.press("Start group chat (2)");
  assert.deepEqual(view.data.createPrivateChannel.mock.calls[1].arguments, [
    ["user:local.example:1", "user:local.example:2"],
  ]);
});

test("friend requests accept, decline and cancel with friendship IDs", async (t) => {
  const view = people(t, "friends");
  await view.press("Accept");
  await view.press("Decline");
  await view.press("Cancel");
  assert.deepEqual(view.data.acceptFriendRequest.mock.calls[0].arguments, [201]);
  assert.deepEqual(view.data.rejectFriendRequest.mock.calls[0].arguments, [201]);
  assert.deepEqual(view.data.cancelFriendRequest.mock.calls[0].arguments, [301]);
});

test("a request sent to someone on another instance shows where it stands there, and no other row does", (t) => {
  const delivery = [{ kind: "friendship", id: 301, domain: "far.example", state: "pending", at: 1 }];
  const view = people(t, "friends", { outgoingRequests: [{ ...friendship(301, 4), delivery }] });
  const marks = nodes(view.tree).filter((node) => node.type === "DeliveryMark");
  assert.equal(marks.length, 1, "friends and requests received went nowhere");
  assert.equal(marks[0].props.kind, "friendship");
  assert.equal(marks[0].props.id, 301);
  assert.equal(marks[0].props.loaded, delivery);
});

test("friend search discards obsolete results and sends to the chosen person's GUID", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const view = people(t, "add", {
    searchUsers: (query) => new Promise((resolve) => requests.push({ query, resolve })),
  });
  view.query("old");
  t.mock.timers.tick(300);
  view.query("new");
  t.mock.timers.tick(300);
  requests[1].resolve([person(9)]);
  await view.settle();
  requests[0].resolve([person(8)]);
  await view.settle();
  const results = nodes(view.tree)
    .filter((node) => node.props?.person)
    .map((node) => node.props.person.id);
  assert.deepEqual(results, [9]);
  await view.press("Add");
  assert.deepEqual(view.data.sendFriendRequest.mock.calls[0].arguments, ["user:local.example:9"]);
});
