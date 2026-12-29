import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import * as livekit from "livekit-client";
import * as sdk from "@refract-chat/sdk";
import ts from "typescript";

function load(source, modules) {
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  runInThisContext(`(function(require, exports, __DEV__) { ${outputText}\n})`, { filename: source.pathname })(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    false,
  );
  return exports;
}

const callPeople = load(new URL("../src/lib/callPeople.ts", import.meta.url), {});
const encryptedAudio = load(new URL("../src/lib/encryptedAudio.ts", import.meta.url), { "livekit-client": livekit });

test("in an encrypted call, nobody's audio is let through until this phone can decrypt it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [];
  // setEnabled as LiveKit's: asking for what is already asked for sends nothing
  const publication = (sid, kind = "audio", track = null) => {
    let disabled;
    return {
      sid,
      kind,
      track,
      setEnabled(enabled) {
        if (disabled === !enabled) return;
        disabled = !enabled;
        sent.push([sid, enabled]);
      },
      emitTrackUpdate: () => sent.push([sid, disabled ? "paused again" : "resumed again"]),
    };
  };
  const room = new EventEmitter();
  const already = publication("already-here");
  const camera = publication("camera", "video");
  const playing = publication("playing", "audio", {});
  room.remoteParticipants = new Map([
    ["a", { trackPublications: new Map([already, camera, playing].map((each) => [each.sid, each])) }],
  ]);
  room.localParticipant = { permissions: { canSubscribe: false } };
  let deafened = false;
  const hold = encryptedAudio.holdEncryptedAudio(room, () => deafened, 250);

  // Everyone already in the call is held as soon as the server names them, before any of their
  // audio is sent; video, and audio already decrypting, are left alone.
  room.emit(livekit.RoomEvent.SignalConnected);
  assert.deepEqual(sent, [["already-here", false]]);
  const later = publication("joined-later");
  room.emit(livekit.RoomEvent.TrackPublished, later);
  room.emit(livekit.RoomEvent.SignalConnected);
  assert.deepEqual(sent, [
    ["already-here", false],
    ["joined-later", false],
  ]);

  // The backend allowing this join to subscribe is when LiveKit forgets those pauses, so both are
  // asked for again; someone else's permissions, or a later change, leave them be.
  room.emit(livekit.RoomEvent.ParticipantPermissionsChanged, { canSubscribe: false }, { permissions: {} });
  room.emit(livekit.RoomEvent.ParticipantPermissionsChanged, { canSubscribe: false }, room.localParticipant);
  assert.equal(sent.length, 2);
  room.localParticipant.permissions = { canSubscribe: true };
  room.emit(livekit.RoomEvent.ParticipantPermissionsChanged, { canSubscribe: false }, room.localParticipant);
  assert.deepEqual(sent.slice(2), [
    ["already-here", "paused again"],
    ["joined-later", "paused again"],
  ]);
  room.emit(livekit.RoomEvent.ParticipantPermissionsChanged, { canSubscribe: true }, room.localParticipant);
  assert.equal(sent.length, 4);

  // The track arriving is when its decryptor is made, and before this phone lets the server send
  // it: the pause is asked for once more, and its audio follows a moment later.
  room.emit(livekit.RoomEvent.TrackSubscribed, {}, already);
  assert.deepEqual(sent.at(-1), ["already-here", "paused again"]);
  t.mock.timers.tick(249);
  assert.equal(sent.length, 5);
  t.mock.timers.tick(1);
  assert.deepEqual(sent.at(-1), ["already-here", true]);

  // Deafened meanwhile, they stay unheard; one that went away is never resumed.
  deafened = true;
  room.emit(livekit.RoomEvent.TrackSubscribed, {}, later);
  t.mock.timers.tick(250);
  assert.deepEqual(sent.at(-1), ["joined-later", "paused again"]);
  const gone = publication("gone");
  room.emit(livekit.RoomEvent.TrackPublished, gone);
  room.emit(livekit.RoomEvent.TrackSubscribed, {}, gone);
  room.emit(livekit.RoomEvent.TrackUnpublished, gone);
  const before = sent.length;
  t.mock.timers.tick(1000);
  assert.equal(sent.length, before);

  hold.stop();
  assert.equal(room.listenerCount(livekit.RoomEvent.TrackPublished), 0);
  assert.equal(room.listenerCount(livekit.RoomEvent.TrackSubscribed), 0);
  assert.equal(room.listenerCount(livekit.RoomEvent.ParticipantPermissionsChanged), 0);
});

