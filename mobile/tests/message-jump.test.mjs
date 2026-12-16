import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import * as sdk from "@refract-chat/sdk";
import ts from "typescript";
import { findMessageForJump } from "../src/lib/messageJump.ts";
import { newSendNonce } from "../src/lib/sendNonce.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const PAGE = sdk.MESSAGE_PAGE_SIZE;

function source({ cached = [], latest = [], older = [] } = {}) {
  const calls = [];
  return {
    calls,
    getMessages: () => cached,
    isCurrent: () => true,
    loadLatest: async () => {
      calls.push("latest");
      return latest;
    },
    loadOlder: async () => {
      calls.push("older");
      return older.shift() ?? [];
    },
  };
}

test("a notification for a newer message refreshes before searching old cached history", async () => {
  const history = source({ cached: [{ id: 10 }], latest: [{ id: 11 }, { id: 10 }] });
  assert.equal(await findMessageForJump(11, history), "found");
  assert.deepEqual(history.calls, ["latest"]);
  assert.deepEqual(history.getMessages(), [{ id: 10 }], "a React render is not required to see the fetched target");
});

test("a cold-start notification already in the initial page does not fetch again", async () => {
  const history = source({ cached: [{ id: 11 }] });
  assert.equal(await findMessageForJump(11, history), "found");
  assert.deepEqual(history.calls, []);
});

test("older notification targets remain reachable after refreshing the newest page", async () => {
  const history = source({ latest: [{ id: 30 }], older: [[{ id: 20 }], [{ id: 10 }]] });
  assert.equal(await findMessageForJump(10, history), "found");
  assert.deepEqual(history.calls, ["latest", "older", "older"]);
});

test("a missing message is only reported after a successful history search", async () => {
  const history = source({ latest: [{ id: 30 }], older: [[{ id: 20 }], []] });
  assert.equal(await findMessageForJump(10, history), "missing");
  assert.deepEqual(history.calls, ["latest", "older", "older"]);
});

test("network failures and real access errors propagate instead of claiming the message is missing", async () => {
  for (const failure of [new Error("Offline"), { code: "insufficient_permissions" }, { code: "message_not_found" }]) {
    for (const method of ["loadLatest", "loadOlder"]) {
      const history = source();
      history[method] = async () => {
        throw failure;
      };
      await assert.rejects(findMessageForJump(10, history), (caught) => caught === failure);
    }
  }
});

test("leaving a channel or opening another notification cancels an outstanding search", async () => {
  for (const method of ["loadLatest", "loadOlder"]) {
    let current = true;
    const history = source();
    history.isCurrent = () => current;
    history[method] = async () => {
      current = false;
      return [{ id: 10 }];
    };
    assert.equal(await findMessageForJump(10, history), "cancelled");
  }
});

test("a cancelled jump does not fetch and history searches remain bounded", async () => {
  const cancelled = source();
  cancelled.isCurrent = () => false;
  assert.equal(await findMessageForJump(10, cancelled), "cancelled");
  assert.deepEqual(cancelled.calls, []);

  const history = source({ older: Array.from({ length: 12 }, () => [{ id: 20 }]) });
  assert.equal(await findMessageForJump(10, history), "missing");
  assert.equal(history.calls.filter((call) => call === "older").length, 10);
});

const hookUrl = new URL("../src/hooks/useChannelMessages.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(hookUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluateHook = runInThisContext(`(function(require, exports) { ${outputText}\n})`, {
  filename: hookUrl.pathname,
});

