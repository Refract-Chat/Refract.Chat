import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import { newSendNonce } from "../src/lib/sendNonce.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const tick = () => new Promise(setImmediate);
const visit = (node) =>
  node && typeof node === "object" ? [node, ...(node.props?.children ?? []).flatMap(visit)] : [];
const pendingInvite = {
  id: 701,
  serverId: 72,
  serverName: "Remote lounge",
  serverIcon: null,
  inviterId: 2,
  inviteeId: 1,
  status: "pending",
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

function card(t, { invite = pendingInvite, userId = 1 } = {}) {
  const calls = [];
  const requests = [];
  const session = { user: { id: userId }, instanceUrl: "https://local.test" };
  const data = {
    servers: [],
    displayName: () => "remote friend",
    selectServer: (id) => calls.push(["select", id]),
    refresh: async () => {
      calls.push(["refresh"]);
      data.servers = [{ id: 72 }];
    },
  };
  const props = {
    invite,
    message: { id: 3901, channelId: 30, createdBy: 2, author: { id: 2, username: "remote friend" } },
  };
  let ServerInviteCard;
  const renderer = createHookRenderer(() => ServerInviteCard(props));
  const answer = (choice) => (id) => {
    calls.push([choice, id]);
    return new Promise((resolve, reject) => requests.push({ resolve, reject }));
  };
  ({ ServerInviteCard } = load("../src/components/ServerInviteCard.tsx", {
    react: renderer.react,
    "react-native": { Alert: { alert: (...args) => calls.push(["alert", ...args]) }, Image: "Image", View: "View" },
    "@refract-chat/sdk": {
      ...sdk,
      api: { server: { acceptInvite: answer("accept"), declineInvite: answer("decline") } },
    },
    "../contexts/DataContext": { useData: () => data },
    "../contexts/SessionContext": { useSession: () => session },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}) },
    "../lib/media": {
      mediaSource: (instanceUrl, _token, media) => (media?.url ? { uri: `${instanceUrl}${media.url}` } : null),
    },
    "../navigation/ref": {
      navigationRef: { isReady: () => true, navigate: (...args) => calls.push(["navigate", ...args]) },
    },
    "./Avatar": { Avatar: "Avatar" },
    "./Button": { Button: "Button" },
    "./MediaImage": { MediaImage: "MediaImage" },
    "./Text": { Text: "Text" },
  }));
  renderer.flush();
  t.after(() => renderer.unmount());
  return {
    calls,
    requests,
    data,
    session,
    props,
    renderer,
    button: (title) => visit(renderer.tree).find((node) => node.type === "Button" && node.props.title === title)?.props,
    answer(status) {
      requests.at(-1).resolve({ serverId: 72, invite: { ...pendingInvite, id: null, status } });
    },
  };
}

test("phone invite acceptance is single-flight and opens the local server after refreshing its new membership", async (t) => {
  const app = card(t);
  const accept = app.button("Accept");
  accept.onPress();
  accept.onPress();
  app.renderer.flush();
  assert.equal(app.button("Decline").disabled, true);
  assert.deepEqual(app.calls, [["accept", 701]]);
  app.answer("accepted");
  await tick();
  app.renderer.flush();
  assert.equal(app.button("Accept"), undefined);
  app.button("Open server").onPress();
  assert.deepEqual(app.calls, [
    ["accept", 701],
    ["refresh"],
    ["select", 72],
    ["navigate", "Main", { screen: "Server" }],
  ]);
});

test("failed remote answers retain actions for retry and decline never joins", async (t) => {
  const app = card(t);
  app.button("Accept").onPress();
  app.requests[0].reject({ code: "federation_instance_unreachable", message: "Try again later." });
  await tick();
  app.renderer.flush();
  assert.equal(app.button("Accept").disabled, false);
  assert.equal(app.calls[1][0], "alert");
  app.button("Decline").onPress();
  app.answer("declined");
  await tick();
  app.renderer.flush();
  assert.equal(app.button("Open server"), undefined);
  assert.equal(
    app.calls.some(([operation]) => operation === "refresh"),
    false,
  );
});