function deferred() {
  let resolve;
  const promise = new Promise((yes) => (resolve = yes));
  return { promise, resolve };
}

async function until(predicate, description) {
  // No wall-clock sleeps: drain the real promise/effect chain, with a bounded
  // wait so a broken lifecycle fails with a useful assertion.
  for (let turn = 0; turn < 100; turn++) {
    if (predicate()) return;
    await nextTurn();
  }
  assert.ok(predicate(), description);
}

// Persistent React hook state and post-render effects, with updates batched into
// microtasks. Only the renderer and native/network boundaries are simulated;
// CallProvider, the SDK session owner and permission waiter execute unchanged.
function hookRenderer() {
  const hooks = [];
  let cursor = 0;
  let scheduled = false;
  let disposed = false;
  let component;
  let value;
  let pendingEffects = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  const schedule = () => {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(render);
  };
  const render = () => {
    if (disposed) return;
    scheduled = false;
    cursor = 0;
    value = component({ children: null }).props.value;
    const effects = pendingEffects;
    pendingEffects = [];
    effects.forEach(({ hook, callback }) => {
      hook.cleanup?.();
      hook.cleanup = callback();
    });
  };
  const useMemo = (factory, dependencies) => {
    const index = cursor++;
    if (!hooks[index] || !same(hooks[index].dependencies, dependencies))
      hooks[index] = { dependencies, value: factory() };
    return hooks[index].value;
  };
  return {
    react: {
      createContext: () => ({ Provider: Symbol("CallProvider") }),
      useContext: () => value,
      useState(initial) {
        const index = cursor++;
        if (!hooks[index]) hooks[index] = { value: typeof initial === "function" ? initial() : initial };
        return [
          hooks[index].value,
          (next) => {
            const current = hooks[index].value;
            const updated = typeof next === "function" ? next(current) : next;
            if (Object.is(current, updated)) return;
            hooks[index].value = updated;
            schedule();
          },
        ];
      },
      useRef(initial) {
        const index = cursor++;
        return (hooks[index] ??= { current: initial });
      },
      useMemo,
      useCallback: (callback, dependencies) => useMemo(() => callback, dependencies),
      useEffect(callback, dependencies) {
        const index = cursor++;
        const previous = hooks[index];
        if (previous && same(previous.dependencies, dependencies)) return;
        const hook = { dependencies, cleanup: previous?.cleanup };
        hooks[index] = hook;
        pendingEffects.push({ hook, callback });
      },
    },
    mount(provider) {
      component = provider;
      render();
    },
    get value() {
      return value;
    },
    dispose() {
      disposed = true;
      hooks.forEach((hook) => hook.cleanup?.());
    },
  };
}

