import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import * as callPeople from "../src/lib/callPeople.ts";
import * as soundFormat from "../src/lib/soundFormat.ts";

const sourceUrl = new URL("../src/contexts/SoundboardContext.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const evaluate = runInThisContext(`(function(require, exports, setTimeout, clearTimeout) { ${outputText}\n})`, {
  filename: sourceUrl.pathname,
});
const tick = () => new Promise((done) => setImmediate(done));
// the same lookup and list every render, as the contexts give them while nobody's record changes
const userIdByGuid = (guid) => (guid === "remote" ? 17 : null);
const roster = [];
const liveUsers = () => roster;
const permissions = () => ({ canPublish: true, canPublishData: true, canPublishSources: [0, 1] });
const sound = { id: 8, guid: "clip-8", serverId: 4, name: "Entrance", url: "/clip.mp3", volume: 50, durationMs: 1000 };
const serverGuid = "server:host.example:11111111-1111-4111-8111-111111111111";

// the first bytes of each container, as the instance accepts them at upload
const MP3 = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
const OGG = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0]);

function app({
  entrance = null,
  granted = true,
  muted = false,
  loadPeers = null,
  attributes = {},
  clip = MP3,
  platform = "ios",
} = {}) {
  const slots = [];
  const files = new Map();
  const downloaded = [];
  const listeners = new Map();
  const players = [];
  const published = [];
  const timers = new Map();
  const remoteLevels = [];
  let peerSettings = [{ peerId: 17, soundboardMuted: muted }];
  const socketListeners = new Map();
  const session = { instanceUrl: "https://instance.test", token: "test", user: { id: 1 } };
  let cursor = 0;
  let queued = [];
  let timerId = 0;
  let value;
  const state = {
    room: null,
    channel: { type: sdk.ChannelType.SERVER_VOICE, serverId: 4 },
    status: "connected",
    deafened: false,
  };
  const preferences = { soundboardVolume: 80, entranceSounds: entrance ? { 4: entrance } : {} };
  const remoteTrack = { isMuted: false, mediaStreamTrack: { enabled: true } };
  const remote = {
    identity: "remote",
    // their id on the instance hosting the call; here they are 17, and 99 is someone else
    metadata: JSON.stringify({ userId: 99 }),
    attributes: { [sdk.ENTRANCE_SOUND_ATTRIBUTE]: "8" },
    permissions: permissions(),
    setVolume: (...args) => remoteLevels.push(args),
    getTrackPublication: () => ({ track: remoteTrack }),
  };
  const room = {
    state: "connected",
    localParticipant: {
      identity: "local",
      permissions: granted ? permissions() : { canPublish: false },
      attributes,
      isMicrophoneEnabled: false,
      publishData: async (payload, options) =>
        published.push({ packet: JSON.parse(new TextDecoder().decode(payload)), options }),
    },
    remoteParticipants: new Map([[remote.identity, remote]]),
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
    },
    off(name, listener) {
      listeners.get(name)?.delete(listener);
    },
    emit(name, ...args) {
      listeners.get(name)?.forEach((listener) => listener(...args));
    },
  };
  state.room = room;
  const changed = (before, next) => !before || next.some((entry, index) => entry !== before[index]);
  const memo = (callback, deps) => {
    const index = cursor++;
    if (changed(slots[index]?.deps, deps)) slots[index] = { deps, value: callback() };
    return slots[index].value;
  };
  const react = {
    createContext: () => ({ Provider: "provider" }),
    useContext: () => value,
    useRef: (initial) => (slots[cursor++] ??= { current: initial }),
    useState: (initial) => {
      const index = cursor++;
      slots[index] ??= { value: initial };
      return [
        slots[index].value,
        (next) => {
          slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
        },
      ];
    },
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useEffect: (effect, deps) => {
      const index = cursor++;
      if (!changed(slots[index]?.deps, deps)) return;
      queued.push(() => {
        slots[index]?.cleanup?.();
        slots[index] = { deps, cleanup: effect() };
      });
    },
  };
  class File {
    constructor(_folder, name) {
      this.name = name;
      this.uri = `file:///${name}`;
    }
    get exists() {
      return files.has(this.name);
    }
    static async downloadFileAsync(url, file) {
      downloaded.push(url);
      files.set(file.name, clip);
      return file;
    }
    open() {
      const bytes = files.get(this.name);
      return { readBytes: async (length) => bytes.subarray(0, length), close() {} };
    }
    async move(target) {
      files.set(target.name, files.get(this.name));
      files.delete(this.name);
    }
    delete() {
      files.delete(this.name);
    }
  }
  const modules = {
    react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
    "react-native": { Platform: { OS: platform } },
    "expo-audio": {
      createAudioPlayer: (source, options) => {
        const player = {
          source,
          options,
          played: false,
          removed: false,
          addListener: (_name, listener) => {
            player.status = listener;
            return { remove: () => {} };
          },
          play: () => {
            player.played = true;
            player.sounding = true;
          },
          pause: () => {
            player.sounding = false;
          },
          // as on both platforms, forgetting a player leaves it sounding until it is released
          remove: () => {
            player.removed = true;
          },
          release: () => {
            player.sounding = false;
          },
        };
        players.push(player);
        return player;
      },
    },
    "expo-file-system": {
      File,
      Directory: class {
        create() {}
      },
      Paths: { cache: "cache" },
    },
    "livekit-client": {
      ConnectionState: { Connected: "connected" },
      RoomEvent: Object.fromEntries(
        [
          "DataReceived",
          "ParticipantPermissionsChanged",
          "ParticipantDisconnected",
          "ConnectionStateChanged",
          "TrackSubscribed",
          "ParticipantConnected",
          "TrackMuted",
          "TrackUnmuted",
        ].map((name) => [name, name]),
      ),
      Track: { Source: { Unknown: "unknown" } },
    },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        soundboard: { list: async () => ({ sounds: [sound] }) },
        peer: {
          getPeerSettings: async () => (loadPeers ? loadPeers() : { peerSettings }),
          updatePeerSetting: async (peerId, changes) => {
            const peerSetting = { peerId, ...changes };
            peerSettings = [peerSetting];
            return { peerSetting };
          },
        },
      },
    },
    "../lib/callPeople": callPeople,
    "../lib/media": { resolveMediaUrl: (instance, url) => `${instance}${url}` },
    "../lib/soundFormat": soundFormat,
    "./CallContext": { useCall: () => state },
    "./DataContext": { useData: () => ({ servers: [{ id: 4, guid: serverGuid }], userIdByGuid }) },
    "./LivePresenceContext": { useLivePresence: () => ({ liveUsers }) },
    "./PreferencesContext": { usePreferences: () => ({ preferences }) },
    "./SessionContext": { useSession: () => session },
    "./SocketContext": { useSocket: () => ({ socket }) },
  };
  const exports = {};
  const socket = {
    on: (event, listener) => {
      socketListeners.set(event, listener);
      return () => socketListeners.delete(event);
    },
  };
  evaluate(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    (callback) => {
      timers.set(++timerId, callback);
      return timerId;
    },
    (id) => timers.delete(id),
  );
  const render = (next = {}) => {
    Object.assign(state, next);
    cursor = 0;
    queued = [];
    value = exports.SoundboardProvider({ children: null }).props.value;
    queued.forEach((effect) => effect());
    return value;
  };
  render();
  return {
    render,
    get value() {
      return value;
    },
    room,
    remote,
    remoteTrack,
    players,
    published,
    files,
    downloaded,
    preferences,
    remoteLevels,
    timers,
    session,
    socketUpdate: (peerSetting) => {
      peerSettings = [peerSetting];
      socketListeners.get(sdk.SocketEventType.PEER_SETTING_UPDATED)?.({ peerSetting });
    },
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
    receive: (soundId, sequence = 1, kind, scope = {}) =>
      room.emit(
        "DataReceived",
        new TextEncoder().encode(JSON.stringify({ serverId: 4, soundId, sequence, kind, ...scope })),
        remote,
        undefined,
        sdk.SOUNDBOARD_DATA_TOPIC,
      ),
  };
}

