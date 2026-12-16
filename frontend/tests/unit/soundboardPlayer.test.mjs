import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import { soundboardStore } from "../../src/lib/stores/soundboardStore.ts";

function evaluate(path, modules, globals = {}) {
  const filename = new URL(path, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const names = ["require", "exports", ...Object.keys(globals)];
  const run = runInThisContext(`(function(${names.join(",")}) { ${outputText}\n})`, { filename: filename.pathname });
  const exported = {};
  run(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exported,
    ...Object.values(globals),
  );
  return exported;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const permissions = { canPublish: true, canPublishData: true, canPublishSources: [0, 1] };
const serverGuid = "server:host.example:11111111-1111-4111-8111-111111111111";
const sound = {
  id: 8,
  guid: "clip-8",
  serverId: 4,
  name: "Entrance",
  url: "/clip.mp3",
  volume: 50,
  durationMs: 1000,
};

function audio({ startError, stopUnstartedError } = {}) {
  const nodes = [];
  const sources = [];
  const node = (kind) => {
    const result = {
      kind,
      connections: [],
      disconnected: false,
      connect(target) {
        result.connections.push(target);
        return target;
      },
      disconnect() {
        result.disconnected = true;
      },
    };
    nodes.push(result);
    return result;
  };
  const streamTrack = { stop() {} };
  const context = {
    state: "running",
    currentTime: 1,
    destination: node("destination"),
    async decodeAudioData() {
      return { duration: 1 };
    },
    createMediaStreamDestination() {
      const send = node("send");
      send.stream = { getTracks: () => [streamTrack], getAudioTracks: () => [streamTrack] };
      return send;
    },
    createGain() {
      const gain = node("gain");
      gain.gain = { value: 1, setTargetAtTime() {} };
      return gain;
    },
    createBufferSource() {
      const source = node("source");
      source.context = context;
      source.start = () => {
        if (startError) throw startError;
        source.started = true;
      };
      source.stop = () => {
        if (!source.started && stopUnstartedError) throw stopUnstartedError;
        source.stopped = true;
      };
      sources.push(source);
      return source;
    },
  };
  return { context, nodes, sources };
}

function playerApp({ publishTrackError, dataError, download, clock } = {}) {
  const scene = audio();
  const { entranceSoundActivity } = evaluate("../../src/lib/entranceSoundActivity.ts", {});
  const tracks = [];
  const packets = [];
  const waits = [];
  const room = {
    localParticipant: {
      identity: "self-guid",
      permissions,
      async publishTrack() {
        if (publishTrackError) throw publishTrackError;
      },
      async unpublishTrack() {},
      async publishData(payload, options) {
        if (dataError) throw dataError;
        packets.push({ message: JSON.parse(new TextDecoder().decode(payload)), options });
      },
    },
  };
  class LocalAudioTrack {
    constructor() {
      this.mutes = 0;
      this.unmutes = 0;
      tracks.push(this);
    }
    async mute() {
      this.mutes++;
    }
    async unmute() {
      this.unmutes++;
    }
    stop() {}
  }
  const { soundboardPlayer } = evaluate(
    "../../src/lib/soundboardPlayer.ts",
    {
      "@refract-chat/sdk": sdk,
      "livekit-client": { LocalAudioTrack, Track: { Source: { Unknown: "unknown" }, sourceToProto: () => 0 } },
      "./micPipeline": { acquireVoiceAudioContext: () => ({ context: scene.context, release() {} }) },
      "./media": { getAssetUrl: ({ url }) => url },
      "./clipEnvelope": { fadeOutClip: () => 1.005, scheduleClipEnvelope() {} },
      "./soundboardNormalization": { normalizeSoundboardBuffer: (buffer) => buffer },
      "./entranceSoundActivity": { entranceSoundActivity },
      "./stores/serverStore": { serverStore: { get: () => ({ guid: serverGuid }) } },
    },
    {
      Date: clock ? { now: () => clock.now } : Date,
      fetch: async () => {
        if (download) await download;
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
      },
      setTimeout(callback, ms) {
        waits.push(ms);
        if (clock) clock.schedule(callback, ms);
        else queueMicrotask(callback);
      },
    },
  );
  soundboardPlayer.attach(room);
  return { ...scene, player: soundboardPlayer, tracks, packets, waits, room, entranceSoundActivity };
}

test("manual clips stay muted until subscribers settle, and later clips start without another wait", async (t) => {
  const timers = [];
  const clock = {
    now: 0,
    schedule: (callback, ms) => timers.push({ callback, at: clock.now + ms }),
    async advance(ms) {
      clock.now += ms;
      for (const timer of [...timers]) {
        if (timer.at <= clock.now) {
          timers.splice(timers.indexOf(timer), 1);
          timer.callback();
        }
      }
      await tick();
    },
  };
  const app = playerApp({ clock });
  t.after(() => app.player.detach());
  await app.player.prepare();
  assert.equal(app.tracks.length, 1);
  assert.equal(app.tracks[0].mutes, 1);
  const first = app.player.play(sound);
  await tick();
  assert.equal(timers.length, 1, "first playback waits for listeners");
  assert.equal(app.tracks[0].unmutes, 0);
  assert.equal(app.sources.length, 0);
  await clock.advance(799);
  assert.equal(app.sources.length, 0, "no clip starts before the subscriber deadline");
  await clock.advance(1);
  await first;
  assert.equal(app.sources[0].started, true);
  assert.equal(app.tracks[0].unmutes, 1);
  await app.player.play(sound);
  assert.equal(timers.length, 0, "an already prepared track does not delay subsequent clips");
  assert.equal(app.sources[1].started, true);
  assert.equal(app.tracks.length, 1);
});

test("previews never stack: a new one stops the last, and a stopped download never starts", async (t) => {
  const app = playerApp();
  t.after(() => app.player.detach());
  await app.player.preview(sound);
  assert.equal(app.player.previewingSoundId(), sound.id);
  await app.player.preview({ ...sound, id: 9 });
  assert.equal(app.sources[0].stopped, true, "the earlier preview is cut off");
  assert.equal(app.player.previewingSoundId(), 9);
  app.player.stopPreview();
  assert.equal(app.sources[1].stopped, true);
  assert.equal(app.player.previewingSoundId(), null);
  const pending = app.player.preview(sound);
  app.player.stopPreview();
  await pending;
  assert.equal(app.sources.length, 2, "a preview stopped while it loaded never plays");
  assert.equal(app.player.previewingSoundId(), null);
});

test("desktop entrance publishes one reliable entrance packet and only monitors audio locally", async () => {
  const app = playerApp();
  await app.player.play(sound, { entrance: true });
  assert.deepEqual(app.packets, [
    {
      message: { serverId: 4, serverGuid, soundId: 8, sequence: 1, kind: "entrance" },
      options: { reliable: true, topic: sdk.SOUNDBOARD_DATA_TOPIC },
    },
  ]);
  assert.equal(app.tracks.length, 0, "entrance does not require the manual audio track");
  assert.deepEqual(app.waits, [], "data delivery does not wait for audio track subscribers");
  assert.equal(app.sources[0].started, true);
  const clipGain = app.sources[0].connections[0];
  assert.equal(clipGain.connections.length, 1);
  assert.equal(clipGain.connections[0], app.nodes[2], "clip goes only to the local monitor");
  assert.equal(app.player.playingSoundId(), 8);
  assert.deepEqual([...app.entranceSoundActivity.playingIn(app.room)], ["self-guid"]);
  app.player.detach();
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
});

test("local entrance activity ends with the audio buffer and manual clips never activate it", async () => {
  const app = playerApp();
  await app.player.play(sound, { entrance: true });
  assert.equal(app.entranceSoundActivity.playingIn(app.room).has("self-guid"), true);
  app.sources[0].onended();
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  await app.player.play(sound);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  app.player.detach();
});

test("stopping or replacing an entrance clears its activity without a stale end clearing its replacement", async () => {
  const app = playerApp();
  await app.player.play(sound, { entrance: true });
  const first = app.sources[0];
  app.player.stop();
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  await app.player.play(sound, { entrance: true });
  first.onended();
  assert.equal(app.entranceSoundActivity.playingIn(app.room).has("self-guid"), true);
  await app.player.play(sound);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  app.player.detach();
});

test("manual desktop clips retain the Unknown audio track and never send an entrance packet", async () => {
  const app = playerApp();
  await app.player.play(sound);
  assert.equal(app.tracks.length, 1);
  assert.equal(app.tracks[0].unmutes, 1);
  assert.equal(app.waits.length, 1);
  assert.deepEqual(app.packets, []);
  const clipGain = app.sources[0].connections[0];
  assert.deepEqual(
    clipGain.connections.map((node) => node.kind),
    ["send", "gain"],
  );
  app.player.detach();
});

test("an entrance remains available when publishing a manual soundboard audio track would fail", async () => {
  const app = playerApp({ publishTrackError: new Error("audio track unavailable") });
  await app.player.play(sound, { entrance: true });
  assert.equal(app.packets.length, 1);
  assert.equal(app.tracks.length, 0);
  app.player.detach();
});

test("leaving during an entrance download cancels transmission and local playback", async () => {
  let downloaded;
  const download = new Promise((resolve) => (downloaded = resolve));
  const app = playerApp({ download });
  const playback = app.player.play(sound, { entrance: true });
  app.player.detach();
  downloaded();
  await playback;
  assert.deepEqual(app.packets, []);
  assert.deepEqual(app.sources, []);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
});

test("a rejected entrance data publication never unmutes or starts audio", async () => {
  const app = playerApp({ dataError: new Error("data denied") });
  await assert.rejects(app.player.play(sound, { entrance: true }), /data denied/);
  assert.deepEqual(app.tracks, []);
  assert.deepEqual(app.sources, []);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  app.player.detach();
});

for (const { announced, name } of [
  { announced: true, name: "the announced sound plays once" },
  { announced: false, name: "nothing plays unless it was announced" },
]) {
  test(`entrance bridge: ${name}`, async () => {
    const slots = [];
    const effects = [];
    let cursor = 0;
    let pending = [];
    const played = [];
    const room = {
      state: "connected",
      localParticipant: {
        attributes: announced ? { [sdk.ENTRANCE_SOUND_ATTRIBUTE]: "8" } : {},
      },
      on() {},
      off() {},
    };
    const { EntranceSoundBridge } = evaluate("../../src/components/EntranceSoundBridge.tsx", {
      react: {
        useRef(initial) {
          return (slots[cursor++] ??= { current: initial });
        },
        useState(initial) {
          const index = cursor++;
          const slot = (slots[index] ??= { value: initial });
          return [slot.value, (update) => (slot.value = typeof update === "function" ? update(slot.value) : update)];
        },
        useEffect(effect, deps) {
          const index = cursor++;
          const previous = effects[index];
          if (previous && previous.deps.every((item, i) => item === deps[i])) return;
          pending.push(() => {
            previous?.cleanup?.();
            effects[index] = { deps, cleanup: effect() };
          });
        },
      },
      "@livekit/components-react": { useRoomContext: () => room },
      "livekit-client": { ConnectionState: { Connected: "connected" }, RoomEvent: {} },
      "@refract-chat/sdk": sdk,
      "../lib/stores/soundboardStore": { soundboardStore: { sounds: async () => [sound] } },
      "../hooks/useChannels": { useChannel: (id) => (id === 3 ? { id: 3, serverId: 4 } : undefined) },
      "../contexts/LivekitContext": { useLivekit: () => ({ connectedChannelId: 3 }) },
      "../hooks/useLiveChannels": { useLiveChannel: () => undefined },
      "../lib/entranceSound": { ENTRANCE_WINDOW_MS: 10000 },
      "../lib/soundboardPlayer": {
        canPlaySounds: () => true,
        soundboardPlayer: { play: async (...args) => played.push(args) },
      },
    });
    const render = () => {
      cursor = 0;
      pending = [];
      EntranceSoundBridge();
      pending.forEach((effect) => effect());
    };
    render();
    render();
    await tick();
    assert.deepEqual(played, announced ? [[sound, { entrance: true }]] : []);
    effects.forEach((effect) => effect?.cleanup?.());
  });
}

function dataBridgeApp(audioOptions) {
  const scene = audio(audioOptions);
  const activity = evaluate("../../src/lib/entranceSoundActivity.ts", {});
  const { entranceSoundActivity, soundboardClipActivity } = activity;
  const slots = [];
  const effects = [];
  const listeners = new Map();
  const warnings = [];
  let cursor = 0;
  let pending = [];
  const peer = { peerId: 2, soundboardMuted: true, volumePercent: 25, mobileVolumePercent: 60 };
  const participant = {
    identity: "peer-guid",
    permissions,
    attributes: { [sdk.ENTRANCE_SOUND_ATTRIBUTE]: "8", [sdk.CLIENT_KIND_ATTRIBUTE]: sdk.ClientKind.DESKTOP },
  };
  const room = {
    state: "connected",
    remoteParticipants: new Map([[participant.identity, participant]]),
    on(name, callback) {
      listeners.set(name, callback);
    },
    off(name) {
      listeners.delete(name);
    },
  };
  const livekit = { connectedChannelId: 3, isDeafened: false, audioSettings: { outputVolume: 100 } };
  const data = {
    channels: [{ id: 3, serverId: 4 }],
    peerSettings: { 2: peer },
    getUserIdByGuid: () => 2,
  };
  const { SoundboardDataBridge } = evaluate(
    "../../src/components/SoundboardDataBridge.tsx",
    {
      react: {
        useRef(initial) {
          return (slots[cursor++] ??= { current: initial });
        },
        useEffect(effect, deps) {
          const index = cursor++;
          const previous = effects[index];
          if (previous && previous.deps.every((item, i) => item === deps[i])) return;
          pending.push(() => {
            previous?.cleanup?.();
            effects[index] = { deps, cleanup: effect() };
          });
        },
      },
      "@livekit/components-react": { useRoomContext: () => room },
      "livekit-client": {
        ConnectionState: { Connected: "connected" },
        RoomEvent: {
          DataReceived: "data",
          ParticipantPermissionsChanged: "permissions",
          ParticipantDisconnected: "left",
          ConnectionStateChanged: "connection",
        },
      },
      "@refract-chat/sdk": sdk,
      "../lib/stores/soundboardStore": { soundboardStore: { sounds: async () => [sound] } },
      "../hooks/useChannels": { useChannel: (id) => data.channels.find((channel) => channel.id === id) },
      "../hooks/useServers": { useServer: () => ({ guid: serverGuid }) },
      "../hooks/useUsers": { useUserLookup: () => data },
      "../hooks/usePeerSettings": { usePeerSettings: () => data },
      "../contexts/LivekitContext": { useLivekit: () => livekit },
      "../hooks/useLiveChannels": { useLiveChannel: () => undefined },
      "../contexts/PreferencesContext": { usePreferences: () => ({ preferences: { soundboardVolume: 80 } }) },
      "../lib/callVolume": {
        callVolumePercent: (value) => value,
        peerVolumePercent: (setting, client) =>
          setting?.[client === sdk.ClientKind.MOBILE ? "mobileVolumePercent" : "volumePercent"] ?? 100,
      },
      "../lib/clipEnvelope": { scheduleClipEnvelope() {} },
      "../lib/micPipeline": { acquireVoiceAudioContext: () => ({ context: scene.context, release() {} }) },
      "../lib/soundboardPlayer": { decodeSoundboardSound: async () => ({ duration: 1 }) },
      "../lib/soundVolume": { soundboardVolumePercent: (value) => value },
      "../lib/entranceSoundActivity": activity,
    },
    { console: { warn: (...args) => warnings.push(args) } },
  );
  const render = () => {
    cursor = 0;
    pending = [];
    SoundboardDataBridge();
    pending.forEach((effect) => effect());
  };
  render();
  return {
    ...scene,
    livekit,
    data,
    peer,
    participant,
    room,
    entranceSoundActivity,
    soundboardClipActivity,
    warnings,
    render,
    async receive(message) {
      listeners.get("data")(
        new TextEncoder().encode(JSON.stringify({ serverId: 4, soundId: 8, ...message })),
        participant,
        undefined,
        sdk.SOUNDBOARD_DATA_TOPIC,
      );
      await tick();
    },
    disconnect() {
      room.remoteParticipants.delete(participant.identity);
      listeners.get("left")(participant);
    },
    dispose() {
      effects.forEach((effect) => effect?.cleanup?.());
    },
  };
}

test("federated entrance data matches the server GUID when instance-local server IDs differ", async () => {
  const app = dataBridgeApp();
  await app.receive({ serverId: 75, serverGuid, sequence: 1, kind: "entrance" });
  assert.equal(app.sources.length, 1);
  assert.equal(app.sources[0].started, true);
  app.dispose();
});

test("desktop receives a muted peer's attested entrance, using desktop volume, and rejects their manual clip", async () => {
  const app = dataBridgeApp();
  await app.receive({ sequence: 1 });
  assert.equal(app.sources.length, 0);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  await app.receive({ sequence: 2, kind: "entrance" });
  assert.equal(app.sources.length, 1);
  assert.deepEqual([...app.entranceSoundActivity.playingIn(app.room)], ["peer-guid"]);
  const entrance = app.sources[0];
  const level = entrance.connections[0].connections[0];
  assert.equal(level.gain.value, 0.2, "desktop 25% peer gain and 80% soundboard gain apply");
  await app.receive({ sequence: 3 });
  assert.equal(app.sources.length, 1);
  assert.equal(entrance.stopped, undefined, "muted manual clips cannot interrupt an entrance");
  app.data.peerSettings = { 2: { ...app.peer, soundboardMuted: false } };
  app.render();
  app.data.peerSettings = { 2: { ...app.peer, soundboardMuted: true } };
  app.render();
  assert.equal(entrance.stopped, undefined, "toggling peer soundboard mute preserves entrance playback");
  assert.equal(level.gain.value, 0.2);
  app.livekit.isDeafened = true;
  app.render();
  assert.equal(level.gain.value, 0, "deafening still silences entrance audio");
  app.dispose();
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
});

test("remote entrance activity ends when its buffer finishes, including while its microphone is muted", async () => {
  const app = dataBridgeApp();
  app.participant.isMicrophoneEnabled = false;
  await app.receive({ sequence: 1, kind: "entrance" });
  assert.equal(app.entranceSoundActivity.playingIn(app.room).has("peer-guid"), true);
  app.sources[0].onended();
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  app.dispose();
});

test("failed remote entrance start releases every audio node even if stopping the unstarted source throws", async () => {
  const startError = new Error("audio source could not start");
  const app = dataBridgeApp({
    startError,
    stopUnstartedError: new DOMException("source has not started", "InvalidStateError"),
  });
  await app.receive({ sequence: 1, kind: "entrance" });
  assert.equal(app.sources.length, 1);
  assert.equal(app.sources[0].started, undefined);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0);
  assert.ok(app.nodes.filter((node) => node.kind !== "destination").every((node) => node.disconnected));
  assert.deepEqual(app.warnings, [["[soundboard] mobile clip failed", startError]]);
  app.dispose();
});

test("remote entrance activity clears on manual replacement and participant departure", async () => {
  const app = dataBridgeApp();
  await app.receive({ sequence: 1, kind: "entrance" });
  app.data.peerSettings = { 2: { ...app.peer, soundboardMuted: false } };
  app.render();
  await app.receive({ sequence: 2 });
  assert.equal(app.sources[0].stopped, true);
  assert.equal(app.entranceSoundActivity.playingIn(app.room).size, 0, "manual playback has no intro highlight");
  // a phone's clip shows as someone playing the soundboard, as a desktop's clip track does
  assert.deepEqual([...app.soundboardClipActivity.playingIn(app.room)], ["peer-guid"]);
  app.sources[1].onended();
  assert.equal(app.soundboardClipActivity.playingIn(app.room).size, 0);
  app.dispose();

  const departed = dataBridgeApp();
  await departed.receive({ sequence: 1, kind: "entrance" });
  departed.disconnect();
  assert.equal(departed.sources[0].stopped, true);
  assert.equal(departed.entranceSoundActivity.playingIn(departed.room).size, 0);
  departed.dispose();
});

test("call profiles light for muted intros without turning manual clips or muted microphones into speech", () => {
  const participant = {
    sid: "peer-sid",
    identity: "peer-guid",
    name: "Peer",
    isLocal: false,
    isSpeaking: false,
    isMicrophoneEnabled: false,
    isEntranceSoundPlaying: true,
    isSoundboardPlaying: false,
  };
  const { useCallPeople, voiceStatus } = evaluate("../../src/hooks/useCallPeople.ts", {
    react: { useMemo: (read) => read() },
    "@refract-chat/sdk": sdk,
    "../contexts/LivekitContext": {
      useLivekit: () => ({ participants: [participant], connectedChannelId: 3, localParticipantSid: "self-sid" }),
    },
    "./useChannels": { useChannel: (id) => (id === 3 ? { id: 3, serverId: 4 } : undefined) },
    "./useUsers": { useUserLookup: () => ({ getUserIdByGuid: () => 2 }) },
    "./useDisplayName": { useDisplayName: () => () => "Peer" },
    "./useLiveChannels": { useLiveChannel: () => undefined },
    "./useCurrentUser": { useCurrentUser: () => null },
  });
  let person = useCallPeople().people[0];
  assert.equal(person.speaking, true);
  assert.equal(person.soundboard, false);
  assert.equal(voiceStatus(person), "Playing entrance sound");
  assert.equal(participant.isSpeaking, false, "intro activity never changes raw microphone/AFK activity");
  participant.isEntranceSoundPlaying = false;
  participant.isSoundboardPlaying = true;
  person = useCallPeople().people[0];
  assert.equal(person.speaking, false);
  assert.equal(voiceStatus(person), "Muted, Playing soundboard");
  participant.isSoundboardPlaying = false;
  participant.isSpeaking = true;
  assert.equal(useCallPeople().people[0].speaking, false, "a disabled microphone cannot light as speech");
  participant.isMicrophoneEnabled = true;
  person = useCallPeople().people[0];
  assert.equal(person.speaking, true);
  assert.equal(voiceStatus(person), "Speaking");
});

test("muting a peer stops their active manual data clip immediately", async () => {
  const app = dataBridgeApp();
  app.data.peerSettings = { 2: { ...app.peer, soundboardMuted: false } };
  app.render();
  await app.receive({ sequence: 1 });
  assert.equal(app.sources.length, 1);
  assert.equal(app.sources[0].stopped, undefined);
  app.data.peerSettings = { 2: { ...app.peer, soundboardMuted: true } };
  app.render();
  assert.equal(app.sources[0].stopped, true);
  app.dispose();
});

test("desktop peer soundboard mute silences only the Unknown audio track", () => {
  const levels = new Map();
  const source = { Microphone: "microphone", ScreenShareAudio: "screen", Unknown: "unknown" };
  const publications = Object.values(source).map((value) => ({
    source: value,
    track: { isMuted: false, mediaStreamTrack: { enabled: true } },
  }));
  const participant = {
    isLocal: false,
    identity: "peer-guid",
    attributes: {},
    setVolume: (level, source) => levels.set(source, level),
    audioTrackPublications: new Map(publications.map((publication) => [publication.source, publication])),
    on() {},
    off() {},
  };
  const { ParticipantVolumeBridge } = evaluate("../../src/components/ParticipantVolumeBridge.tsx", {
    react: { useMemo: (read) => read(), useEffect: (effect) => effect() },
    "@livekit/components-react": { useParticipants: () => [participant], useRoomContext: () => null },
    "livekit-client": { ParticipantEvent: {}, RoomEvent: {}, Track: { Source: source } },
    "@refract-chat/sdk": sdk,
    "../hooks/useUsers": { useUserLookup: () => ({ users: [], getUserIdByGuid: () => 2 }) },
    "../hooks/usePeerSettings": {
      usePeerSettings: () => ({ peerSettings: { 2: { soundboardMuted: true, volumePercent: 100 } } }),
    },
    "../contexts/LivekitContext": {
      useLivekit: () => ({
        isDeafened: false,
        audioSettings: { outputVolume: 100, voiceVolume: 100, streamVolume: 100 },
        streamVolumes: {},
      }),
    },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences: { soundboardVolume: 100 } }) },
    "../lib/soundVolume": { soundboardVolumePercent: (value) => value },
    "../lib/callVolume": {
      callVolumePercent: (value) => value,
      peerVolumePercent: (setting) => setting.volumePercent,
    },
  });
  ParticipantVolumeBridge();
  assert.equal(levels.get(source.Unknown), 0.00001);
  assert.equal(levels.get(source.Microphone), 1);
  assert.equal(levels.get(source.ScreenShareAudio), 1);
  assert.deepEqual(
    publications.map((publication) => [publication.source, publication.track.mediaStreamTrack.enabled]),
    [
      [source.Microphone, true],
      [source.ScreenShareAudio, true],
      [source.Unknown, false],
    ],
  );
});