function callFixture({
  microphonePermission = true,
  captureError = null,
  capture = null,
  configuration = null,
  channels = [],
  // this instance's ids for the people it knows, by GUID, and who its own record of the call lists
  known = {},
  roster = [],
} = {}) {
  const renderer = hookRenderer();
  const events = [];
  const rooms = [];
  const captures = [];
  const published = [];
  const voiceStates = [];
  const callHistory = [];
  let audioHolders = 0;
  class TestRoom extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.number = rooms.length;
      this.state = livekit.ConnectionState.Disconnected;
      this.remoteParticipants = new Map();
      this.localParticipant = {
        sid: `PA_${this.number}`,
        identity: "me-guid",
        metadata: JSON.stringify({ userId: 1 }),
        attributes: {},
        name: "Me",
        isMicrophoneEnabled: false,
        isCameraEnabled: false,
        connectionQuality: livekit.ConnectionQuality.Excellent,
        permissions: { canSubscribe: false, canPublish: false, canPublishSources: [] },
        getTrackPublication: () => undefined,
        setMicrophoneEnabled: async (enabled) => {
          this.localParticipant.isMicrophoneEnabled = enabled;
          this.emit(enabled ? livekit.RoomEvent.TrackUnmuted : livekit.RoomEvent.TrackMuted);
        },
        publishTrack: async (track) => {
          assert.equal(this.localParticipant.permissions.canSubscribe, true, "never publish before authorization");
          published.push({ room: this, track });
          events.push(`publish:${this.number}`);
          this.localParticipant.isMicrophoneEnabled = !track.isMuted;
          this.emit(livekit.RoomEvent.LocalTrackPublished);
        },
      };
      rooms.push(this);
    }
    async connect(url, token) {
      assert.equal(url, "wss://voice.example.test");
      assert.match(token, /^token-/);
      events.push(`connect:${this.number}`);
      this.state = livekit.ConnectionState.Connected;
      this.emit(livekit.RoomEvent.ConnectionStateChanged, this.state);
      this.emit(livekit.RoomEvent.Connected);
    }
    async disconnect() {
      events.push(`disconnect:${this.number}`);
      this.state = livekit.ConnectionState.Disconnected;
      this.emit(livekit.RoomEvent.Disconnected);
    }
    authorize() {
      this.localParticipant.permissions = {
        canSubscribe: true,
        canPublish: true,
        canPublishSources: [livekit.Track.sourceToProto(livekit.Track.Source.Microphone)],
      };
      this.emit(livekit.RoomEvent.ParticipantPermissionsChanged);
    }
  }
  const socketEvents = new EventEmitter();
  const socket = {
    on: (event, listener) => {
      socketEvents.on(event, listener);
      return () => socketEvents.off(event, listener);
    },
  };
  const user = { id: 1 };
  const settings = { cameraFacing: "user", cameraQuality: "h720", startOnSpeaker: true, noiseSuppression: true };
  const auth = load(new URL("../src/lib/rtcAuthorization.ts", import.meta.url), { "@refract-chat/sdk": sdk });
  const userIdByGuid = (guid) => known[guid] ?? null;
  const liveUsers = () => roster;
  const modules = {
    react: renderer.react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
    "react-native": {
      Platform: { OS: "android", Version: 35 },
      PermissionsAndroid: {
        PERMISSIONS: {
          RECORD_AUDIO: "microphone",
          BLUETOOTH_CONNECT: "bluetooth",
          POST_NOTIFICATIONS: "notifications",
        },
        RESULTS: { GRANTED: "granted" },
        requestMultiple: async (permissions) =>
          Object.fromEntries(
            permissions.map((permission) => [
              permission,
              permission === "microphone" && !microphonePermission ? "denied" : "granted",
            ]),
          ),
      },
      Vibration: { cancel: () => {}, vibrate: () => {} },
    },
    "@livekit/react-native": {
      AndroidAudioTypePresets: { communication: "communication" },
      AudioSession: {
        configureAudio: async () => {
          events.push("configure");
          await configuration?.promise;
        },
        startAudioSession: async () => events.push("start-audio"),
      },
    },
    "livekit-client": {
      ...livekit,
      Room: TestRoom,
      createLocalAudioTrack: async (options) => {
        captures.push(options);
        await capture?.promise;
        if (captureError) throw captureError;
        return {
          isMuted: false,
          async mute() {
            this.isMuted = true;
            events.push("mute-track");
          },
          stop: () => events.push("stop-track"),
        };
      },
    },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        live: {
          getLivekitToken: async (channelId) => ({
            serverUrl: "wss://voice.example.test",
            participantToken: `token-${channelId}`,
          }),
          releaseTemporaryAccess: async () => {},
          setVoiceState: async (channelId, state) => {
            voiceStates.push({ channelId, ...state });
            return { success: true, ...state };
          },
        },
      },
    },
    "../../modules/call-service": { startCallService: () => {}, stopCallService: () => {} },
    "../lib/appAudio": {
      appAudio: {
        beginCall: async () => {
          assert.equal(audioHolders++, 0, "a replacement must wait for previous native audio teardown");
          events.push("begin-audio");
        },
        endCall: () => {
          audioHolders--;
          events.push("end-audio");
        },
      },
    },
    "../lib/callAudioSession": { stopCallAudioSession: async () => events.push("stop-audio") },
    "../lib/format": { privateChannelName: () => "Call" },
    "../lib/pushNotifications": { areNotificationsSuppressed: () => false, dismissPushNotifications: async () => {} },
    "../lib/callHistory": {
      recordIncomingCall: async (_account, record) => {
        callHistory.push({ ...record });
      },
      finishIncomingCall: async (_account, channelId, outcome, startedAt) => {
        callHistory.push({ channelId, outcome, startedAt });
      },
    },
    "../lib/callPeople": callPeople,
    "../lib/rtcAuthorization": auth,
    "../lib/encryptedAudio": encryptedAudio,
    "../navigation/ref": { navigationRef: { isReady: () => false } },
    "./DataContext": {
      useData: () => ({
        findChannel: (id) => channels.find((channel) => channel.id === id),
        servers: [],
        userIdByGuid,
      }),
    },
    "./DeviceSettingsContext": { useDeviceSettings: () => ({ settings }) },
    "./LivePresenceContext": { useLivePresence: () => ({ liveUsers }) },
    "./SessionContext": { useSession: () => ({ user, instanceUrl: "https://chat.test" }) },
    "./SocketContext": { useSocket: () => ({ socket }) },
  };
  const { CallProvider } = load(new URL("../src/contexts/CallContext.tsx", import.meta.url), modules);
  renderer.mount(CallProvider);
  return {
    rooms,
    events,
    captures,
    published,
    voiceStates,
    socketEvents,
    callHistory,
    get value() {
      return renderer.value;
    },
    async close() {
      configuration?.resolve();
      capture?.resolve();
      renderer.value.leave();
      await until(() => audioHolders === 0 && !renderer.value.audioSessionActive, "call audio must be released");
      renderer.dispose();
    },
  };
}

