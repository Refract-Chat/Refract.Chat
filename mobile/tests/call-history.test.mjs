import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRenderer } from "./helpers/native-hooks.mjs";
import * as pushTarget from "../src/lib/pushTarget.ts";

function nativeModule(relative, modules) {
  const file = new URL(relative, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: file.pathname })((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports;
}

test("call history survives reload, deduplicates push/socket rings and isolates accounts", async () => {
  const values = new Map();
  const modules = {
    "@react-native-async-storage/async-storage": {
      __esModule: true,
      default: {
        getItem: async (key) => values.get(key) ?? null,
        setItem: async (key, value) => {
          values.set(key, value);
        },
      },
    },
  };
  let history = nativeModule("../src/lib/callHistory.ts", modules);
  const account = { instanceUrl: "https://chat.test", userId: 1 };
  const startedAt = Date.now();
  const record = { channelId: 2, startedAt, callerName: "Alice", outcome: "ringing" };
  await Promise.all([
    history.recordIncomingCall(account, record),
    history.recordIncomingCall(account, { ...record, startedAt: startedAt + 500 }),
  ]);
  assert.equal((await history.readCallHistory(account)).length, 1);
  await history.finishIncomingCall(account, 2, "answered", startedAt);
  await history.recordIncomingCall(account, record);
  history = nativeModule("../src/lib/callHistory.ts", modules);
  assert.equal((await history.readCallHistory(account))[0].outcome, "answered");
  assert.deepEqual(await history.readCallHistory({ ...account, userId: 2 }), []);
  assert.deepEqual(await history.readCallHistory({ ...account, instanceUrl: "https://other.test" }), []);

  await history.recordIncomingCall(account, {
    ...record,
    channelId: 3,
    startedAt: startedAt - 20_000,
    outcome: "missed",
  });
  await history.recordIncomingCall(account, { ...record, channelId: 3 });
  await history.finishIncomingCall(account, 3, "declined", startedAt);
  const calls = (await history.readCallHistory(account)).filter((entry) => entry.channelId === 3);
  assert.deepEqual(
    calls.map((entry) => entry.outcome),
    ["declined", "missed"],
  );
  await history.recordIncomingCall(account, { ...record, channelId: 4, startedAt: startedAt - 70_000 });
  assert.equal((await history.readCallHistory(account)).find((entry) => entry.channelId === 4).outcome, "missed");
  await history.markCallsSeen(account);
  assert.ok((await history.readCallHistory(account)).every((entry) => entry.seen));
  await history.clearCallHistory(account);
  assert.deepEqual(await history.readCallHistory(account), []);
});

test("answering on iOS joins immediately and opens the stage only after the incoming sheet dismisses", (t) => {
  for (const platform of ["ios", "android"]) {
    const navigate = t.mock.fn();
    const acceptCall = t.mock.fn();
    const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
    const { IncomingCallSheet } = nativeModule("../src/components/IncomingCallSheet.tsx", {
      react: { __esModule: true, default: { createElement }, useRef: (current) => ({ current }) },
      "react-native": { Platform: { OS: platform }, Pressable: "Pressable", View: "View" },
      "../contexts/CallContext": {
        useCall: () => ({
          incomingCall: { channelId: 42, caller: { id: 2, username: "Alice" } },
          acceptCall,
          declineCall() {},
        }),
      },
      "../contexts/DataContext": {
        useData: () => ({ findChannel: () => null, findUser: () => null, displayName: () => "Alice" }),
      },
      "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
      "../theme": {},
      "./Avatar": {},
      "./Icon": {},
      "./Sheet": { Sheet: "Sheet" },
      "./Text": {},
      "../navigation/ref": { navigationRef: { isReady: () => true, navigate } },
    });
    const tree = IncomingCallSheet();
    const walk = (node) => [node, ...(node?.props?.children ?? []).flatMap(walk)];
    walk(tree)
      .find((node) => node?.props?.accessibilityLabel === "Accept")
      .props.onPress();
    assert.equal(acceptCall.mock.callCount(), 1);
    assert.equal(navigate.mock.callCount(), platform === "ios" ? 0 : 1);
    tree.props.onDismiss();
    tree.props.onDismiss();
    assert.deepEqual(
      navigate.mock.calls.map((call) => call.arguments),
      [["VoiceStage", { channelId: 42 }]],
    );
  }
});

test("late call notifications are recorded before DND dismissal and never answer an expired call", async () => {
  const actions = [];
  const notification = {
    request: {
      identifier: "late-call",
      content: {
        title: "Alice",
        data: {
          type: "incoming_call",
          instanceUrl: "https://chat.test",
          userId: 1,
          channelId: 42,
          serverId: null,
          sentAt: Date.now() - 90_000,
        },
      },
    },
  };
  const notifications = {
    DEFAULT_ACTION_IDENTIFIER: "default",
    addNotificationResponseReceivedListener: () => ({ remove() {} }),
    getLastNotificationResponse: () => ({ notification, actionIdentifier: "answer" }),
    getPresentedNotificationsAsync: async () => [notification],
    dismissNotificationAsync: async () => {
      actions.push("dismiss");
    },
    clearLastNotificationResponse() {},
  };
  const session = { status: "signedIn", instanceUrl: "https://chat.test", user: { id: 1, activeStatus: "dnd" } };
  let PushNotificationsBridge;
  const renderer = createHookRenderer(() => PushNotificationsBridge({ ready: true }));
  ({ PushNotificationsBridge } = nativeModule("../src/components/PushNotificationsBridge.tsx", {
    react: renderer.react,
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "@refract-chat/sdk": { PushAction: { OPEN: "open", ANSWER: "answer" } },
    "../contexts/SessionContext": { useSession: () => session },
    "../lib/pushNotifications": {
      getPushNotifications: async () => notifications,
      dismissPushNotifications: async () => {
        actions.push("dnd");
      },
    },
    "../lib/pushTarget": pushTarget,
    "../../modules/message-notifications": { dismissMessageNotificationEvent: () => false },
    "../lib/callHistory": {
      recordIncomingCall: async (_account, record) => {
        actions.push(record);
      },
    },
    "../navigation/ref": { navigationRef: { isReady: () => true, navigate: (...args) => actions.push(args) } },
  }));
  renderer.flush();
  await new Promise(setImmediate);
  renderer.flush();
  await new Promise(setImmediate);
  assert.equal(actions[0].outcome, "missed");
  assert.ok(actions.indexOf("dnd") > actions.findIndex((action) => action?.outcome === "missed"));
  assert.deepEqual(actions.filter(Array.isArray), [["Channel", { channelId: 42, serverId: null, jumpTo: undefined }]]);
  renderer.unmount();
});