const userMenuSource = new URL("../../src/components/UserMenu.tsx", import.meta.url);
const { outputText: userMenuOutputText } = ts.transpileModule(readFileSync(userMenuSource, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const evaluateUserMenu = runInThisContext(`(function(require, exports, window) { ${userMenuOutputText}\n})`, {
  filename: userMenuSource.pathname,
});
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const descendants = (node) =>
  Array.isArray(node)
    ? node.flatMap(descendants)
    : node && typeof node === "object"
      ? [node, ...descendants(node.props?.children)]
      : [];
const label = (node) =>
  Array.isArray(node)
    ? node.map(label).join("")
    : typeof node === "string"
      ? node
      : node && typeof node === "object"
        ? label(node.props?.children)
        : "";

function menu({ self = false, voice = true, muted = false, bot = false, save } = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let tree;
  const calls = [];
  const errors = [];
  const notificationMutes = [];
  const voiceCall = { users: [{ id: 2, guid: "peer-guid", isBot: bot }] };
  const currentUser = { id: 1 };
  const data = {
    currentServer: null,
    peerSettings: { 2: { peerId: 2, soundboardMuted: muted, isMuted: true, volumePercent: 75 } },
    getUser: (id) => ({ id, username: id === 1 ? "Me" : "Peer", guid: "peer-guid", isBot: bot }),
    getPeerMaskedStatus: () => null,
    isPeerMuted: () => true,
    setPeerMuted: (...args) => notificationMutes.push(args),
    hasServerPermission: () => false,
    hasServerPermissionIn: () => false,
    hasChannelPermission: () => false,
    async setPeerSoundboardMuted(userId, soundboardMuted) {
      calls.push([userId, soundboardMuted]);
      const previous = data.peerSettings[userId];
      data.peerSettings = { ...data.peerSettings, [userId]: { ...previous, soundboardMuted } };
      try {
        await save?.();
      } catch (error) {
        data.peerSettings = { ...data.peerSettings, [userId]: previous };
        throw error;
      }
    },
  };
  const react = {
    isValidElement: () => false,
    cloneElement: (element) => element,
    useState(initial) {
      const index = cursor++;
      slots[index] ??= { value: typeof initial === "function" ? initial() : initial };
      return [
        slots[index].value,
        (next) => {
          slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
        },
      ];
    },
    useRef(initial) {
      return (slots[cursor++] ??= { current: initial });
    },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useEffect(effect, deps) {
      const index = cursor++;
      if (slots[index]?.deps && deps.every((value, i) => Object.is(value, slots[index].deps[i]))) return;
      effects.push(() => {
        slots[index]?.cleanup?.();
        slots[index] = { deps, cleanup: effect() };
      });
    },
  };
  const components = (...names) => Object.fromEntries(names.map((name) => [name, name]));
  const modules = {
    react,
    "react/jsx-runtime": {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
      Fragment: "Fragment",
    },
    "lucide-react": new Proxy({}, { get: (_target, name) => name }),
    sonner: { toast: { error: (message) => errors.push(message), success() {} } },
    "@refract-chat/sdk": sdk,
    "./ui/context-menu": components(
      "ContextMenu",
      "ContextMenuContent",
      "ContextMenuItem",
      "ContextMenuRadioGroup",
      "ContextMenuRadioItem",
      "ContextMenuSeparator",
      "ContextMenuSub",
      "ContextMenuSubContent",
      "ContextMenuSubTrigger",
      "ContextMenuTrigger",
    ),
    "./ui/popover": components("Popover", "PopoverContent", "PopoverTrigger"),
    "./UserVolumeControl": components("UserVolumeControl"),
    "./roles/MemberRoleMenu": components("MemberRoleMenu"),
    "./UserProfileCard": components("UserProfileCard"),
    "./UserProfileDialog": components("UserProfileDialog"),
    "./ServerActionDialogs": { openServerAction() {} },
    "./ServerSettingsDialog": { openServerSettings() {} },
    "./UnfriendDialog": components("UnfriendDialog"),
    "./InviteToServerMenu": components("InviteToServerMenu"),
    "./ModerationDialogs": { openModeration() {} },
    "./SelfMenuItems": components("CopyUserSubmenu", "SelfMenuItems"),
    "./CallAudioMenuItems": components("CallAudioMenuItems"),
    "./ProfileStyleMenuItem": components("ProfileStyleMenuItem"),
    "../hooks/useUsers": { useUserLookup: () => data },
    "../hooks/usePeerSettings": { usePeerSettings: () => data },
    "../contexts/LivekitContext": {
      useLivekit: () => ({ isConnected: true, connectedChannelId: 30, participants: [], hiddenWebcams: {} }),
    },
    "../hooks/useCurrentUser": { useCurrentUser: () => currentUser },
    "../hooks/useJoinUserStream": { useJoinUserStream: () => ({ canJoinStream: false }) },
    "../hooks/useLiveChannels": { useLiveChannel: (channelId) => (channelId === 30 ? voiceCall : undefined) },
    "../hooks/useUserConversationDrag": { useUserConversationDrag: () => ({}) },
    "../hooks/useServers": { useServers: () => [], useMemberTimeout: () => null },
    "../hooks/useSelection": { useCurrentServer: () => data.currentServer ?? undefined },
    "../hooks/usePermissions": { usePermissions: () => data },
    "../lib/conversationActions": { conversationActions: { createPrivateChannel: async () => null } },
    "../lib/shell": { openInSplitView() {} },
    "../hooks/useFriends": {
      useRelationship: () => ({
        isFriend: false,
        isBlocked: false,
        incomingRequest: undefined,
        outgoingRequest: undefined,
      }),
    },
    "../lib/friendActions": { friendActions: {} },
    "../lib/stores/serverMemberStore": {
      serverMemberStore: { subscribe: () => () => {}, member: () => undefined, nickname: () => undefined },
    },
    "../lib/composerFocus": { requestComposerFocus() {} },
    "../lib/managedBots": { managedBotUserIds: async () => new Set() },
    "../lib/callContentFocus": { callContentFocus: { request() {} } },
    "../lib/reportFailure": { reportFailure: (_error, fallback) => errors.push(fallback) },
    "../hooks/useConversations": { useHasDirectConversation: () => false },
  };
  const exports = {};
  evaluateUserMenu(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    { matchMedia: () => ({ matches: false }) },
  );
  const render = () => {
    cursor = 0;
    effects = [];
    tree = exports.UserMenu({
      userId: self ? 1 : 2,
      card: false,
      children: "row",
      ...(voice ? { voice: { channelId: 30, channelName: "General" } } : {}),
    });
    effects.forEach((effect) => effect());
  };
  render();
  return {
    render,
    calls,
    errors,
    notificationMutes,
    data,
    item(text) {
      return descendants(tree).find((node) => node.type === "ContextMenuItem" && label(node) === text);
    },
    activate(text) {
      const item = this.item(text);
      assert.ok(item, `Missing menu item: ${text}`);
      const action = item.props.onSelect ?? item.props.onClick;
      assert.equal(typeof action, "function");
      return action({ preventDefault() {}, stopPropagation() {} });
    },
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
}

test("voice participant right-click menus offer soundboard mute for people and bots, but not self or nonvoice rows", () => {
  for (const bot of [false, true]) {
    const app = menu({ bot });
    assert.ok(app.item("Mute soundboard"));
    assert.equal(app.item("Mute soundboard").props.title, "Entrance sounds will still play.");
    app.unmount();
  }
  for (const options of [{ self: true }, { voice: false }]) {
    const app = menu(options);
    assert.equal(app.item("Mute soundboard"), undefined);
    assert.equal(app.item("Unmute soundboard"), undefined);
    app.unmount();
  }
});

test("soundboard mute and unmute call the dedicated setting without changing notifications or voice volume", async () => {
  const app = menu();
  app.activate("Mute soundboard");
  await tick();
  app.render();
  assert.deepEqual(app.calls, [[2, true]]);
  assert.ok(app.item("Unmute soundboard"));
  app.activate("Unmute soundboard");
  await tick();
  app.render();
  assert.deepEqual(app.calls, [
    [2, true],
    [2, false],
  ]);
  assert.ok(app.item("Mute soundboard"));
  assert.deepEqual(app.notificationMutes, []);
  assert.equal(app.data.peerSettings[2].isMuted, true);
  assert.equal(app.data.peerSettings[2].volumePercent, 75);
  app.unmount();
});

test("soundboard changes stay disabled while saving and duplicate activation sends one request", async () => {
  const pending = deferred();
  const app = menu({ save: () => pending.promise });
  const item = app.item("Mute soundboard");
  const action = item.props.onSelect ?? item.props.onClick;
  action();
  action();
  app.render();
  assert.deepEqual(app.calls, [[2, true]]);
  assert.equal(app.item("Unmute soundboard").props.disabled, true);
  pending.resolve();
  await tick();
  app.render();
  assert.ok(!app.item("Unmute soundboard").props.disabled);
  app.unmount();
});

test("failed soundboard saves show an error and leave the original action available for retry", async () => {
  let fail = true;
  const app = menu({
    save: async () => {
      if (fail) throw new Error("failed save");
    },
  });
  app.activate("Mute soundboard");
  await tick();
  app.render();
  assert.equal(app.errors.length, 1);
  assert.ok(!app.item("Mute soundboard").props.disabled);
  fail = false;
  app.activate("Mute soundboard");
  await tick();
  app.render();
  assert.deepEqual(app.calls, [
    [2, true],
    [2, true],
  ]);
  assert.ok(app.item("Unmute soundboard"));
  app.unmount();
});

const listSounds = sdk.api.soundboard.list;
const resetSoundboardStore = () => {
  sdk.api.soundboard.list = listSounds;
  soundboardStore.clear();
};

test("a server's sounds are fetched once for every caller, and each change arrives with the whole list", async (t) => {
  t.after(resetSoundboardStore);
  let requests = 0;
  sdk.api.soundboard.list = async () => {
    requests++;
    return { sounds: [sound] };
  };
  assert.deepEqual(await Promise.all([soundboardStore.sounds(4), soundboardStore.sounds(4)]), [[sound], [sound]]);
  assert.equal(requests, 1, "the second caller shares the first one's request");

  const events = soundboardStore.events({ userId: 1 });
  events[sdk.SocketEventType.SOUNDBOARD_UPDATED]({ serverId: 4, sounds: [] });
  assert.deepEqual(await soundboardStore.sounds(4), [], "a deleted sound is gone without asking again");
  assert.equal(requests, 1);

  // back from a disconnect, a change may have been missed
  events.connect();
  assert.equal(soundboardStore.needsLoad(soundboardStore.get(4)), true);
  await soundboardStore.sounds(4);
  assert.equal(requests, 2);
});

test("a change that arrives while a fetch is out wins over that fetch's older answer", async (t) => {
  t.after(resetSoundboardStore);
  let answer;
  sdk.api.soundboard.list = () => new Promise((resolve) => (answer = resolve));
  const loading = soundboardStore.load(4);
  soundboardStore.events({ userId: 1 })[sdk.SocketEventType.SOUNDBOARD_UPDATED]({ serverId: 4, sounds: [sound] });
  answer({ sounds: [] });
  await loading;
  assert.deepEqual(soundboardStore.get(4)?.sounds, [sound]);
});

test("a failed fetch is reported, and reloading after a change replaces a fetch still out", async (t) => {
  t.after(resetSoundboardStore);
  sdk.api.soundboard.list = async () => {
    throw new Error("Sounds offline");
  };
  await assert.rejects(soundboardStore.sounds(4));
  assert.ok(soundboardStore.get(4)?.error);
  assert.equal(soundboardStore.needsLoad(soundboardStore.get(4)), false, "a failure is not retried on its own");

  const answers = [];
  sdk.api.soundboard.list = () => new Promise((resolve) => answers.push(resolve));
  const before = soundboardStore.load(4);
  const after = soundboardStore.reload(4);
  assert.equal(answers.length, 2);
  assert.equal(soundboardStore.get(4)?.error, null);
  answers[1]({ sounds: [sound] });
  await after;
  answers[0]({ sounds: [] });
  await before;
  assert.deepEqual(soundboardStore.get(4)?.sounds, [sound]);
});

test("signed out, sound changes are not kept", (t) => {
  t.after(resetSoundboardStore);
  soundboardStore.events({ userId: null })[sdk.SocketEventType.SOUNDBOARD_UPDATED]({ serverId: 4, sounds: [sound] });
  assert.equal(soundboardStore.get(4), undefined);
});
