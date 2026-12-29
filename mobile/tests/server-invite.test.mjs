import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import { splitContent } from "../src/lib/messageContent.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const tick = () => new Promise(setImmediate);
const visit = (node) =>
  node && typeof node === "object" ? [node, ...(node.props?.children ?? []).flatMap(visit)] : [];
const preview = {
  code: "Ab3dE5gH7j",
  server: { id: 72, name: "Remote lounge", description: null, icon: null, banner: null, memberCount: 3 },
  inviter: { id: 2, username: "remote friend" },
  expiresAt: null,
  isMember: false,
};
function load(relative, modules) {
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

function card(t, { instance = null, invite = preview, friends = [] } = {}) {
  const calls = [];
  const joins = [];
  const session = { user: { id: 1 }, instanceUrl: "https://local.test" };
  const data = {
    servers: [],
    friends,
    selectServer: (id) => calls.push(["select", id]),
    refresh: async () => calls.push(["refresh"]),
  };
  const link = { code: preview.code, instance, text: `https://${instance ?? "local.test"}/invite/${preview.code}` };
  let InviteLinkCard;
  const renderer = createHookRenderer(() => InviteLinkCard({ link }));
  ({ InviteLinkCard } = load("../src/components/InviteLinkCard.tsx", {
    react: renderer.react,
    "react-native": { View: "View" },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        server: {
          getInviteLink: async (...args) => {
            calls.push(["preview", ...args]);
            return { invite };
          },
          joinWithInviteLink: (...args) => {
            calls.push(["join", ...args]);
            return new Promise((resolve, reject) => joins.push({ resolve, reject }));
          },
        },
      },
    },
    "../contexts/DataContext": { useData: () => data },
    "../contexts/SessionContext": { useSession: () => session },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}) },
    "../navigation/ref": {
      navigationRef: { isReady: () => true, navigate: (...args) => calls.push(["navigate", ...args]) },
    },
    "./Avatar": { Avatar: "Avatar" },
    "./Button": { Button: "Button" },
    "./MediaImage": { MediaImage: "MediaImage" },
    "./Text": { Text: "Text" },
  }));
  t.after(() => renderer.unmount());
  const settle = async () => {
    renderer.flush();
    await tick();
    renderer.flush();
  };
  return {
    calls,
    joins,
    session,
    renderer,
    settle,
    find: (type) => visit(renderer.tree).find((node) => node.type === type)?.props,
    button: (title) => visit(renderer.tree).find((node) => node.type === "Button" && node.props.title === title)?.props,
  };
}

test("an invite link is lifted out of a message's text for its card", () => {
  const { parts, invites } = splitContent(
    `join https://local.test/invite/${preview.code}`,
    undefined,
    "https://local.test/",
  );
  assert.deepEqual(parts, [{ kind: "text", text: "join " }]);
  assert.deepEqual(
    invites.map(({ code, instance }) => [code, instance]),
    [[preview.code, null]],
  );
});

test("an invite link's card joins once and opens the server after refreshing the list", async (t) => {
  const app = card(t);
  await app.settle();
  const join = app.button("Join server");
  join.onPress();
  join.onPress();
  app.joins[0].resolve({ serverId: 72 });
  await app.settle();
  assert.deepEqual(app.calls, [
    ["preview", preview.code, null],
    ["join", preview.code, null],
    ["refresh"],
    ["select", 72],
    ["navigate", "Main", { screen: "Server" }],
  ]);
  assert.ok(app.button("Open server"));
});

test("a failed join says why and can be tried again", async (t) => {
  const app = card(t);
  await app.settle();
  app.button("Join server").onPress();
  app.joins[0].reject({ code: "federation_instance_unreachable", message: "Try again later." });
  await app.settle();
  assert.ok(visit(app.renderer.tree).some((node) => node.props.children?.includes("Try again later.")));
  assert.equal(app.button("Join server").loading, false);
  app.button("Join server").onPress();
  assert.equal(app.joins.length, 2);
});

test("an invite to an unfamiliar instance is looked up only when asked", async (t) => {
  const app = card(t, { instance: "other.test" });
  await app.settle();
  assert.deepEqual(app.calls, []);
  app.button("Show invite").onPress();
  await app.settle();
  assert.deepEqual(app.calls, [["preview", preview.code, "other.test"]]);

  const known = card(t, { instance: "other.test", friends: [{ user: { id: 2, instance: "other.test" } }] });
  await known.settle();
  assert.ok(known.button("Join server"));
});

test("the card leaves out a banner that fails to load", async (t) => {
  const banner = { id: 9, url: "/api/v1/media/server_banner/b.png" };
  const app = card(t, { invite: { ...preview, server: { ...preview.server, banner } } });
  await app.settle();
  assert.deepEqual(app.find("MediaImage").media, banner);
  app.find("MediaImage").onError();
  app.renderer.flush();
  assert.equal(app.find("MediaImage"), undefined);
});