function channelMessages(getChannelMessages) {
  // Keep rendering deferred to reproduce a tap continuing before React has rendered fetched messages.
  const modules = {
    "react-native": { AppState: {} },
    react: {
      useCallback: (callback) => callback,
      useMemo: (calculate) => calculate(),
      useEffect: () => {},
      useRef: (current) => ({ current }),
      useState: (initial) => {
        let value = initial;
        return [
          value,
          (update) => {
            value = typeof update === "function" ? update(value) : update;
          },
        ];
      },
    },
    "@refract-chat/sdk": { ...sdk, api: { message: { getChannelMessages } } },
    "../contexts/SessionContext": { useSession: () => ({ user: { id: 7 } }) },
    "../contexts/SocketContext": { useSocket: () => ({ socket: {} }) },
    "../lib/diskCache": {},
    "../lib/sendNonce": { newSendNonce },
    "./useCacheOwner": { useCacheOwner: () => null },
  };
  const exports = {};
  evaluateHook((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports.useChannelMessages(42);
}

async function requestStarted(requests, index) {
  for (let turn = 0; turn < 20 && !requests[index]; turn++) await Promise.resolve();
  assert.ok(requests[index], `Request ${index + 1} should have started`);
}

test("a reconnect and notification tap share their latest-page request, then page from the fresh cursor", async () => {
  const requests = [];
  const hook = channelMessages(
    (channelId, params) => new Promise((resolve) => requests.push({ channelId, params, resolve })),
  );
  const reconnect = hook.reload();
  const tap = hook.loadLatest();
  assert.equal(requests.length, 1);
  const latest = Array.from({ length: PAGE }, (_, index) => ({ id: 1000 - index, createdAt: 10000 - index }));
  requests[0].resolve({ items: latest });
  assert.equal(await tap, latest);
  await reconnect;

  const older = hook.loadOlder();
  const oldest = latest.at(-1);
  assert.deepEqual(requests[1].params, { limit: PAGE, beforeTimestamp: oldest.createdAt, beforeId: oldest.id });
  assert.equal(requests[1].channelId, 42);
  const before = [{ id: oldest.id - 1, createdAt: oldest.createdAt - 1 }];
  requests[1].resolve({ items: before });
  assert.deepEqual(await older, before);
});

test("a failed refresh remains retryable and does not turn into an empty successful page", async () => {
  let attempts = 0;
  const failure = { code: "network_error" };
  const hook = channelMessages(async () => {
    if (++attempts === 1) throw failure;
    return { items: [{ id: 10, createdAt: 100 }] };
  });
  await assert.rejects(hook.loadLatest(), (caught) => caught === failure);
  assert.deepEqual(await hook.loadLatest(), [{ id: 10, createdAt: 100 }]);
  assert.equal(attempts, 2);
});

test("pagination from before a notification refresh cannot replace its cursor or report a false end of history", async () => {
  for (const staleFirst of [true, false]) {
    const requests = [];
    const hook = channelMessages(
      (channelId, params) => new Promise((resolve) => requests.push({ channelId, params, resolve })),
    );
    const page = (newest) =>
      Array.from({ length: PAGE }, (_, index) => ({ id: newest - index, createdAt: newest - index }));
    const initial = hook.loadLatest();
    requests[0].resolve({ items: page(1000) });
    await initial;

    const stale = hook.loadOlder();
    const refresh = hook.loadLatest();
    const nextOlder = hook.loadOlder();
    assert.equal(requests.length, 3, "new pagination waits for the refreshed newest page");
    if (staleFirst) {
      requests[1].resolve({ items: [] });
      await Promise.resolve();
    }
    requests[2].resolve({ items: page(3000) });
    await refresh;
    await Promise.resolve();
    const oldest = 3000 - PAGE + 1;
    assert.deepEqual(requests[3].params, { limit: PAGE, beforeTimestamp: oldest, beforeId: oldest });
    if (!staleFirst) {
      requests[1].resolve({ items: [] });
      await Promise.resolve();
    }

    const sameOlder = hook.loadOlder();
    assert.equal(requests.length, 4, "a stale completion cannot clear the current pagination request");
    const before = [{ id: oldest - 1, createdAt: oldest - 1 }];
    requests[3].resolve({ items: before });
    assert.deepEqual(await nextOlder, before);
    assert.deepEqual(await sameOlder, before);
    assert.deepEqual(await stale, before, "the original caller follows the refreshed cursor");
  }
});

test("a reconnect during an active notification search resumes after refresh instead of claiming the target is missing", async () => {
  for (const staleFails of [false, true]) {
    const requests = [];
    const hook = channelMessages(
      (channelId, params) => new Promise((resolve, reject) => requests.push({ channelId, params, resolve, reject })),
    );
    const page = (newest) =>
      Array.from({ length: PAGE }, (_, index) => ({ id: newest - index, createdAt: newest - index }));
    const jump = findMessageForJump(1500, { ...hook, isCurrent: () => true });
    requests[0].resolve({ items: page(1000) });
    // Let the jump finish its refresh and start looking backwards.
    await requestStarted(requests, 1);
    const reconnect = hook.reload();
    if (staleFails) requests[1].reject({ code: "network_error" });
    else requests[1].resolve({ items: [] });
    requests[2].resolve({ items: page(1510) });
    await reconnect;
    await requestStarted(requests, 3);
    requests[3].resolve({ items: [] });
    assert.equal(
      await jump,
      "found",
      "the refreshed target is visible before React renders, even after a stale failure",
    );
  }
});

// ---- messages our instance holds for one that can't be reached ----

/** The channel's messages as its screen has them: rendered, with a socket to hear from and a server to ask. */
const cacheOwner = { instanceUrl: "https://one.example", userId: 7 };

function openChannel(t, server, cache = null) {
  const listeners = new Map();
  const socket = {
    isConnected: true,
    emit() {},
    on(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  };
  const me = { id: 7, username: "me" };
  let useChannelMessages;
  const renderer = createHookRenderer(() => useChannelMessages(42));
  const modules = {
    react: renderer.react,
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "@refract-chat/sdk": { ...sdk, api: { message: { getChannelPins: async () => ({ pins: [] }), ...server } } },
    "../contexts/SessionContext": { useSession: () => ({ user: me }) },
    "../contexts/SocketContext": { useSocket: () => ({ socket }) },
    "../lib/diskCache": { jsonCache: (kind, owner) => (kind === "messages" && owner === cacheOwner ? cache : null) },
    "../lib/sendNonce": { newSendNonce },
    "./useCacheOwner": { useCacheOwner: () => (cache ? cacheOwner : null) },
  };
  const exports = {};
  evaluateHook((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  ({ useChannelMessages } = exports);
  t.after(() => renderer.unmount());
  return {
    get hook() {
      return renderer.flush();
    },
    hear: (event, payload) => listeners.get(event)(payload),
    async settle() {
      renderer.flush();
      for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

/** a message our instance holds for channel 42, whose own instance can't be reached */
const heldMessage = (changes = {}) => ({
  guid: "one.example:message:held",
  nonce: null,
  channelId: 42,
  content: "hello",
  replyToMessageId: null,
  isUrgent: false,
  mediaIds: [],
  domain: "far.example",
  state: "queued",
  queuedAt: 5000,
  expiresAt: 5000 + 4 * 60 * 60_000,
  ...changes,
});
const said = { id: 10, guid: "far.example:message:said", channelId: 42, createdBy: 2, content: "hi", createdAt: 100 };

test("a message for an instance that can't be reached waits in its row, and is sent again as the same message", async (t) => {
  const sends = [];
  let answer;
  const channel = openChannel(t, {
    getChannelMessages: async () => ({ items: [said], queued: [] }),
    sendMessage: async (params) => {
      sends.push(params);
      return answer(params);
    },
  });
  await channel.settle();

  answer = (params) => ({
    queued: heldMessage({ nonce: params.nonce, content: params.content, mediaIds: params.mediaIds }),
  });
  const picture = { id: 91, media: { url: "/picture.png" } };
  assert.deepEqual(await channel.hook.send("hello", { attachments: [picture] }), { error: null });
  const [first] = sends;
  assert.equal(first.queueIfUnreachable, true, "our instance is asked to hold what it can't hand over");
  assert.match(first.nonce, /^[0-9a-f]+-[0-9a-f]{16}$/);
  const [row, ...rest] = channel.hook.messages;
  assert.deepEqual(rest, [said]);
  assert.ok(row.id < 0 && row.isPending && !row.isFailed, "it is still to be sent, not failed");
  assert.equal(row.queued.domain, "far.example");
  assert.equal(row.guid, "one.example:message:held");
  assert.deepEqual(row.media, [picture.media], "the row keeps what it showed while sending");
  assert.equal(row.author.id, 7);
  assert.equal(channel.hook.slowModeUntil, null, "nothing was said in the channel yet");

  // given up on, the same row says so
  const gaveUp = heldMessage({ nonce: first.nonce, mediaIds: [91], state: "failed", message: "Out of reach." });
  channel.hear(sdk.SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED, {
    guid: gaveUp.guid,
    nonce: gaveUp.nonce,
    channelId: 42,
    state: "failed",
    queued: gaveUp,
  });
  const [failed] = channel.hook.messages;
  assert.equal(failed.id, row.id, "in its place");
  assert.ok(failed.isFailed && !failed.isPending);
  assert.equal(failed.queued.message, "Out of reach.");
  assert.deepEqual(failed.media, [picture.media]);

  // and sent again it goes as the message it always was, which the channel's instance now takes
  const stored = { id: 11, guid: gaveUp.guid, channelId: 42, createdBy: 7, content: "hello", createdAt: 6000 };
  answer = () => ({ message: stored });
  assert.equal(await channel.hook.resendQueued(failed), null);
  assert.deepEqual(sends[1], {
    channelId: 42,
    content: "hello",
    mediaIds: [91],
    replyToMessageId: null,
    urgent: undefined,
    nonce: first.nonce,
    queueIfUnreachable: true,
  });
  assert.deepEqual(channel.hook.messages, [stored, said]);
});

test("what our instance already holds for a channel comes with its latest page, and leaves once sent or discarded", async (t) => {
  const first = heldMessage({ guid: "held-first", nonce: "n-first", content: "first", queuedAt: 5000 });
  const second = heldMessage({ guid: "held-second", nonce: "n-second", content: "second", queuedAt: 6000 });
  let page = { items: [said], queued: [first, second] };
  const discards = [];
  let refusal = null;
  const channel = openChannel(t, {
    getChannelMessages: async () => page,
    discardQueuedMessage: async (channelId, guid) => {
      discards.push([channelId, guid]);
      if (refusal) throw refusal;
      return {};
    },
  });
  await channel.settle();
  const shown = () => channel.hook.messages.map((message) => message.queued?.guid ?? message.id);
  assert.deepEqual(
    shown(),
    ["held-second", "held-first", 10],
    "held from another device, or before this screen opened",
  );
  for (const row of channel.hook.messages.slice(0, 2)) {
    assert.ok(row.id < 0 && row.isPending && row.author.id === 7 && row.createdBy === 7);
  }

  // sent: the message it became takes its row's place, whichever word of it comes first
  const stored = { id: 11, guid: "held-first", channelId: 42, createdBy: 7, content: "first", createdAt: 7000 };
  const sent = { guid: "held-first", nonce: "n-first", channelId: 42, state: "sent", message: stored };
  channel.hear(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, { message: stored });
  assert.deepEqual(shown(), [11, "held-second", 10]);
  channel.hear(sdk.SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED, sent);
  assert.deepEqual(shown(), [11, "held-second", 10]);
  // another channel's is not this one's
  channel.hear(sdk.SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED, {
    guid: "held-second",
    nonce: "n-second",
    channelId: 43,
    state: "discarded",
  });
  assert.deepEqual(shown(), [11, "held-second", 10]);

  // one our instance can't discard just now stays; one already gone there just goes
  const [, row] = channel.hook.messages;
  refusal = { response: { status: 500, data: { error: { code: "internal_server_error" } } } };
  assert.equal(typeof (await channel.hook.discardQueued(row)), "string", "why it couldn't be discarded");
  assert.deepEqual(shown(), [11, "held-second", 10]);
  refusal = { response: { status: 404, data: { error: { code: "message_not_found" } } } };
  assert.equal(await channel.hook.discardQueued(row), null);
  assert.deepEqual(discards, [
    [42, "held-second"],
    [42, "held-second"],
  ]);
  assert.deepEqual(shown(), [11, 10]);

  // a fresh page is the last word on what is held: here one held meanwhile, then nothing
  page = { items: [stored, said], queued: [heldMessage({ guid: "held-third", nonce: "n-third", queuedAt: 8000 })] };
  await channel.hook.reload();
  assert.deepEqual(shown(), ["held-third", 11, 10]);
  channel.hear(sdk.SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED, {
    guid: "held-third",
    nonce: "n-third",
    channelId: 42,
    state: "sent",
    message: { id: 12, guid: "held-third", channelId: 42, createdBy: 7, content: "hello", createdAt: 9000 },
  });
  assert.deepEqual(shown(), [12, 11, 10]);
  page = { items: [said], queued: [second] };
  await channel.hook.reload();
  page = { items: [said], queued: [] };
  await channel.hook.reload();
  assert.deepEqual(shown(), [10], "a row for one our instance no longer holds does not outlive the page");
});

// ---- the session a jump is made with ----

function evaluateSource(path, jsx = false) {
  const url = new URL(path, import.meta.url);
  const compiled = ts.transpileModule(readFileSync(url, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      ...(jsx ? { jsx: ts.JsxEmit.React } : {}),
    },
  });
  return runInThisContext(`(function(require, exports) { ${compiled.outputText}\n})`, { filename: url.pathname });
}
const evaluateSession = evaluateSource("../src/lib/session.ts");
const evaluateSessionContext = evaluateSource("../src/contexts/SessionContext.tsx", true);

const sessionToken = (name, secondsLeft = 7 * 24 * 60 * 60) => {
  const claims = { name, exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
};
const refusal = (code) => Object.assign(new Error(code), { response: { status: 401, data: { error: { code } } } });

/**
 * The app's own session code and API client, signed in to an instance that takes only `accepted` tokens.
 * `kept` is what the phone kept between launches (lib/diskCache), by kind, instance, user and key.
 */
async function signedInApp(
  refresh,
  { kept = new Map(), userId = null, offline = false, refused = false, ready = true } = {},
) {
  const first = sessionToken("first");
  const saved = { token: first, refreshToken: "sign-in", pendingLogouts: [], userId };
  const accepted = new Set(refused ? [] : [first]);
  const requests = [];
  const storage = {
    getInstanceUrl: async () => "https://chat.example.test",
    getToken: async () => saved.token,
    setToken: async (token) => void (saved.token = token),
    getRefreshToken: async () => saved.refreshToken,
    setRefreshToken: async (token) => void (saved.refreshToken = token),
    getSessionUserId: async () => saved.userId,
    setSessionUserId: async (id) => void (saved.userId = id),
    clearPushKey: async () => {},
    getPendingLogouts: async () => saved.pendingLogouts,
    setPendingLogouts: async (logouts) => void (saved.pendingLogouts = logouts),
  };
  const instance = { apiBaseUrl: (url) => `${url}/api/v1`, instanceHost: (url) => url };

  const api = new sdk.ApiService();
  api.client.defaults.adapter = async (config) => {
    const sent = String(config.headers.Authorization ?? "").replace("Bearer ", "");
    requests.push([config.url.split("?")[0], sent]);
    const open = config.url === "/instance";
    if (app.offline) throw Object.assign(new Error("Network Error"), { code: "ERR_NETWORK", config });
    if (!open && !accepted.has(sent)) throw Object.assign(refusal("unauthorized"), { config });
    const data = open ? { instanceDetails: {} } : { user: { id: 7 }, items: [{ id: 11, createdAt: 5 }], pins: [] };
    return { data, status: 200, statusText: "", headers: {}, config };
  };

  // what exchanges the sign-in's refresh token for a session
  const refreshes = [];
  class SignInClient {
    setBaseURL() {}
    setToken() {}
    auth = {
      refreshSession: async (refreshToken) => {
        refreshes.push(refreshToken);
        const token = await refresh();
        if (!app.refusesNewSessions) accepted.add(token);
        return { token };
      },
      logout: async () => ({}),
    };
  }
  const session = {};
  const sessionModules = {
    "@refract-chat/sdk": { ...sdk, ApiService: SignInClient },
    "./instance": instance,
    "./storage": { storage },
  };
  evaluateSession((name) => sessionModules[name], session);

  let wake = () => {};
  let SessionProvider;
  const renderer = createHookRenderer(() => SessionProvider({ children: null }));
  const modules = {
    react: {
      ...renderer.react,
      createContext: () => ({ Provider: "Provider" }),
      useMemo: (factory, deps) => renderer.react.useCallback(factory, deps)(),
    },
    "react-native": {
      AppState: {
        addEventListener(_event, callback) {
          wake = () => callback("active");
          return { remove() {} };
        },
      },
    },
    "@refract-chat/sdk": { ...sdk, api },
    "../lib/attachments": { clearAttachmentFiles() {} },
    "../lib/diskCache": {
      jsonCache: (kind, owner) => {
        const id = (key) => [kind, owner.instanceUrl, owner.userId, key].join("|");
        return { get: async (key) => kept.get(id(key)) ?? null, set: (key, value) => kept.set(id(key), value) };
      },
    },
    "../lib/incomingShare": { clearSharedFiles() {}, incomingShares: { discard() {} } },
    "../lib/instance": instance,
    "../lib/storage": { storage },
    "../lib/pushNotifications": {
      dismissPushNotifications: async () => {},
      endPushSession() {},
      settlePushRegistrations: async () => {},
      setPushSuppressed() {},
    },
    "../lib/session": session,
  };
  const exports = {};
  evaluateSessionContext((name) => {
    assert.ok(name in modules, `Unexpected session dependency: ${name}`);
    return modules[name];
  }, exports);
  SessionProvider = exports.SessionProvider;

  const app = {
    api,
    saved,
    accepted,
    requests,
    refreshes,
    kept,
    offline,
    refusesNewSessions: false,
    wake: () => wake(),
    get session() {
      return renderer.flush().props.value;
    },
    async until(condition, what) {
      for (let turn = 0; turn < 200 && !condition(); turn++) await new Promise((resolve) => setImmediate(resolve));
      assert.ok(condition(), what);
    },
    unmount: () => renderer.unmount(),
  };
  if (!ready) return app;
  await app.until(() => app.session.status === "signedIn", "the saved session should start the app signed in");
  assert.equal(app.session.token, first);
  return app;
}

const keptUser = (user) => new Map([["session|https://chat.example.test|7|user", user]]);

test("a phone signed in before opens on the account it kept, and stays on it while the instance can't be reached", async (t) => {
  const kept = keptUser({ id: 7, username: "kept" });
  const app = await signedInApp(async () => sessionToken("renewed"), { kept, userId: 7, offline: true });
  t.after(app.unmount);
  assert.equal(app.session.user.username, "kept");
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.session.status, "signedIn", "no connection says nothing about the sign-in");
  assert.equal(app.session.bootError, null);
  assert.equal(app.saved.refreshToken, "sign-in");

  app.offline = false;
  await app.session.refreshUser();
  await app.until(() => app.session.user.username === undefined, "connected, the account is the instance's own");
  assert.deepEqual(kept.get("session|https://chat.example.test|7|user"), { id: 7 }, "and is kept for next time");
});

test("a phone that opened on what it kept still signs out when the instance refuses the sign-in", async (t) => {
  const app = await signedInApp(
    async () => {
      throw refusal("invalid_refresh_token");
    },
    { kept: keptUser({ id: 7 }), userId: 7, refused: true, ready: false },
  );
  t.after(app.unmount);
  await app.until(() => app.session.status === "signedOut", "an ended sign-in goes back to the sign-in screen");
  assert.equal(app.session.user, null);
  assert.equal(app.saved.refreshToken, null);
});

test("without a kept account, a start still waits for the instance and says when it can't be reached", async (t) => {
  const app = await signedInApp(async () => sessionToken("renewed"), { offline: true, ready: false });
  t.after(app.unmount);
  await app.until(() => app.session.status === "unreachable", "nothing kept, nothing to open on");
  assert.match(app.session.bootError, /Couldn't reach/);
});

test("a jump made with a session the instance turns down renews it and loads the message", async (t) => {
  let answer;
  const renewed = sessionToken("renewed");
  const app = await signedInApp(() => new Promise((resolve) => (answer = () => resolve(renewed))));
  t.after(app.unmount);
  const first = app.session.token;
  // the week ran out while the app sat open in the background, whatever this phone's clock reads
  app.accepted.clear();
  app.requests.length = 0;

  const hook = channelMessages((channelId, params) => app.api.message.getChannelMessages(channelId, params));
  const jump = findMessageForJump(11, { ...hook, isCurrent: () => true });
  // what else the app asks for as it comes back, refused in the same moment
  const pins = app.api.message.getChannelPins(42);
  const user = app.api.auth.getCurrentUser();
  await app.until(() => answer, "the refused session should be renewed from the sign-in");
  await new Promise((resolve) => setImmediate(resolve));
  answer();

  assert.equal(await jump, "found", "a sign-in that is still good must not be told to sign in again");
  await Promise.all([pins, user]);
  assert.deepEqual(app.refreshes, ["sign-in"], "one renewal for everything refused together");
  assert.deepEqual(
    app.requests.filter(([url]) => url === "/message/channel/42"),
    [
      ["/message/channel/42", first],
      ["/message/channel/42", renewed],
    ],
  );
  assert.equal(app.session.token, renewed, "sockets and media requests follow the renewed session");
  assert.equal(app.session.status, "signedIn");
  assert.equal(app.saved.token, renewed);
});

test("a refused session signs out only when the sign-in has ended, not while the instance cannot be reached", async (t) => {
  let failure = Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" });
  const app = await signedInApp(async () => {
    throw failure;
  });
  t.after(app.unmount);
  app.accepted.clear();

  await assert.rejects(app.api.message.getChannelMessages(42), (caught) => caught.code === "unauthorized");
  assert.equal(app.session.status, "signedIn", "a renewal that could not be tried says nothing about the sign-in");
  assert.equal(app.saved.refreshToken, "sign-in");

  failure = refusal("invalid_refresh_token");
  await assert.rejects(app.api.message.getChannelMessages(42), (caught) => caught.code === "unauthorized");
  await app.until(() => app.session.status === "signedOut", "an ended sign-in goes back to the sign-in screen");
  assert.equal(app.session.token, null);
  assert.equal(app.saved.refreshToken, null);
});

test("an instance that turns down the session it has just issued is not asked for another each time", async (t) => {
  let issued = 0;
  const app = await signedInApp(async () => sessionToken(`renewed-${++issued}`));
  t.after(app.unmount);
  app.accepted.clear();
  app.refusesNewSessions = true;

  const unauthorized = (caught) => caught.code === "unauthorized";
  await assert.rejects(app.api.message.getChannelMessages(42), unauthorized);
  await assert.rejects(app.api.message.getChannelMessages(42), unauthorized);
  // what a socket refused at its handshake asks for, on every reconnect a new session causes
  assert.equal(await app.session.renewSession(app.session.token), null);
  assert.equal(app.refreshes.length, 1);
  assert.equal(app.session.status, "signedIn");
});

test("coming back to the app still renews a session about to run out, before anything is refused", async (t) => {
  const renewed = sessionToken("renewed");
  const app = await signedInApp(async () => renewed);
  t.after(app.unmount);
  app.wake();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(app.refreshes, [], "a session with days left is kept");

  app.saved.token = sessionToken("nearly-over", 60);
  app.wake();
  await app.until(() => app.session.token === renewed, "the app should take the renewed session");
  assert.deepEqual(app.refreshes, ["sign-in"]);
});

test("a channel opens on what was kept from last time, which the newest page replaces and is kept in turn", async (t) => {
  const kept = [{ ...said, id: 9, content: "from last time" }];
  const saves = [];
  const cache = { peek: () => undefined, get: async () => kept, set: (key, value) => saves.push([key, value]) };
  let answer;
  const channel = openChannel(t, { getChannelMessages: () => new Promise((resolve) => (answer = resolve)) }, cache);
  await channel.settle();
  assert.deepEqual(
    channel.hook.messages.map((message) => message.id),
    [9],
  );
  assert.equal(channel.hook.loading, true, "still waiting for the newest page");
  assert.deepEqual(saves, [], "nothing is kept before the instance answers");
  answer({ items: [said], queued: [] });
  await channel.settle();
  assert.deepEqual(
    channel.hook.messages.map((message) => message.id),
    [10],
  );
  assert.equal(channel.hook.loading, false);
  assert.deepEqual(saves.at(-1), ["42", [said]]);
});

test("a channel opened this session shows at once, and only sent messages are kept", async (t) => {
  const saves = [];
  const failed = { ...said, id: -1, guid: "local", isFailed: true, createdAt: 150 };
  const cache = {
    peek: () => [failed, said],
    get: t.mock.fn(async () => null),
    set: (key, value) => saves.push([key, value]),
  };
  const channel = openChannel(t, { getChannelMessages: async () => ({ items: [said], queued: [] }) }, cache);
  assert.deepEqual(
    channel.hook.messages.map((message) => message.id),
    [-1, 10],
  );
  assert.equal(cache.get.mock.callCount(), 0, "memory answers without the disk");
  await channel.settle();
  channel.hear(sdk.SocketEventType.CHANNEL_MESSAGE_ADDED, { message: { ...said, id: 11, createdAt: 200 } });
  await channel.settle();
  assert.deepEqual(
    channel.hook.messages.map((message) => message.id),
    [11, -1, 10],
    "the failed message stays on screen",
  );
  assert.deepEqual(
    saves.at(-1)[1].map((message) => message.id),
    [11, 10],
    "but is never kept",
  );
});
