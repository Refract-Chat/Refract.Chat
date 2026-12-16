import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import * as settings from "../src/lib/serverSettings.ts";

const evaluate = (filename) => {
  const source = new URL(`../src/hooks/${filename}.ts`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  return runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });
};
const serverHook = evaluate("useServerMenu");
const channelHook = evaluate("useChannelMenu");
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
    markServerRead: async (id) => events.push(["readServer", id]),
    markChannelRead: async (id) => events.push(["readChannel", id]),
  };
  const modules = {
    "react-native": { Alert: { alert: (title, message, buttons) => alerts.push({ title, message, buttons }) } },
    "@react-navigation/native": {
      useNavigation: () => ({ navigate: (...args) => events.push(["navigate", ...args]) }),
    },
    "@refract-chat/sdk": sdk,
    "../contexts/DataContext": { useData: () => data },
    "../contexts/SessionContext": { useSession: () => session },
    "../lib/serverSettings": settings,
  };
  const require = (name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  };
  const serverExports = {};
  const channelExports = {};
  serverHook(require, serverExports);
  channelHook(require, channelExports);
  return {
    server,
    session,
    events,
    alerts,
    serverMenu: () => serverExports.useServerMenu(server, () => events.push(["closeSwitcher"])),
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

test("server long press keeps mark-as-read and only opens permitted settings after closing the switcher", () => {
  const state = app();
  state.serverMenu()();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Mark all as read", "Cancel"],
  );
  state.choose("Mark all as read");
  assert.deepEqual(state.events, [["readServer", 7]]);

  state.server.members[0].roles = [role("manage_server")];
  state.serverMenu()();
  state.choose("Server settings");
  assert.deepEqual(state.events.slice(1), [["closeSwitcher"], ["navigate", "ServerSettings", { serverId: 7 }]]);

  state.server.members[0].roles = [];
  state.serverMenu()();
  assert.equal(
    state.buttons.some((button) => button.text === "Server settings"),
    false,
  );
});

test("server long press offers Invite people to those who may invite, there and on a copy held elsewhere", () => {
  const state = app(["create_invites"]);
  state.serverMenu()();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Mark all as read", "Invite people", "Cancel"],
  );
  state.choose("Invite people");
  assert.deepEqual(state.events, [["closeSwitcher"], ["navigate", "InvitePeople", { serverId: 7 }]]);

  // the owner of a copy elsewhere decides, from the roles it gave this user
  state.server.instance = "remote.example";
  state.serverMenu()();
  assert.ok(state.buttons.some((button) => button.text === "Invite people"));
  state.server.members[0].roles = [];
  state.session.user.instanceRole = "ADMIN";
  state.serverMenu()();
  assert.equal(
    state.buttons.some((button) => button.text === "Invite people"),
    false,
  );
  delete state.server.instance;
  state.serverMenu()();
  assert.ok(state.buttons.some((button) => button.text === "Invite people"));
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
  state.serverMenu()();
  assert.deepEqual(
    state.buttons.map((button) => button.text),
    ["Mark all as read", "Cancel"],
  );
});
