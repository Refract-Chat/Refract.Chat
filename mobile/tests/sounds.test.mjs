import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import { ConnectionState, RoomEvent, Track } from "livekit-client";
import ts from "typescript";
import { callSoundsBetween, callSoundState, notificationVolume, shouldChimeForMessage } from "../src/lib/sounds.ts";

const frontendAudio = new URL("../../frontend/public/audio/", import.meta.url);
const mobileAudio = new URL("../assets/audio/", import.meta.url);

test("every frontend sound is bundled unchanged, under a valid Android resource name", async () => {
  const filenames = (await readdir(frontendAudio)).filter((filename) => filename.endsWith(".wav")).sort();
  const bundled = (await readdir(mobileAudio)).sort();
  assert.deepEqual(bundled, filenames.map((filename) => filename.replaceAll("-", "_")).sort());
  for (const filename of filenames) {
    const nativeFilename = filename.replaceAll("-", "_");
    assert.match(nativeFilename, /^[a-z][a-z0-9_]*\.wav$/);
    assert.deepEqual(
      await readFile(new URL(nativeFilename, mobileAudio)),
      await readFile(new URL(filename, frontendAudio)),
      `${filename} differs from the frontend's; run yarn sync:sounds`,
    );
  }
  // the player loads each one (appAudio imports native modules, so it's read rather than run)
  const player = await readFile(new URL("../src/lib/appAudio.ts", import.meta.url), "utf8");
  const required = [...player.matchAll(/require\("\.\.\/\.\.\/assets\/audio\/([^"]+)"\)/g)].map(([, name]) => name);
  assert.deepEqual(required.sort(), bundled);
});

test("outgoing ringback plays once, stops on answer and unmount, and follows the call-sound preference", async () => {
  const played = [];
  const effects = [];
  const refs = [];
  let effectIndex = 0;
  let refIndex = 0;
  let call = {
    status: "idle",
    participants: [],
    incomingCall: null,
    outgoingCallChannelId: 42,
    audioSessionActive: false,
  };
  let preferences = {};
  const modules = {
    react: {
      useRef: (initial) => (refs[refIndex++] ??= { current: initial }),
      useEffect: (effect, dependencies) => {
        const index = effectIndex++;
        const previous = effects[index];
        if (previous && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return;
        previous?.cleanup?.();
        effects[index] = { dependencies, cleanup: effect() };
      },
    },
    "../contexts/CallContext": { useCall: () => call },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences }) },
    "../lib/appAudio": {
      appAudio: {
        play: (sound, options) => played.push({ action: "play", sound, options }),
        stop: (sound) => played.push({ action: "stop", sound }),
      },
    },
    "../lib/sounds": { callSoundsBetween, callSoundState },
  };
  const source = new URL("../src/hooks/useCallSounds.ts", import.meta.url);
  const { outputText } = ts.transpileModule(await readFile(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  const render = () => {
    effectIndex = 0;
    refIndex = 0;
    exports.useCallSounds();
  };
  render();
  render();
  assert.deepEqual(played, [{ action: "play", sound: "ringback", options: { loop: true } }]);
  call = { ...call, outgoingCallChannelId: null };
  render();
  assert.deepEqual(played.at(-1), { action: "stop", sound: "ringback" });
  const afterAnswer = played.length;
  preferences = { enableCallRinging: false };
  call = { ...call, outgoingCallChannelId: 43 };
  render();
  assert.equal(played.length, afterAnswer);
  preferences = { enableCallRinging: true };
  render();
  assert.deepEqual(played.at(-1), { action: "play", sound: "ringback", options: { loop: true } });
  effects.forEach(({ cleanup }) => cleanup?.());
  assert.deepEqual(played.at(-1), { action: "stop", sound: "ringback" });
});

const participant = (identity, { isLocal = false, screen = null, hasEntranceSound = false } = {}) => ({
  identity,
  isLocal,
  screen,
  hasEntranceSound,
});

test("call sounds follow others joining, leaving and sharing their screen, once per kind", () => {
  const before = callSoundState([participant("me", { isLocal: true }), participant("a"), participant("b")]);
  assert.deepEqual(callSoundsBetween(before, before), []);
  assert.deepEqual(
    callSoundsBetween(
      before,
      callSoundState([participant("me", { isLocal: true }), participant("b"), participant("c"), participant("d")]),
    ),
    ["voiceJoin", "voiceLeave"],
  );
  const sharing = callSoundState([
    participant("me", { isLocal: true }),
    participant("a", { screen: {} }),
    participant("b"),
  ]);
  assert.deepEqual(callSoundsBetween(before, sharing), ["streamStart"]);
  assert.deepEqual(callSoundsBetween(sharing, before), ["streamStop"]);
  // your own arrival is the join sound, not someone else's
  assert.deepEqual(callSoundsBetween(callSoundState([]), callSoundState([participant("me", { isLocal: true })])), []);
});

test("entrance clips preserve the join cue, once for simultaneous arrivals", () => {
  const before = callSoundState([participant("me", { isLocal: true })]);
  const withEntrance = callSoundState([
    participant("me", { isLocal: true }),
    participant("entrance", { hasEntranceSound: true }),
  ]);
  assert.deepEqual(callSoundsBetween(before, withEntrance), ["voiceJoin"]);
  assert.deepEqual(callSoundsBetween(withEntrance, before), ["voiceLeave"]);
  assert.deepEqual(
    callSoundsBetween(
      before,
      callSoundState([participant("entrance", { hasEntranceSound: true }), participant("ordinary")]),
    ),
    ["voiceJoin"],
  );
});

test("mobile reports only visible shares, clears hidden views and quietly answers reconnect syncs", async () => {
  const room = new EventEmitter();
  const navigation = new EventEmitter();
  const app = new EventEmitter();
  const messages = [];
  const screen = { isSubscribed: true, track: {}, isMuted: false };
  const sharer = {
    identity: "host",
    getTrackPublication: (source) => (source === Track.Source.ScreenShare ? screen : undefined),
  };
  room.state = ConnectionState.Connecting;
  room.localParticipant = {
    permissions: { canPublishData: false },
    publishData: async (payload, options) => {
      assert.equal(options.topic, "refract.stream-viewers");
      assert.equal(options.reliable, true);
      messages.push({ ...JSON.parse(new TextDecoder().decode(payload)), to: options.destinationIdentities });
    },
  };
  room.remoteParticipants = new Map([
    ["host", sharer],
    ["unsubscribed", { identity: "unsubscribed", getTrackPublication: () => ({ ...screen, isSubscribed: false }) }],
    ["muted", { identity: "muted", getTrackPublication: () => ({ ...screen, isMuted: true }) }],
  ]);
  let route = { name: "VoiceStage", params: { channelId: 7 } };
  let cleanup;
  const modules = {
    react: { useEffect: (effect) => (cleanup = effect()) },
    "react-native": {
      AppState: {
        currentState: "active",
        addEventListener: (event, listener) => {
          app.on(event, listener);
          return { remove: () => app.off(event, listener) };
        },
      },
    },
    "livekit-client": { ConnectionState, RoomEvent, Track },
    "../contexts/CallContext": { useCall: () => ({ room, channelId: 7 }) },
    "../navigation/ref": {
      navigationRef: {
        isReady: () => true,
        getCurrentRoute: () => route,
        addListener: (event, listener) => {
          navigation.on(event, listener);
          return () => navigation.off(event, listener);
        },
      },
    },
  };
  const source = new URL("../src/hooks/useStreamViewerReporting.ts", import.meta.url);
  const { outputText } = ts.transpileModule(await readFile(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  exports.useStreamViewerReporting();
  const last = () => messages.at(-1);
  const connection = (state) => {
    room.state = state;
    room.emit(RoomEvent.ConnectionStateChanged, state);
  };
  connection(ConnectionState.Connected);
  assert.equal(messages.length, 0, "a connected but unauthorized participant must not send data");
  room.localParticipant.permissions.canPublishData = true;
  room.emit(RoomEvent.ParticipantPermissionsChanged);
  assert.deepEqual(last(), { watching: ["host"], sync: true, to: undefined });
  room.emit(RoomEvent.TrackSubscribed);
  assert.equal(messages.length, 1, "duplicate track updates do not repeat viewer announcements");

  route = { name: "Channel", params: { channelId: 7 } };
  navigation.emit("state");
  assert.deepEqual(last(), { watching: [], to: undefined });
  room.emit(
    RoomEvent.DataReceived,
    new TextEncoder().encode(JSON.stringify({ watching: [], sync: true })),
    sharer,
    undefined,
    "refract.stream-viewers",
  );
  assert.deepEqual(last(), { watching: [], snapshot: true, to: ["host"] });
  route = { name: "VoiceStage", params: { channelId: 99 } };
  navigation.emit("state");
  assert.equal(messages.length, 3, "looking at another channel does not watch the current call");
  route = { name: "VoiceStage", params: { channelId: 7 } };
  navigation.emit("state");
  assert.deepEqual(last(), { watching: ["host"], to: undefined });
  app.emit("change", "background");
  assert.deepEqual(last(), { watching: [], to: undefined });
  app.emit("change", "active");
  assert.deepEqual(last(), { watching: ["host"], to: undefined });

  screen.isSubscribed = false;
  room.emit(RoomEvent.TrackUnsubscribed);
  assert.deepEqual(last(), { watching: [], to: undefined });
  screen.isSubscribed = true;
  room.emit(RoomEvent.TrackSubscribed);
  const beforeDisconnect = messages.length;
  connection(ConnectionState.Reconnecting);
  connection(ConnectionState.Disconnected);
  assert.equal(messages.length, beforeDisconnect, "nothing is published over a disconnected room");
  connection(ConnectionState.Connected);
  assert.deepEqual(last(), { watching: ["host"], sync: true, to: undefined });

  cleanup();
  assert.deepEqual(last(), { watching: [], to: undefined });
  assert.deepEqual(room.eventNames(), []);
  assert.deepEqual(navigation.eventNames(), []);
  assert.deepEqual(app.eventNames(), []);
});

test("the notification volume is the web's percentage, full when unset", () => {
  assert.equal(notificationVolume(undefined), 1);
  assert.equal(notificationVolume(Number.NaN), 1);
  assert.equal(notificationVolume(40), 0.4);
  assert.equal(notificationVolume(250), 1);
  assert.equal(notificationVolume(-5), 0);
});

const server = (changes = {}) => ({
  serverId: 2,
  muted: false,
  mutedUntil: null,
  level: "all",
  suppressEveryone: false,
  suppressRoles: false,
  ...changes,
});
const message = (changes = {}) => ({ createdBy: 5, ...changes });
const context = (changes = {}) => ({
  userId: 7,
  serverId: 2,
  authorMuted: false,
  onScreen: false,
  serverMessages: "all",
  ...changes,
});

test("a message chimes under the web's notification rules", () => {
  assert.equal(shouldChimeForMessage(message(), context()), true);
  assert.equal(shouldChimeForMessage(message(), context({ serverId: null })), true);
  // your own, a muted person's, or in the conversation you're looking at
  assert.equal(shouldChimeForMessage(message({ createdBy: 7 }), context()), false);
  assert.equal(shouldChimeForMessage(message(), context({ authorMuted: true })), false);
  assert.equal(shouldChimeForMessage(message(), context({ onScreen: true })), false);
  // addressed to other people
  assert.equal(shouldChimeForMessage(message({ mentionUserIds: [8] }), context({ serverId: null })), false);
  // the server's and channel's settings
  assert.equal(shouldChimeForMessage(message(), context({ server: server({ muted: true }) })), false);
  assert.equal(shouldChimeForMessage(message(), context({ channel: { channelId: 10, level: "nothing" } })), false);
  const mentionsOnly = context({ server: server({ level: "mentions" }) });
  assert.equal(shouldChimeForMessage(message(), mentionsOnly), false);
  assert.equal(shouldChimeForMessage(message({ mentionUserIds: [7], mentionDirectUserIds: [7] }), mentionsOnly), true);
});

test("the phone's server message choice also applies to foreground sounds", () => {
  const ordinary = message();
  const mention = message({ mentionUserIds: [7], mentionDirectUserIds: [7] });
  assert.equal(shouldChimeForMessage(ordinary, context({ serverMessages: "all" })), true);
  const mentionsOnly = context({ serverMessages: "mentions" });
  assert.equal(shouldChimeForMessage(ordinary, mentionsOnly), false);
  assert.equal(shouldChimeForMessage(mention, mentionsOnly), true);
  assert.equal(shouldChimeForMessage(mention, context({ serverMessages: "none" })), false);
  assert.equal(
    shouldChimeForMessage(mention, context({ serverMessages: "mentions", server: server({ muted: true }) })),
    false,
  );
  assert.equal(shouldChimeForMessage(ordinary, context({ serverId: null, serverMessages: "none" })), true);
});

const welcome = (changes = {}) =>
  message({
    createdBy: null,
    author: null,
    systemType: "member_joined",
    mentionUserIds: [7],
    mentionDirectUserIds: [7],
    mentionRoleUserIds: [],
    mentionEveryone: false,
    ...changes,
  });

test("a null-author welcome chimes only for the new member under their message and mention preferences", () => {
  assert.equal(shouldChimeForMessage(welcome(), context()), true);
  assert.equal(shouldChimeForMessage(welcome(), context({ serverMessages: "mentions" })), true);
  assert.equal(shouldChimeForMessage(welcome(), context({ server: server({ level: "mentions" }) })), true);
  assert.equal(shouldChimeForMessage(welcome(), context({ userId: 8 })), false);
  assert.equal(shouldChimeForMessage(welcome({ mentionUserIds: [] }), context()), false);
  assert.equal(shouldChimeForMessage(welcome(), context({ serverMessages: "none" })), false);
});

test("welcome chimes retain open-conversation, muted server/channel and notification-level filtering", () => {
  for (const settings of [
    { onScreen: true },
    { authorMuted: true },
    { server: server({ muted: true }) },
    { server: server({ level: "nothing" }) },
    { channel: { channelId: 10, muted: true, mutedUntil: null, level: "all" } },
    { channel: { channelId: 10, muted: false, mutedUntil: null, level: "nothing" } },
  ])
    assert.equal(shouldChimeForMessage(welcome(), context(settings)), false, JSON.stringify(settings));
});

test("only recognized server welcome events bypass a missing author, preserving ordinary deleted-user sound rules", () => {
  for (const event of [
    message({ createdBy: null, author: null }),
    welcome({ systemType: null }),
    welcome({ systemType: "unknown_event" }),
    welcome({ createdBy: undefined }),
  ])
    assert.equal(shouldChimeForMessage(event, context()), false);
  assert.equal(shouldChimeForMessage(welcome(), context({ serverId: null })), false);
  assert.equal(shouldChimeForMessage(message({ createdBy: null, author: { id: 5 } }), context()), true);
});
