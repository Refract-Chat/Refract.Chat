import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import * as settings from "../src/lib/serverSettings.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const evaluate = (path) => {
  const source = new URL(`../src/${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  return runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });
};
const serverSheet = evaluate("components/ServerMenuSheet.tsx");
const channelHook = evaluate("hooks/useChannelMenu.ts");
const nodes = (tree) =>
  Array.isArray(tree)
    ? tree.flatMap(nodes)
    : tree && typeof tree === "object"
      ? [tree, ...nodes(tree.props?.children)]
      : [];
const role = (...grants) => ({
  serverPermissionMask: grants.reduce((mask, permission) => mask | sdk.serverPermissions[permission], 0n).toString(16),
});

function app(grants = []) {
  const events = [];
  const alerts = [];
  const server = { id: 7, name: "Mobile", createdBy: 99, members: [{ userId: 10, roles: [role(...grants)] }] };
  const session = { user: { id: 10, instanceRole: "MEMBER" } };
  const data = {
    servers: [server],
    unread: { servers: { 7: 3 }, mentions: { servers: {} } },
    markServerRead: async (id) => events.push(["readServer", id]),
    markChannelRead: async (id) => events.push(["readChannel", id]),
  };
  // the server whose menu is open, and whether it offers the switcher
  let open = null;
  let canSwitch = false;
  const serverExports = {};
  const renderer = createHookRenderer(() =>
    serverExports.ServerMenuSheet({
      server: open,
      onClose: () => {
        events.push(["close"]);
        open = null;
      },
      onSwitch: canSwitch ? () => events.push(["switch"]) : undefined,
    }),
  );
  const modules = {
    react: renderer.react,
    "react-native": { Alert: { alert: (title, message, buttons) => alerts.push({ title, message, buttons }) } },
    "@react-navigation/native": {
      useNavigation: () => ({ navigate: (...args) => events.push(["navigate", ...args]) }),
    },
    "@refract-chat/sdk": sdk,
    "../contexts/DataContext": { useData: () => data },
    "../contexts/SessionContext": { useSession: () => session },
    "../contexts/ThemeContext": { useTheme: () => ({ colors: {} }) },
    "../lib/serverSettings": settings,
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet", SheetItem: "SheetItem", SheetScrollView: "Scroll" },
  };
  const require = (name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  };
  const channelExports = {};
  serverSheet(require, serverExports);
  channelHook(require, channelExports);
  return {
    server,
    session,
    data,
    events,
    alerts,
    /** Opens the server's menu, and gives its rows. */
    openServerMenu(options = {}) {
      open = server;
      canSwitch = !!options.canSwitch;
      return nodes(renderer.flush()).filter((node) => node.type === "SheetItem");
    },
    get serverLabels() {
      return this.openServerMenu().map((item) => item.props.label);
    },
    /** Presses a row; what it does waits for `dismiss`. */
    press(items, label) {
      const item = items.find((entry) => entry.props.label === label);
      assert.ok(item, `Missing action: ${label}`);
      item.props.onPress();
      renderer.flush();
    },
    dismiss: () => renderer.tree.props.onDismiss(),
    channelMenu: (type) => channelExports.useChannelMenu({ id: 43, serverId: 7, name: "general", type }),
    get buttons() {
      return alerts.at(-1).buttons;
    },
    choose(text) {
      const button = alerts.at(-1).buttons.find((entry) => entry.text === text);
      assert.ok(button, `Missing action: ${text}`);
      return button.onPress?.();
    },
  };
}

test("the server menu marks as read and opens permitted settings once its sheet has gone", () => {
  const state = app();
  assert.deepEqual(state.serverLabels, ["Mark all as read"]);
  state.press(state.openServerMenu(), "Mark all as read");
  assert.deepEqual(state.events, [["close"]]);
  state.dismiss();
  state.dismiss();
  assert.deepEqual(state.events, [["close"], ["readServer", 7]], "a second dismissal repeats nothing");

  state.events.length = 0;
  state.server.members[0].roles = [role("manage_server")];
  state.press(state.openServerMenu(), "Server settings");
  assert.deepEqual(state.events, [["close"]]);
  state.dismiss();
  assert.deepEqual(state.events, [["close"], ["navigate", "ServerSettings", { serverId: 7 }]]);
});

test("the server menu can only mark as read a server with something unread", () => {
  const state = app();
  assert.equal(state.openServerMenu()[0].props.disabled, false);
  state.data.unread = { servers: {}, mentions: { servers: { 7: 1 } } };
  assert.equal(state.openServerMenu()[0].props.disabled, false);
  state.data.unread = { servers: {}, mentions: { servers: {} } };
  assert.equal(state.openServerMenu()[0].props.disabled, true);
});

test("the server menu offers the switcher only where it is given one", () => {
  const state = app();
  assert.equal(state.serverLabels.includes("Switch server"), false);
  state.press(state.openServerMenu({ canSwitch: true }), "Switch server");
  assert.deepEqual(state.events, [["close"]]);
  state.dismiss();
  assert.deepEqual(state.events, [["close"], ["switch"]]);
});

test("the server menu offers Invite people to those who may invite, there and on a copy held elsewhere", () => {
  const state = app(["create_invites"]);
  assert.deepEqual(state.serverLabels, ["Mark all as read", "Invite people"]);
  state.press(state.openServerMenu(), "Invite people");
  state.dismiss();
  assert.deepEqual(state.events, [["close"], ["navigate", "InvitePeople", { serverId: 7 }]]);

  // the owner of a copy elsewhere decides, from the roles it gave this user
  state.server.instance = "remote.example";
  assert.ok(state.serverLabels.includes("Invite people"));
  state.server.members[0].roles = [];
  state.session.user.instanceRole = "ADMIN";
  assert.equal(state.serverLabels.includes("Invite people"), false);
  delete state.server.instance;
  assert.ok(state.serverLabels.includes("Invite people"));
});

test("text channel long press preserves read actions and passes both ids to channel settings", () => {
  const state = app(["update_channels"]);
  state.channelMenu(sdk.ChannelType.SERVER_TEXT)();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Mark all as read", "Channel settings", "Cancel"],
  );
  state.choose("Mark all as read");
  state.choose("Channel settings");
  assert.deepEqual(state.events, [
    ["readChannel", 43],
    ["navigate", "ChannelSettings", { serverId: 7, channelId: 43 }],
  ]);

  state.server.members[0].roles = [role("manage_server")];
  state.channelMenu(sdk.ChannelType.SERVER_TEXT)();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Mark all as read", "Cancel"],
  );
});

test("voice channel settings require channel permissions, in a copy of another instance's server too", () => {
  const state = app();
  assert.equal(state.channelMenu(sdk.ChannelType.SERVER_VOICE), undefined);
  state.server.members[0].roles = [role("delete_channels")];
  state.channelMenu(sdk.ChannelType.SERVER_VOICE)();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Channel settings", "Cancel"],
  );
  state.choose("Channel settings");
  assert.deepEqual(state.events, [["navigate", "ChannelSettings", { serverId: 7, channelId: 43 }]]);

  // a copy goes by the roles its owner gave: what is changed here is passed to it
  state.server.instance = "remote.example";
  state.channelMenu(sdk.ChannelType.SERVER_VOICE)();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Channel settings", "Cancel"],
  );
  // and without them offers nothing to manage
  state.server.members[0].roles = [];
  assert.equal(state.channelMenu(sdk.ChannelType.SERVER_VOICE), undefined);
  assert.deepEqual(state.serverLabels, ["Mark all as read"]);
});