test("entrance plays exactly once after the server authorizes this join, even while self-muted", async () => {
  const client = app({ attributes: { [sdk.ENTRANCE_SOUND_ATTRIBUTE]: "8" }, granted: false });
  await tick();
  assert.equal(client.published.length, 0);
  client.room.localParticipant.permissions = permissions();
  client.room.emit("ParticipantPermissionsChanged");
  await tick();
  assert.equal(client.published.length, 1);
  assert.equal(client.published[0].packet.soundId, 8);
  assert.equal(client.published[0].packet.serverGuid, serverGuid);
  assert.equal(client.published[0].options.topic, sdk.SOUNDBOARD_DATA_TOPIC);
  assert.equal(client.players[0].played, true);
  assert.equal(client.players[0].options.keepAudioSessionActive, true);
  client.room.emit("ParticipantPermissionsChanged");
  client.room.emit("ConnectionStateChanged");
  client.render();
  await tick();
  assert.equal(client.published.length, 1);
  client.unmount();
});

test("a join announced without an entrance ignores preferences and later changes to them", async () => {
  const client = app({ entrance: 8 });
  await tick();
  assert.equal(client.published.length, 0);
  assert.equal(client.players.length, 0);
  client.preferences.entranceSounds = { 4: 8 };
  client.render();
  client.room.emit("ParticipantPermissionsChanged");
  await tick();
  assert.equal(client.published.length, 0);
  client.unmount();
});