test("mobile rings once, records cancellation, and treats delayed call events as missed", async () => {
  const call = callFixture();
  try {
    const startedAt = Date.now();
    const event = { channelId: 42, startedAt, caller: { id: 2, username: "Alice" } };
    call.socketEvents.emit(sdk.SocketEventType.CHANNEL_CALL_RINGING, event);
    await until(() => call.value.incomingCall?.channelId === 42, "incoming sheet should open");
    call.socketEvents.emit(sdk.SocketEventType.CHANNEL_CALL_RINGING, event);
    assert.equal(call.callHistory.length, 1, "duplicate delivery must not finish or replace the call");
    call.socketEvents.emit(sdk.SocketEventType.CHANNEL_CALL_CANCELLED, { channelId: 42 });
    await until(() => call.value.incomingCall === null, "cancelled call should stop ringing");
    assert.deepEqual(call.callHistory[1], { channelId: 42, outcome: "missed", startedAt });
    call.socketEvents.emit(sdk.SocketEventType.CHANNEL_CALL_RINGING, { ...event, startedAt: startedAt - 90_000 });
    assert.equal(call.value.incomingCall, null);
    assert.equal(call.callHistory.at(-1).outcome, "missed");
  } finally {
    await call.close();
  }
});

test("Android joins over dual-peer transport and opens its microphone only after the backend grants media", async (t) => {
  const call = callFixture();
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "the room must wait for authorization");
  assert.equal(call.rooms[0].options.singlePeerConnection, false);
  assert.deepEqual(call.events, ["begin-audio", "configure", "start-audio", "connect:0"]);
  assert.equal(call.value.audioSessionActive, true);
  assert.equal(call.captures.length, 0);
  assert.equal(call.published.length, 0);
  call.rooms[0].authorize();
  await until(() => call.published.length === 1 && call.value.micEnabled, "authorized microphone must publish");
  assert.equal(call.value.status, "connected");
  assert.equal(call.value.canSpeak, true);
  assert.equal(call.captures.length, 1);
  assert.equal(call.published[0].room, call.rooms[0]);
});

