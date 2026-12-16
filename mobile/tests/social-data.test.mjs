import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import * as callPeople from "../src/lib/callPeople.ts";
import { isUnreadMessageFor } from "../src/lib/messageRows.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/contexts/DataContext.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });

function provider(t, { servers = [], userServers, kept = () => null } = {}) {
  const listeners = new Map();
  let session = { user: { id: 10 }, instanceUrl: "https://one.example", updateUser() {} };
  let accepted = [];
  const friendships = [];
  const outgoing = [];
  const created = { id: 50, type: sdk.ChannelType.PRIVATE, createdAt: "2026-01-01" };
  const api = {
    friends: {
      getFriends: async () => ({ friendships: accepted }),
      getIncomingFriendRequests: async () => ({ requests: [] }),
      getOutgoingFriendRequests: async () => ({ requests: outgoing }),
      sendFriendRequest: async (id) => {
        friendships.push(id);
        outgoing.push({ id: 99, user: { id } });
      },
    },
    server: {
      getUserServers: t.mock.fn(userServers ?? (async () => ({ servers }))),
      getServerChannels: t.mock.fn(async () => ({ channels: [], categories: [] })),
      updateServer: t.mock.fn(async (id, changes) => ({
        server: { ...servers.find((server) => server.id === id), ...changes },
      })),
    },
    channel: {
      getPrivateChannels: async () => ({ channels: [] }),
      createPrivateChannel: t.mock.fn(async () => ({ channel: created })),
    },
    read: { getChannelUnreadCounts: async () => ({}) },
  };
  const saves = [];
  let DataProvider;
  const renderer = createHookRenderer(() => DataProvider({ children: null }));
  const react = {
    ...renderer.react,
    createContext: () => ({ Provider: "DataProvider" }),
    useMemo: (factory, deps) => renderer.react.useCallback(factory, deps)(),
  };
  const modules = {
    react,
    "@refract-chat/sdk": { ...sdk, api },
    "../lib/callPeople": callPeople,
    "../lib/diskCache": {
      jsonCache: (kind, owner) => ({
        get: async () => kept(owner),
        set: (key, value) => saves.push({ kind, owner, key, value }),
      }),
    },
    "../lib/format": { userDisplayName: (user) => user.username },
    "../lib/messageRows": { isUnreadMessageFor },
    "../lib/storage": { storage: { getLastServerId: async () => null } },
    "./SessionContext": { useSession: () => session },
    "./SocketContext": {
      useSocket: () => ({
        socket: {
          on(event, handler) {
            const bucket = listeners.get(event) ?? new Set();
            bucket.add(handler);
            listeners.set(event, bucket);
            return () => bucket.delete(handler);
          },
        },
      }),
    },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected data dependency: ${name}`);
    return modules[name];
  }, exports);
  DataProvider = exports.DataProvider;
  renderer.flush();
  t.after(() => renderer.unmount());
  return {
    api,
    created,
    friendships,
    saves,
    get value() {
      return renderer.tree.props.value;
    },
    friends(rows) {
      accepted = rows;
    },
    switchAccount(userId = 20, instanceUrl = "https://two.example") {
      session = { ...session, user: { id: userId }, instanceUrl };
      renderer.flush();
    },
    emit(event, payload) {
      for (const callback of [...(listeners.get(event) ?? [])]) callback(payload);
    },
    async settle() {
      await new Promise(setImmediate);
      renderer.flush();
    },
  };
}

test("shared data reloads friends after mutations and socket events", async (t) => {
  const data = provider(t);
  await data.settle();
  assert.equal(data.value.friendsLoaded, true);
  await data.value.sendFriendRequest(12);
  await data.settle();
  assert.deepEqual(data.friendships, [12]);
  assert.equal(data.value.outgoingRequests[0].user.id, 12);
  data.friends([{ id: 100, user: { id: 12 } }]);
  data.emit(sdk.SocketEventType.FRIEND_ACCEPT, {});
  await data.settle();
  assert.equal(data.value.friends[0].user.id, 12);
});

test("mobile presence changes reach friends, member panels and direct chats, and clear on desktop or offline", async (t) => {
  const guid = "user:far.example:11111111-1111-4111-8111-111111111111";
  const user = { id: 12, guid, username: "mobile-friend", activeStatus: "online", mobilePlatform: null };
  const data = provider(t, { servers: [{ id: 1, members: [{ userId: 12, user }] }] });
  await data.settle();
  // a call names its people by GUID: a server's members are found by it, whichever instance they are from
  assert.equal(data.value.userIdByGuid(guid), 12);
  assert.equal(data.value.userIdByGuid(guid.replace("far.example", "other.example")), null);
  data.friends([{ id: 100, user }]);
  await data.value.loadFriends();
  data.emit(sdk.SocketEventType.CHANNEL_PRIVATE_CREATED, {
    channel: { id: 50, type: sdk.ChannelType.PRIVATE, members: [{ userId: 12, user }] },
  });
  await data.settle();
  const byGuid = data.value.userIdByGuid;

  for (const [activeStatus, mobilePlatform, expected] of [
    ["online", "ios", "ios"],
    ["online", "android", "android"],
    ["online", null, null],
    ["offline", "ios", null],
  ]) {
    data.emit(sdk.SocketEventType.USER_STATUS, {
      userId: 12,
      activeStatus,
      mobilePlatform,
      statusMessage: "Available for a chat",
      statusEmoji: null,
    });
    await data.settle();
    const records = [
      data.value.friends[0].user,
      data.value.servers[0].members[0].user,
      data.value.privateChannels[0].members[0].user,
      data.value.findUser(12, null),
    ];
    for (const record of records) {
      assert.equal(record.activeStatus, activeStatus);
      assert.equal(record.mobilePlatform, expected);
      assert.equal(record.statusMessage, "Available for a chat");
    }
  }
  assert.equal(data.value.userIdByGuid, byGuid, "a status renames nobody, so a call's people are not worked out again");
});

test("creating a chat immediately merges the shared cache without socket duplication", async (t) => {
  const data = provider(t);
  await data.settle();
  const id = await data.value.createPrivateChannel(["user-12", "user-12"]);
  await data.settle();
  assert.equal(id, 50);
  assert.deepEqual(data.api.channel.createPrivateChannel.mock.calls[0].arguments, [{ userGuids: ["user-12"] }]);
  assert.equal(data.value.findChannel(id).id, 50);
  data.emit(sdk.SocketEventType.CHANNEL_PRIVATE_CREATED, { channel: data.created });
  await data.settle();
  assert.equal(data.value.privateChannels.length, 1);
});

test("a friendship fetch started on an earlier account cannot fill the next account's cache", async (t) => {
  const data = provider(t);
  await data.settle();
  let finish;
  const previousRequest = new Promise((resolve) => {
    finish = resolve;
  });
  data.api.friends.getFriends = () => previousRequest;
  const loading = data.value.loadFriends();
  data.api.friends.getFriends = async () => ({ friendships: [{ id: 200, user: { id: 30 } }] });
  data.switchAccount();
  await data.settle();
  finish({ friendships: [{ id: 100, user: { id: 12 } }] });
  await loading;
  await data.settle();
  assert.deepEqual(
    data.value.friends.map((row) => row.user.id),
    [30],
  );
});

test("server settings save through shared data and immediately reconcile the server cache", async (t) => {
  const server = { id: 1, name: "Community", config: null, members: [{ userId: 10, roles: [] }] };
  const data = provider(t, { servers: [server] });
  await data.settle();
  const saved = { ...server, name: "New community", config: JSON.stringify({ welcomeChannelId: 30 }) };
  data.api.server.updateServer = t.mock.fn(async () => ({ server: saved }));
  const readsBefore = data.api.server.getUserServers.mock.calls.length;
  assert.equal(await data.value.updateServer(1, { name: saved.name, welcomeChannelId: 30 }), saved);
  await data.settle();
  assert.deepEqual(data.api.server.updateServer.mock.calls[0].arguments, [
    1,
    { name: saved.name, welcomeChannelId: 30 },
  ]);
  assert.deepEqual(data.value.servers, [saved]);
  assert.equal(data.api.server.getUserServers.mock.calls.length, readsBefore, "saving does not reload unrelated data");
});

test("a rejected server save keeps the shared server cache unchanged", async (t) => {
  const server = { id: 1, name: "Community", config: null, members: [] };
  const data = provider(t, { servers: [server] });
  await data.settle();
  data.api.server.updateServer = async () => {
    throw new Error("Offline");
  };
  await assert.rejects(data.value.updateServer(1, { welcomeChannelId: 30 }), /Offline/);
  await data.settle();
  assert.deepEqual(data.value.servers, [server]);
});

test("a server save cannot reconcile after switching away and back to the same account", async (t) => {
  const server = { id: 1, name: "Community", config: null, members: [] };
  const data = provider(t, { servers: [server] });
  await data.settle();
  let finish;
  data.api.server.updateServer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const saving = data.value.updateServer(1, { welcomeChannelId: 30 });
  data.switchAccount();
  await data.settle();
  data.switchAccount(10, "https://one.example");
  await data.settle();
  finish({ server: { ...server, config: JSON.stringify({ welcomeChannelId: 30 }) } });
  await assert.rejects(saving, /account changed/);
  await data.settle();
  assert.deepEqual(data.value.servers, [server]);
});

test("channel choices fetched for an old account never populate the next account's cache", async (t) => {
  const data = provider(t);
  await data.settle();
  let finish;
  data.api.server.getServerChannels = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const loading = data.value.loadServerChannels(1);
  data.switchAccount();
  await data.settle();
  finish({ channels: [{ id: 30, serverId: 1, type: sdk.ChannelType.SERVER_TEXT }], categories: [] });
  await loading;
  await data.settle();
  assert.equal(data.value.channelsByServer[1], undefined);
});

test("welcome unread and mention badges count the new member's event, not events addressed to someone else", async (t) => {
  const data = provider(t);
  await data.settle();
  const welcome = {
    id: 100,
    channelId: 30,
    serverId: 2,
    createdAt: "2026-10-31T12:00:00Z",
    createdBy: null,
    author: null,
    systemType: "member_joined",
    content: "Welcome <@user:10> to the server!",
    mentionUserIds: [10],
    mentionDirectUserIds: [10],
  };
  data.emit(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, { message: welcome });
  await data.settle();
  assert.equal(data.value.unread.channels[30], 1);
  assert.equal(data.value.unread.servers[2], 1);
  assert.equal(data.value.unread.mentions.channels[30], 1);
  assert.equal(data.value.unread.mentions.servers[2], 1);

  for (const audience of [[12], []]) {
    data.emit(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, {
      message: { ...welcome, id: welcome.id + 1, mentionUserIds: audience, mentionDirectUserIds: audience },
    });
    await data.settle();
    assert.equal(data.value.unread.channels[30], 1);
    assert.equal(data.value.unread.mentions.channels[30], 1);
  }

  data.value.setActiveChannel(30);
  data.emit(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, { message: { ...welcome, id: 103 } });
  await data.settle();
  assert.equal(data.value.unread.channels[30], 1, "viewing the welcome channel keeps its event read");
});

test("ordinary deleted-author messages retain unread behavior while own and other-audience messages stay read", async (t) => {
  const data = provider(t);
  await data.settle();
  const ordinary = { id: 100, channelId: 30, serverId: 2, createdBy: null, author: null, content: "Existing message" };
  data.emit(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, { message: ordinary });
  await data.settle();
  assert.equal(data.value.unread.channels[30], 1);
  assert.equal(data.value.unread.mentions.channels[30], undefined);
  data.emit(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, { message: { ...ordinary, id: 101, createdBy: 10 } });
  data.emit(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, {
    message: { ...ordinary, id: 102, createdBy: 12, mentionUserIds: [12], mentionDirectUserIds: [12] },
  });
  await data.settle();
  assert.equal(data.value.unread.channels[30], 1);
  assert.equal(data.value.unread.servers[2], 1);
});

const keptLists = (changes = {}) => ({
  servers: [],
  privateChannels: [],
  channelsByServer: {},
  friends: [],
  incomingRequests: [],
  outgoingRequests: [],
  ...changes,
});

test("lists kept from last time show at once, and what the instance answers replaces them and is kept", async (t) => {
  let answer;
  const keptServer = { id: 1, name: "kept" };
  const freshServer = { id: 2, name: "fresh" };
  const app = provider(t, {
    userServers: () => new Promise((resolve) => (answer = resolve)),
    kept: () =>
      keptLists({ servers: [keptServer], channelsByServer: { 1: { channels: [{ id: 9 }], categories: [] } } }),
  });
  await app.settle();
  assert.deepEqual(app.value.servers, [keptServer]);
  assert.equal(app.value.serversLoaded, true);
  assert.equal(app.value.selectedServerId, 1);
  assert.deepEqual(
    app.api.server.getServerChannels.mock.calls.map((call) => call.arguments[0]),
    [1],
    "a kept server's channels are still asked for",
  );
  assert.deepEqual(app.saves.at(-1).value.servers, [keptServer]);
  answer({ servers: [freshServer] });
  await app.settle();
  assert.deepEqual(app.value.servers, [freshServer]);
  assert.deepEqual(app.saves.at(-1), {
    kind: "home",
    owner: { instanceUrl: "https://one.example", userId: 10 },
    key: "lists",
    value: keptLists({ servers: [freshServer], channelsByServer: { 1: { channels: [], categories: [] } } }),
  });
});

test("an earlier account's kept lists never fill the next account's", async (t) => {
  let release;
  const app = provider(t, {
    kept: (owner) =>
      owner.userId === 10
        ? new Promise((resolve) => (release = () => resolve(keptLists({ servers: [{ id: 1 }] }))))
        : null,
  });
  app.switchAccount();
  release();
  await app.settle();
  assert.deepEqual(app.value.servers, []);
  assert.ok(app.saves.every(({ owner }) => owner.userId === 20));
});