test("an entrance uses the host's announced sound instead of changed preferences", async () => {
  const client = app({ entrance: 99, attributes: { [sdk.ENTRANCE_SOUND_ATTRIBUTE]: "8" } });
  await tick();
  assert.equal(client.published.length, 1);
  assert.equal(client.published[0].packet.soundId, 8);
  assert.equal(client.players[0].played, true);
  client.unmount();
});

test("picker playback uses the server sound, updates deafen volume, and stops on request", async () => {
  const client = app();
  await client.value.play(sound);
  client.render();
  assert.equal(client.value.playingSoundId, 8);
  assert.equal(client.players[0].volume, 0.4);
  client.render({ deafened: true });
  assert.equal(client.players[0].volume, 0);
  assert.equal(client.remoteTrack.mediaStreamTrack.enabled, false);
  client.preferences.soundboardVolume = 25;
  client.render({ deafened: false });
  assert.equal(client.players[0].volume, 0.125);
  assert.equal(client.remoteLevels.at(-1)[1], "unknown");
  assert.equal(client.players[0].sounding, true);
  await client.value.stop();
  assert.equal(client.players[0].removed, true);
  assert.equal(client.players[0].sounding, false);
  assert.equal(client.published.at(-1).packet.soundId, null);
  assert.equal(client.published.at(-1).packet.serverGuid, serverGuid);
  assert.equal(client.timers.size, 0);
  client.unmount();
});

test("remote clips stop on permission loss and all players release when leaving", async () => {
  const client = app();
  client.receive(8);
  await tick();
  assert.equal(client.players[0].played, true);
  client.remote.permissions = { canPublish: false };
  client.room.emit("ParticipantPermissionsChanged");
  assert.equal(client.players[0].removed, true);
  client.remote.permissions = permissions();
  client.receive(8, 2);
  await tick();
  assert.equal(client.players[1].played, true);
  client.unmount();
  assert.equal(client.players[1].removed, true);
  assert.equal(client.timers.size, 0);
});

test("federated clips use the server GUID and reject a colliding local server ID", async () => {
  const client = app();
  client.receive(8, 1, undefined, { serverId: 4, serverGuid: serverGuid.replace("host.example", "other.example") });
  await tick();
  assert.equal(client.players.length, 0);
  client.receive(8, 1, undefined, { serverId: 75, serverGuid });
  await tick();
  assert.equal(client.players[0].played, true);
  await client.value.play(sound);
  assert.equal(client.published.at(-1).packet.serverGuid, serverGuid);
  client.unmount();
});

test("a clip is saved under the extension its bytes declare, which iOS needs to open it, and fetched once", async () => {
  const client = app();
  await client.value.play(sound);
  assert.equal(client.players[0].source.uri, "file:///https___instance_test_clip-8.mp3");
  assert.deepEqual([...client.files.keys()], ["https___instance_test_clip-8.mp3"]);
  await client.value.play(sound);
  assert.equal(client.players[1].played, true);
  assert.deepEqual(client.downloaded, ["https://instance.test/clip.mp3"]);
  client.unmount();
});