test("a join finished after switching accounts opens nothing in the new one", async (t) => {
  const app = card(t);
  await app.settle();
  app.button("Join server").onPress();
  app.session.instanceUrl = "https://another.test";
  app.joins[0].resolve({ serverId: 72 });
  // drawn again for the new account before the answer is handled
  app.renderer.flush();
  await app.settle();
  assert.equal(
    app.calls.some(([operation]) => operation === "select" || operation === "refresh"),
    false,
  );
});

test("the Invite people screen invites friends and makes a link to share", async () => {
  const calls = [];
  const copied = [];
  const shared = [];
  const refusal = (code) => ({ response: { data: { error: { code, message: code } } } });
  const fakeApi = {
    server: {
      sendInvite: async (serverId, userGuid, siteUrl) => {
        calls.push(["invite", serverId, userGuid, siteUrl]);
        if (userGuid === "user-4") throw refusal("insufficient_permissions");
        return { message: {} };
      },
      createInviteLink: async (serverId, params) => {
        calls.push(["link", serverId, params]);
        return { link: { code: "abc" } };
      },
    },
  };
  const server = { id: 7, name: "WolfDen", members: [{ userId: 1 }, { userId: 3 }] };
  const data = {
    servers: [server],
    friends: [
      { user: { id: 2, guid: "user-2", username: "pal" } },
      { user: { id: 3, guid: "user-3", username: "member" } },
      { user: { id: 4, guid: "user-4", username: "again" } },
    ],
    friendsLoaded: true,
    friendsError: null,
    loadFriends: async () => {},
  };
  let InvitePeopleScreen;
  const props = { navigation: { goBack: () => {} }, route: { params: { serverId: 7 } } };
  const renderer = createHookRenderer(() => InvitePeopleScreen(props));
  ({ InvitePeopleScreen } = load("../src/screens/InvitePeopleScreen.tsx", {
    react: renderer.react,
    "react-native": {
      ActivityIndicator: "Spinner",
      KeyboardAvoidingView: "KeyboardAvoidingView",
      ScrollView: "ScrollView",
      Share: { share: async (content) => shared.push(content) },
      View: "View",
    },
    "expo-clipboard": { setStringAsync: async (text) => copied.push(text) },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@refract-chat/sdk": { ...sdk, api: fakeApi },
    "../components/Avatar": { Avatar: "Avatar" },
    "../components/Button": { Button: "Button" },
    "../components/Icon": { Icon: "Icon" },
    "../components/Screen": { Screen: "Screen" },
    "../components/ScreenHeader": { ScreenHeader: "ScreenHeader" },
    "../components/SettingsRows": { Card: "Card", Hint: "Hint", SectionLabel: "SectionLabel" },
    "../components/Text": { Text: "Text" },
    "../components/TextField": { TextField: "TextField" },
    "../contexts/DataContext": { useData: () => data },
    "../contexts/SessionContext": { useSession: () => ({ instanceUrl: "https://chat.example.com/" }) },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../lib/format": { userDisplayName: (user) => user.displayName || user.username },
  }));
  const settle = async () => {
    renderer.flush();
    await tick();
    renderer.flush();
  };
  const nodes = () => visit(renderer.tree);
  const texts = () =>
    nodes()
      .filter((node) => node.type === "Text" || node.type === "Hint")
      .map((node) => node.props.children.filter((part) => typeof part === "string").join(""));
  const button = (title, within = renderer.tree) =>
    visit(within).find((node) => node.type === "Button" && node.props.title === title);
  const row = (userId) => nodes().find((node) => node.type === "View" && node.props.key === userId);
  await settle();

  // friends who aren't in it yet come first, and one already in it can't be invited again
  assert.deepEqual(
    nodes()
      .filter((node) => node.type === "Avatar")
      .map((node) => node.props.name),
    ["again", "pal", "member"],
  );
  assert.equal(button("Invite", row(3)), undefined);
  button("Invite", row(2)).props.onPress();
  button("Invite", row(4)).props.onPress();
  await settle();
  assert.deepEqual(calls.slice(0, 2), [
    ["invite", 7, "user-2", "https://chat.example.com/"],
    ["invite", 7, "user-4", "https://chat.example.com/"],
  ]);
  assert.equal(button("Invite", row(2)), undefined);
  assert.ok(texts().includes("Invited"));
  assert.ok(texts().includes("You can't invite people to WolfDen."));

  // a week-long link, on the instance's own address, to copy or share
  button("Make an invite link").props.onPress();
  await settle();
  assert.deepEqual(calls.at(-1), ["link", 7, { expiresInSeconds: 7 * 24 * 60 * 60, maxUses: null }]);
  assert.ok(texts().includes("https://chat.example.com/invite/abc"));
  button("Copy").props.onPress();
  button("Share").props.onPress();
  await tick();
  assert.deepEqual(copied, ["https://chat.example.com/invite/abc"]);
  assert.deepEqual(shared, [{ message: "https://chat.example.com/invite/abc" }]);

  // a server held elsewhere takes invitations to friends only
  server.instance = "remote.example";
  renderer.flush();
  assert.equal(button("Add"), undefined);
  assert.equal(button("Make an invite link"), undefined);
  assert.ok(button("Invite", row(4)));
  renderer.unmount();
});