test("switching from a populated call keeps dialling the new private channel until its own peer answers", async (t) => {
  const call = callFixture({
    channels: [
      { id: 7, type: sdk.ChannelType.PRIVATE },
      { id: 8, type: sdk.ChannelType.PRIVATE },
    ],
  });
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "first room must await authorization");
  const previousRoom = call.rooms[0];
  previousRoom.authorize();
  await until(() => call.value.status === "connected", "first room must connect");
  const peer = { ...previousRoom.localParticipant, identity: "peer", metadata: JSON.stringify({ userId: 2 }) };
  previousRoom.remoteParticipants.set(peer.identity, peer);
  previousRoom.emit(livekit.RoomEvent.ParticipantConnected, peer);
  await until(() => call.value.participants.some((person) => !person.isLocal), "first room must contain a peer");

  call.value.startCall(8);
  await until(() => call.rooms.length === 2 && call.value.status === "authorizing", "second room must start joining");
  assert.equal(call.value.outgoingCallChannelId, 8, "a peer left in the previous room has not answered the new call");
  const currentRoom = call.rooms[1];
  currentRoom.authorize();
  await until(() => call.value.status === "connected", "new room must connect");
  assert.equal(call.value.outgoingCallChannelId, 8, "connecting alone must keep dialling");
  currentRoom.remoteParticipants.set(peer.identity, peer);
  currentRoom.emit(livekit.RoomEvent.ParticipantConnected, peer);
  await until(() => call.value.outgoingCallChannelId === null, "the new room's own peer must stop dialling");
});

test("a call hosted by another instance names its people by GUID, never by the host's ids in their tokens", async (t) => {
  const host = "user:host.example:11111111-1111-4111-8111-111111111111";
  const joiner = "user:third.example:22222222-2222-4222-8222-222222222222";
  const stranger = "user:third.example:33333333-3333-4333-8333-333333333333";
  const call = callFixture({ known: { [host]: 31 }, roster: [{ id: 44, guid: joiner }] });
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "the room must wait for authorization");
  const room = call.rooms[0];
  // Each token carries the id its holder has on the host. Here those numbers are other people:
  // 9 is nobody this account knows, and 1, the host's own first user, is this account itself.
  room.localParticipant.metadata = JSON.stringify({ userId: 9 });
  for (const [identity, userId] of [
    [host, 1],
    [joiner, 2],
    [stranger, 3],
  ]) {
    const peer = { ...room.localParticipant, identity, name: identity, metadata: JSON.stringify({ userId }) };
    room.remoteParticipants.set(identity, peer);
    room.emit(livekit.RoomEvent.ParticipantConnected, peer);
  }
  await until(() => call.value.participants.length === 4, "everyone in the room must be listed");
  assert.deepEqual(
    call.value.participants.map((person) => [person.identity, person.userId]),
    [
      ["me-guid", 1],
      [host, 31],
      [joiner, 44],
      [stranger, null],
    ],
    "yourself, a known member, someone only the call's list names, and someone unknown: no profile to open",
  );
});

test("people are found by GUID, and the lookup holds still until someone's id changes", () => {
  const { userGuids, callUserId } = callPeople;
  const alice = { id: 5, guid: "user:a.example:alice", activeStatus: "online" };
  const held = userGuids([alice, null, { id: 6 }, { id: 7, guid: "user:b.example:bob" }], new Map());
  assert.deepEqual(
    [...held],
    [
      ["user:a.example:alice", 5],
      ["user:b.example:bob", 7],
    ],
  );
  const away = userGuids(
    [
      { ...alice, activeStatus: "away" },
      { id: 7, guid: "user:b.example:bob" },
    ],
    held,
  );
  assert.equal(away, held, "a status change renames nobody");
  assert.notEqual(userGuids([alice], held), held, "someone gone");
  assert.notEqual(userGuids([alice, { id: 8, guid: "user:b.example:bob" }], held), held, "a copy made again");
  const lookup = (guid) => held.get(guid) ?? null;
  assert.equal(callUserId("user:b.example:bob", lookup, [{ id: 99, guid: "user:b.example:bob" }]), 7);
  assert.equal(callUserId("user:c.example:carol", lookup, [{ id: 9, guid: "user:c.example:carol" }]), 9);
  assert.equal(callUserId("user:c.example:carol", lookup, []), null);
});