test("a clip iOS has no decoder for says so instead of playing nothing, and still plays on Android", async () => {
  const iphone = app({ clip: OGG });
  await assert.rejects(iphone.value.play(sound), /format iPhones can't play/);
  assert.equal(iphone.players.length, 0);
  iphone.unmount();
  const android = app({ clip: OGG, platform: "android" });
  await android.value.play(sound);
  assert.equal(android.players[0].source.uri, "file:///https___instance_test_clip-8.ogg");
  assert.equal(android.players[0].played, true);
  android.unmount();
  const unknown = app({ clip: new Uint8Array(12) });
  await assert.rejects(unknown.value.play(sound), /isn't an audio file/);
  assert.equal(unknown.files.size, 0, "what was fetched is not kept");
  unknown.unmount();
});

test("clip formats are told apart by their first bytes", () => {
  const bytes = (...values) => Uint8Array.from([...values, ...new Array(12).fill(0)].slice(0, 12));
  const text = (value) => bytes(...[...value].map((character) => character.charCodeAt(0)));
  assert.equal(soundFormat.soundFileExtension(text("RIFF    WAVE")), "wav");
  assert.equal(soundFormat.soundFileExtension(text("RIFF    AVI ")), null);
  assert.equal(soundFormat.soundFileExtension(text("    ftypM4A ")), "m4a");
  assert.equal(soundFormat.soundFileExtension(text("fLaC")), "flac");
  assert.equal(soundFormat.soundFileExtension(bytes(0x1a, 0x45, 0xdf, 0xa3)), "webm");
  assert.equal(soundFormat.soundFileExtension(bytes(0xff, 0xfb, 0x90)), "mp3");
  assert.equal(soundFormat.soundFileExtension(bytes(0xff, 0xf1, 0x50)), "aac");
  assert.equal(soundFormat.soundFileExtension(MP3.subarray(0, 8)), null, "too short to tell");
  assert.ok(soundFormat.playsOnIos("m4a") && !soundFormat.playsOnIos("ogg") && !soundFormat.playsOnIos("webm"));
  for (const extension of ["wav", "m4a", "flac", "webm", "mp3", "aac", "ogg"]) {
    assert.ok(soundFormat.SOUND_FILE_EXTENSIONS.includes(extension), `${extension} is looked for in the cache`);
  }
});

test("native decode errors release players and playback cannot cross servers", async () => {
  const client = app();
  await assert.rejects(client.value.play({ ...sound, serverId: 5 }), /another server/);
  assert.equal(client.published.length, 0);
  await client.value.play(sound);
  client.players[0].status({ error: "unsupported codec" });
  assert.equal(client.players[0].removed, true);
  assert.equal(client.timers.size, 0);
  client.unmount();
});

test("peer soundboard mute blocks manual data and desktop audio while entrance data still plays", async () => {
  const client = app({ muted: true });
  await tick();
  client.render();
  assert.equal(client.value.isPeerMuted(17), true);
  assert.equal(client.remoteTrack.mediaStreamTrack.enabled, false);
  client.receive(8);
  await tick();
  assert.equal(client.players.length, 0);
  client.receive(8, 2, "entrance");
  await tick();
  assert.equal(client.players.length, 1);
  assert.equal(client.players[0].played, true);
  assert.ok(Math.abs(client.players[0].volume - 0.3) < 1e-9);
  client.receive(8, 3);
  await tick();
  assert.equal(client.players[0].removed, false);
  await client.value.setPeerMuted(17, false);
  client.render();
  assert.equal(client.remoteTrack.mediaStreamTrack.enabled, true);
  client.receive(8, 4);
  await tick();
  assert.equal(client.players.length, 2);
  assert.equal(client.players[1].played, true);
  client.unmount();
});

test("muting during a manual clip stops it immediately, and socket changes apply to future clips", async () => {
  const client = app();
  await tick();
  client.render();
  client.receive(8);
  await tick();
  assert.equal(client.players[0].played, true);
  await client.value.setPeerMuted(17, true);
  client.render();
  assert.equal(client.players[0].removed, true);
  client.socketUpdate({ peerId: 17, soundboardMuted: false });
  await tick();
  client.render();
  client.receive(8, 2);
  await tick();
  assert.equal(client.players[1].played, true);
  client.unmount();
});

test("a mute saved while settings load preserves other peers and wins over the old snapshot", async () => {
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const client = app({ loadPeers: () => pending });
  await client.value.setPeerMuted(17, true);
  resolve({
    peerSettings: [
      { peerId: 17, soundboardMuted: false },
      { peerId: 29, soundboardMuted: true },
    ],
  });
  await tick();
  client.render();
  assert.equal(client.value.isPeerMuted(17), true);
  assert.equal(client.value.isPeerMuted(29), true);
  client.unmount();
});

test("refreshing a session token keeps existing mutes until the replacement list arrives", async () => {
  let calls = 0;
  const client = app({
    loadPeers: () =>
      ++calls === 1
        ? Promise.resolve({ peerSettings: [{ peerId: 17, soundboardMuted: true }] })
        : new Promise(() => {}),
  });
  await tick();
  client.render();
  assert.equal(client.value.isPeerMuted(17), true);
  client.session.token = "refreshed";
  client.render();
  client.render();
  assert.equal(client.value.isPeerMuted(17), true);
  assert.equal(client.remoteTrack.mediaStreamTrack.enabled, false);
  client.unmount();
});

test("entrance headroom survives notification overlap, volume changes and deafening", async () => {
  const client = app({ attributes: { [sdk.ENTRANCE_SOUND_ATTRIBUTE]: "8" } });
  try {
    await tick();
    assert.ok(Math.abs(client.players[0].volume - 0.3) < 1e-9);
    client.preferences.soundboardVolume = 100;
    client.render();
    assert.equal(client.players[0].volume, 0.375);
    client.render({ deafened: true });
    assert.equal(client.players[0].volume, 0);
    client.render({ deafened: false });
    assert.equal(client.players[0].volume, 0.375);
  } finally {
    client.unmount();
  }
});