test("a refresh failure after acceptance reports the successful join and keeps the invite answered", async (t) => {
  const app = card(t);
  app.data.refresh = async () => {
    throw new Error("Offline");
  };
  app.renderer.flush();
  app.button("Accept").onPress();
  app.answer("accepted");
  await tick();
  app.renderer.flush();
  assert.equal(app.button("Accept"), undefined);
  assert.equal(app.calls[1][1], "Invite accepted");
});

test("the card shows its server's banner, and leaves out one that fails to load", (t) => {
  const banner = (app) => visit(app.renderer.tree).find((node) => node.type === "MediaImage")?.props;
  const app = card(t, {
    invite: { ...pendingInvite, serverBanner: { id: 9, url: "/api/v1/media/server_banner/b.png" } },
  });
  assert.deepEqual(banner(app).media, { id: 9, url: "/api/v1/media/server_banner/b.png" });
  banner(app).onError();
  app.renderer.flush();
  assert.equal(banner(app), undefined);
  // a server without one, or an older server that doesn't say, has none
  for (const invite of [{ ...pendingInvite, serverBanner: null }, pendingInvite]) {
    assert.equal(banner(card(t, { invite })), undefined);
  }
});

test("only an actual recipient with an answerable ID sees invite actions", (t) => {
  for (const options of [{ userId: 2 }, { userId: 3 }, { invite: { ...pendingInvite, id: null } }]) {
    const app = card(t, options);
    assert.equal(app.button("Accept"), undefined);
    assert.equal(app.button("Decline"), undefined);
  }
});

test("an answer completed after switching accounts cannot update the new account", async (t) => {
  const app = card(t);
  app.button("Accept").onPress();
  app.session.instanceUrl = "https://another.test";
  app.renderer.flush();
  app.answer("accepted");
  await tick();
  app.renderer.flush();
  assert.deepEqual(app.calls, [["accept", 701]]);
  assert.equal(app.button("Open server"), undefined);
});

test("mobile message history consumes invite updates only for its channel", async (t) => {
  const listeners = new Map();
  const initial = { id: 3901, channelId: 30, createdBy: 2, createdAt: 1, invite: pendingInvite };
  let useChannelMessages;
  const renderer = createHookRenderer(() => useChannelMessages(30));
  ({ useChannelMessages } = load("../src/hooks/useChannelMessages.ts", {
    react: renderer.react,
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        message: { getChannelMessages: async () => ({ items: [initial] }), getChannelPins: async () => ({ pins: [] }) },
      },
    },
    "../contexts/SessionContext": { useSession: () => ({ user: { id: 1 } }) },
    "../contexts/SocketContext": { useSocket: () => ({ socket }) },
    "../lib/diskCache": {},
    "../lib/sendNonce": { newSendNonce },
    "./useCacheOwner": { useCacheOwner: () => null },
  }));
  const socket = {
    isConnected: true,
    emit() {},
    on(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  };
  t.after(() => renderer.unmount());
  renderer.flush();
  await tick();
  renderer.flush();
  const receive = listeners.get(sdk.SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED);
  const invite = { ...pendingInvite, id: null, status: "accepted" };
  receive({ channelId: 31, messageId: 3901, invite });
  renderer.flush();
  assert.equal(renderer.tree.messages[0].invite.status, "pending");
  receive({ channelId: 30, messageId: 3901, invite });
  renderer.flush();
  assert.equal(renderer.tree.messages[0].invite.status, "accepted");
  assert.equal(renderer.tree.messages[0].inviteStatus, "accepted");
});

test("the Invite people screen invites friends and makes a link to share", async () => {
  const calls = [];
  const copied = [];
  const shared = [];
  const refusal = (code) => ({ response: { data: { error: { code, message: code } } } });
  const fakeApi = {
    server: {
      sendInvite: async (serverId, userGuid) => {
        calls.push(["invite", serverId, userGuid]);
        if (userGuid === "user-4") throw refusal("invite_already_sent");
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
    ["invite", 7, "user-2"],
    ["invite", 7, "user-4"],
  ]);
  assert.equal(button("Invite", row(2)), undefined);
  assert.ok(texts().includes("Invited"));
  assert.ok(texts().includes("You have already invited again to WolfDen."));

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