test("refusing Android microphone permission still joins as a listener", async (t) => {
  const call = callFixture({ microphonePermission: false });
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "listener must wait for authorization");
  call.rooms[0].authorize();
  await until(() => call.value.status === "connected", "a refused microphone must not prevent listening");
  assert.equal(call.captures.length, 0);
  assert.equal(call.published.length, 0);
  assert.match(call.value.notice, /listening only/i);
});

test("mobile publishes its microphone and deafen state on changes and reconnects", async (t) => {
  const call = callFixture();
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "the room must wait for authorization");
  assert.equal(call.voiceStates.length, 0, "an unauthorized connection cannot report state");
  const room = call.rooms[0];
  room.authorize();
  await until(() => call.voiceStates.at(-1)?.isMuted === false, "opening the microphone must update presence");
  assert.deepEqual(call.voiceStates.at(-1), { channelId: 7, isMuted: false, isDeaf: false, participantSid: "PA_0" });

  await call.value.toggleDeafen();
  await until(() => call.voiceStates.at(-1)?.isDeaf === true, "deafening must update shared presence");
  await until(() => call.voiceStates.at(-1)?.isMuted === true, "deafening must report the muted microphone too");
  assert.deepEqual(call.voiceStates.at(-1), { channelId: 7, isMuted: true, isDeaf: true, participantSid: "PA_0" });

  await call.value.toggleMic();
  await until(
    () => call.voiceStates.at(-1)?.isMuted === false && call.voiceStates.at(-1)?.isDeaf === false,
    "unmuting while deafened must clear both indicators",
  );

  const count = call.voiceStates.length;
  call.socketEvents.emit("connect");
  await until(() => call.voiceStates.length > count, "a socket reconnect must restore current presence");
  const beforeReconnect = call.voiceStates.length;
  room.state = livekit.ConnectionState.Reconnecting;
  room.emit(livekit.RoomEvent.ConnectionStateChanged, room.state);
  await until(() => call.value.status === "reconnecting", "media reconnect must update status");
  room.localParticipant.sid = "PA_reconnected";
  room.state = livekit.ConnectionState.Connected;
  room.emit(livekit.RoomEvent.ConnectionStateChanged, room.state);
  room.emit(livekit.RoomEvent.Reconnected);
  await until(() => call.voiceStates.length > beforeReconnect, "a media reconnect must restore current presence");
  assert.equal(call.voiceStates.at(-1).participantSid, "PA_reconnected");
});

test("deafening during initial capture publishes a muted microphone", async (t) => {
  const capture = deferred();
  const call = callFixture({ capture });
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "room must await authorization");
  call.rooms[0].authorize();
  await until(() => call.captures.length === 1, "microphone capture must start");
  await call.value.toggleDeafen();
  capture.resolve();
  await until(() => call.published.length === 1, "initial microphone publication must finish");
  assert.equal(call.published[0].track.isMuted, true);
  assert.equal(call.rooms[0].localParticipant.isMicrophoneEnabled, false);
  assert.equal(call.value.deafened, true);
  assert.equal(call.value.micEnabled, false);
  assert.equal(
    call.voiceStates.some((state) => state.isDeaf && !state.isMuted),
    false,
  );
});

test("deafening closes a microphone whose earlier enable finishes late", async (t) => {
  const call = callFixture();
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "room must await authorization");
  const room = call.rooms[0];
  room.authorize();
  await until(() => call.value.micEnabled, "initial microphone must open");
  await call.value.toggleMic();
  await until(() => !call.value.micEnabled, "microphone must first be muted");

  const opening = deferred();
  let enabling = false;
  const setMicrophoneEnabled = room.localParticipant.setMicrophoneEnabled;
  room.localParticipant.setMicrophoneEnabled = async (enabled) => {
    if (enabled) {
      enabling = true;
      await opening.promise;
    }
    await setMicrophoneEnabled(enabled);
  };
  const unmute = call.value.toggleMic();
  await until(() => enabling, "unmute must be in progress");
  const deafen = call.value.toggleDeafen();
  opening.resolve();
  await Promise.all([unmute, deafen]);
  await until(() => call.value.deafened && !call.value.micEnabled, "deafen must win over the pending unmute");
  assert.equal(room.localParticipant.isMicrophoneEnabled, false);
  assert.equal(
    call.voiceStates.some((state) => state.isDeaf && !state.isMuted),
    false,
  );
});

