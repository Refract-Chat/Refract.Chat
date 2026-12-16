import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const sourceUrl = new URL("../src/lib/appAudio.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: sourceUrl.pathname });
const tick = () => new Promise((done) => setImmediate(done));

function appAudio(platform = "android") {
  const modes = [];
  const players = [];
  const exports = {};
  evaluate((name) => {
    if (name === "react-native") return { Platform: { OS: platform } };
    if (name.startsWith("../../assets/audio/")) return name;
    assert.equal(name, "expo-audio");
    return {
      setAudioModeAsync: (mode) => new Promise((resolve, reject) => modes.push({ mode, resolve, reject })),
      createAudioPlayer: () => {
        const player = {
          currentTime: 0,
          play: () => {
            player.played = true;
          },
          pause() {},
        };
        players.push(player);
        return player;
      },
    };
  }, exports);
  return { audio: exports.appAudio, modes, players };
}

test("a voice join drains pending notification mode changes before configuring LiveKit", async () => {
  const { audio, modes } = appAudio();
  audio.prepare();
  let ready = false;
  const join = audio.beginCall().then(() => {
    ready = true;
  });
  await tick();
  assert.equal(ready, false, "the notification mode must finish before voice starts");
  modes[0].resolve();
  await join;
  audio.play("voiceJoin");
  await tick();
  assert.equal(modes.length, 1, "a cue during voice must not reset Android to MODE_NORMAL");
});

test("audio ownership is synchronous even before React renders the call", async () => {
  const { audio, modes, players } = appAudio();
  const join = audio.beginCall();
  audio.prepare();
  audio.play("voiceJoin");
  await join;
  await tick();
  assert.equal(modes.length, 0);
  assert.equal(players[0].played, true);
});

test("optional notification audio setup cannot prevent LiveKit from configuring voice", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { audio, modes } = appAudio();
  audio.prepare();
  const join = audio.beginCall();
  modes[0].reject(new Error("Notification mode unavailable"));
  await join;
});

test("iOS restores notification mode only after voice has released audio", async () => {
  const { audio, modes } = appAudio("ios");
  audio.prepare();
  modes[0].resolve();
  await audio.beginCall();
  audio.play("voiceJoin");
  await tick();
  assert.equal(modes.length, 1);
  audio.endCall();
  audio.play("voiceLeave");
  assert.equal(modes.length, 2);
  modes[1].resolve();
  await tick();
});

test("a cancelled iOS join restores audio even when no leave cue is played", async () => {
  const { audio, modes } = appAudio("ios");
  await audio.beginCall();
  audio.endCall();
  assert.equal(modes.length, 1);
  modes[0].resolve();
  await tick();
});

function callAudioSession(platform, native) {
  const source = new URL("../src/lib/callAudioSession.ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const modules = {
    "react-native": { Platform: { OS: platform } },
    "@livekit/react-native": { AudioSession: native },
    "./rtcAuthorization": { withTimeout: (promise) => promise },
  };
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports;
}

test("Android waits for queued native route teardown, beyond the void stop bridge call", async () => {
  let nativeReleased = false;
  let stopped = false;
  const steps = [];
  const { stopCallAudioSession } = callAudioSession("android", {
    stopAudioSession: () => {
      steps.push("stop requested");
    },
    getAudioOutputs: async () => {
      steps.push(nativeReleased ? "released" : "still active");
      return nativeReleased ? [] : ["speaker"];
    },
  });
  const stopping = stopCallAudioSession().then(() => {
    stopped = true;
  });
  await tick();
  assert.equal(stopped, false);
  assert.deepEqual(steps, ["stop requested", "still active"]);
  nativeReleased = true;
  await stopping;
  assert.equal(stopped, true);
  assert.equal(steps.at(-1), "released");
});

test("iOS awaits its native stop without probing Android audio routes", async () => {
  let release;
  let stopped = false;
  const { stopCallAudioSession } = callAudioSession("ios", {
    stopAudioSession: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    getAudioOutputs: assert.fail,
  });
  const stopping = stopCallAudioSession().then(() => {
    stopped = true;
  });
  await tick();
  assert.equal(stopped, false);
  release();
  await stopping;
  assert.equal(stopped, true);
});