test("undeafening restores an open microphone but preserves a prior manual mute", async (t) => {
  const call = callFixture();
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "room must await authorization");
  call.rooms[0].authorize();
  await until(() => call.value.micEnabled, "initial microphone must open");
  await call.value.toggleDeafen();
  await call.value.toggleDeafen();
  await until(() => !call.value.deafened && call.value.micEnabled, "undeafening must restore the open mic");
  await call.value.toggleMic();
  await call.value.toggleDeafen();
  await call.value.toggleDeafen();
  assert.equal(call.rooms[0].localParticipant.isMicrophoneEnabled, false);
  assert.equal(call.value.deafened, false);
});

test("mobile shows remote deafen presence alongside LiveKit mute state in the joined call", () => {
  const call = {
    channelId: 7,
    room: {},
    status: "connected",
    deafened: false,
    participants: [
      {
        identity: "me-guid",
        userId: 1,
        name: "Me",
        isLocal: true,
        micOn: true,
        isSpeaking: false,
        camera: null,
        screen: null,
      },
      {
        identity: "alice-guid",
        userId: 2,
        name: "Alice",
        isLocal: false,
        micOn: false,
        isSpeaking: true,
        camera: null,
        screen: null,
      },
    ],
  };
  const presence = [
    { id: 1, guid: "me-guid", username: "Me", isDeaf: true, isMuted: true },
    { id: 2, guid: "alice-guid", username: "Alice", isDeaf: true, isMuted: false },
  ];
  const jsx = (type, props) => ({ type, props });
  const { useVoiceUsers, VoiceUserRow } = load(new URL("../src/components/VoiceUsers.tsx", import.meta.url), {
    react: { useMemo: (factory) => factory() },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { View: "View" },
    "@refract-chat/sdk": sdk,
    "../contexts/CallContext": { useCall: () => call },
    "../contexts/DataContext": {
      useData: () => ({ displayName: (_id, _server, fallback) => fallback.username, findUser: () => null }),
    },
    "../contexts/LivePresenceContext": { useLivePresence: () => ({ liveUsers: () => presence }) },
    "../contexts/ThemeContext": {
      makeStyles: () => () => ({}),
      useTheme: () => ({ colors: { muted: "muted", accent: "accent", faint: "faint", danger: "danger" } }),
    },
    "../theme": { radius: {} },
    "./Avatar": { Avatar: "Avatar" },
    "./BotBadge": { BotBadge: "BotBadge" },
    "./Icon": { Icon: "Icon" },
    "./Text": { Text: "Text" },
    "./UserPressable": { UserPressable: "UserPressable" },
  });
  const users = useVoiceUsers(7, 10);
  assert.equal(users[0].deafened, false, "the local control takes precedence over old presence");
  assert.equal(users[0].muted, false);
  assert.equal(users[1].deafened, true, "remote deafening comes from shared presence");
  assert.equal(users[1].muted, true, "immediate LiveKit microphone state takes precedence over old presence");
  assert.equal(users[1].speaking, false, "a muted or deafened person does not show as speaking");
  const icons = [];
  const tints = [];
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object") {
      if (node.type === "Icon") {
        icons.push(node.props.name);
        tints.push(node.props.color);
      }
      visit(node.props?.children);
    }
  };
  visit(VoiceUserRow({ entry: users[1] }));
  assert.deepEqual(icons, ["mic-off", "headphone-off"]);
  assert.deepEqual(tints, ["muted", "muted"], "muted and deafened are drawn in the row's colour, as on the web");

  call.participants[1].micOn = true;
  presence[1].isDeaf = false;
  presence[1].isMuted = true;
  const muted = useVoiceUsers(7, 10)[1];
  assert.equal(muted.muted, true, "remote shared mute is visible before LiveKit updates");
  assert.equal(muted.deafened, false);
  assert.equal(muted.speaking, false, "shared mute suppresses the speaking indicator");
  icons.length = 0;
  visit(VoiceUserRow({ entry: muted }));
  assert.deepEqual(icons, ["mic-off"]);

  presence[1].isMuted = false;
  const unmuted = useVoiceUsers(7, 10)[1];
  assert.equal(unmuted.muted, false, "clearing remote shared mute restores the open microphone");
  assert.equal(unmuted.speaking, true);
  icons.length = 0;
  visit(VoiceUserRow({ entry: unmuted }));
  assert.deepEqual(icons, ["volume-2"]);

  presence[1].isAfk = true;
  for (const status of ["connected", "idle"]) {
    call.status = status;
    const away = useVoiceUsers(7, 10)[1];
    assert.equal(away.afk, true, "AFK shows in the joined call and from outside it");
    icons.length = 0;
    visit(VoiceUserRow({ entry: { ...away, speaking: false } }));
    assert.deepEqual(icons, ["keyboard-off"]);
  }

  // the web's order (VoiceStatusIcons): muted, deafened, speaking, camera, screen;
  // camera and screen take the row's colour, which is the accent only while speaking
  for (const [entry, expected] of [
    [
      { ...unmuted, video: true, screen: true },
      [
        ["volume-2", "accent"],
        ["video", "accent"],
        ["monitor", "accent"],
      ],
    ],
    [
      { ...unmuted, speaking: false, video: true, screen: true },
      [
        ["video", "muted"],
        ["monitor", "muted"],
      ],
    ],
    [
      { ...unmuted, speaking: false, muted: true, deafened: true, screen: true },
      [
        ["mic-off", "muted"],
        ["headphone-off", "muted"],
        ["monitor", "muted"],
      ],
    ],
  ]) {
    icons.length = 0;
    tints.length = 0;
    visit(VoiceUserRow({ entry }));
    assert.deepEqual(
      icons.map((name, index) => [name, tints[index]]),
      expected,
    );
  }
});

test("a native microphone capture failure leaves an authorized room connected for listening", async (t) => {
  const warning = t.mock.method(console, "warn", () => {});
  const call = callFixture({ captureError: new Error("Native microphone unavailable") });
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.value.status === "authorizing", "room must wait for authorization");
  call.rooms[0].authorize();
  await until(() => call.captures.length === 1 && call.value.notice, "capture failure must be reported");
  assert.equal(call.value.status, "connected");
  assert.equal(call.published.length, 0);
  assert.equal(call.value.error, null);
  assert.match(call.value.notice, /listening only/i);
  assert.equal(warning.mock.callCount(), 1);
});

test("leaving during native audio configuration never connects the old room and serializes the next join", async (t) => {
  const configuration = deferred();
  const call = callFixture({ configuration });
  t.after(() => call.close());
  await call.value.join(7);
  await until(() => call.events.includes("configure"), "native configuration must have started");
  call.value.leave();
  await nextTurn();
  assert.equal(call.value.status, "idle");
  assert.equal(call.value.audioSessionActive, true, "native audio remains held while preparation is pending");
  await call.value.join(8);
  await nextTurn();
  assert.equal(call.rooms.length, 1, "replacement must wait for obsolete native preparation and disposal");
  configuration.resolve();
  await until(() => call.rooms.length === 2 && call.value.status === "authorizing", "replacement room must connect");
  assert.equal(call.events.includes("connect:0"), false);
  assert.deepEqual(
    call.events.filter((event) => event.startsWith("connect:")),
    ["connect:1"],
  );
  assert.deepEqual(
    call.events.filter((event) => event.includes("audio")),
    ["begin-audio", "stop-audio", "end-audio", "begin-audio", "start-audio"],
  );
  assert.equal(call.captures.length, 0);
  call.rooms[1].authorize();
  await until(() => call.published.length === 1, "only the replacement may publish");
  assert.equal(call.published[0].room, call.rooms[1]);
});
