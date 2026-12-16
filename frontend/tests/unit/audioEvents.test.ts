import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

/** Load a real source module with its imports replaced, and Vite's import.meta.env stubbed. */
async function load<T>(path: string, modules: Record<string, unknown>): Promise<T> {
  const source = new URL(path, import.meta.url);
  const { outputText } = ts.transpileModule(await readFile(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {} as T;
  runInThisContext(
    `(function(require, exports, importMeta) { ${outputText.replaceAll("import.meta", "importMeta")}\n})`,
    {
      filename: source.pathname,
    },
  )(
    (name: string) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    { env: { BASE_URL: "/" } },
  );
  return exports;
}

// Exercise the real bridge's effects with deterministic context and audio
// boundaries. Rendering uses the same dependency and ref persistence as React.
async function bridge() {
  const sounds: string[] = [];
  let muted = false;
  const state = {
    participants: [] as any[],
    isConnected: false,
    connectionState: "disconnected",
    connectedChannelId: 1,
    currentUserStatus: "online",
  };
  const refs: { current: unknown }[] = [];
  const effects: { dependencies: unknown[]; cleanup?: () => void }[] = [];
  let ref = 0;
  let effect = 0;
  const modules: Record<string, unknown> = {
    react: {
      useRef(value: unknown) {
        return (refs[ref++] ??= { current: value });
      },
      useEffect(callback: () => (() => void) | void, dependencies: unknown[]) {
        const index = effect++;
        const previous = effects[index];
        if (previous && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return;
        previous?.cleanup?.();
        effects[index] = { dependencies, cleanup: callback() || undefined };
      },
    },
    "../lib/audio": {
      appAudio: {
        play: (sound: string) => {
          if (!muted) sounds.push(sound);
        },
        setVolume: () => {},
        setMuted: (value: boolean) => {
          muted = value;
        },
      },
    },
    "../lib/soundVolume": { notificationVolumePercent: () => 100 },
    "../contexts/LivekitContext": { useLivekit: () => state },
    "../hooks/useCurrentUser": { useOwnStatus: () => state.currentUserStatus },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences: {} }) },
    "../hooks/useActivitySession": { useActivitySession: () => {} },
    "../lib/activities": { activitySessions: { subscribe: () => () => {} } },
  };
  const { AudioEventsBridge } = await load<{ AudioEventsBridge: () => void }>(
    "../../src/components/AudioEventsBridge.tsx",
    modules,
  );
  const render = (next: Partial<typeof state>) => {
    Object.assign(state, next);
    ref = effect = 0;
    AudioEventsBridge();
  };
  render({});
  return { sounds, render };
}

const participant = (sid: string, hasEntranceSound = false, isLocal = false) => ({
  sid,
  hasEntranceSound,
  isLocal,
  hasScreenShare: false,
});

test("entrance clips preserve both your own join cue and another member's join cue", async () => {
  const { sounds, render } = await bridge();
  const me = participant("me", true, true);
  render({ isConnected: true, connectionState: "connected", participants: [me] });
  assert.deepEqual(sounds, ["voiceJoin"]);
  render({ participants: [me, participant("entrance", true)] });
  assert.deepEqual(sounds, ["voiceJoin", "voiceJoin"]);
  render({ participants: [me, participant("entrance", true), participant("ordinary")] });
  assert.deepEqual(sounds, ["voiceJoin", "voiceJoin", "voiceJoin"]);
  render({ participants: [me, participant("ordinary")] });
  assert.deepEqual(sounds, ["voiceJoin", "voiceJoin", "voiceJoin", "voiceLeave"]);
});

test("ordinary joins still sound, including an ordinary member arriving alongside an entrance clip", async () => {
  const { sounds, render } = await bridge();
  const me = participant("me", false, true);
  render({ isConnected: true, connectionState: "connected", participants: [me] });
  assert.deepEqual(sounds, ["voiceJoin"]);
  render({ participants: [me, participant("entrance", true), participant("ordinary")] });
  assert.deepEqual(sounds, ["voiceJoin", "voiceJoin"]);
});

test("DND mutes call activity cues and Busy restores the notification volume", async () => {
  const { sounds, render } = await bridge();
  const me = participant("me", false, true);
  render({ currentUserStatus: "dnd", isConnected: true, connectionState: "connected", participants: [me] });
  render({ participants: [me, participant("quiet-arrival")] });
  assert.deepEqual(sounds, []);
  render({ currentUserStatus: "busy" });
  render({ participants: [me, participant("quiet-arrival"), participant("ordinary")] });
  assert.deepEqual(sounds, ["voiceJoin"]);
});

// The real player against a stand-in for Howler, which only runs in a browser.
async function player() {
  const howls: FakeHowl[] = [];
  class FakeHowl {
    plays = 0;
    stops = 0;
    unloaded = false;
    isPlaying = false;
    options: { onloaderror: (id: number | null, error: unknown) => void };
    constructor(options: FakeHowl["options"]) {
      this.options = options;
      howls.push(this);
    }
    play() {
      return ++this.plays;
    }
    playing() {
      return this.isPlaying;
    }
    stop() {
      this.stops++;
    }
    unload() {
      this.unloaded = true;
    }
    volume() {}
    loop() {}
    rate() {}
    mute() {}
  }
  const howler = { autoSuspend: true, state: "running", ctx: { state: "running" } };
  const { HowlerAudio } = await load<{ HowlerAudio: new () => { play(sound: string, options?: object): number } }>(
    "../../src/lib/audio.ts",
    { howler: { Howl: FakeHowl, Howler: howler }, "./soundVolume": { soundVolume: (volume: number) => volume } },
  );
  return { audio: new HowlerAudio(), howls, howler };
}

test("a sound whose file failed to load is fetched again on its next play", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { audio, howls } = await player();
  audio.play("voiceJoin");
  howls[0].options.onloaderror(null, "Decoding audio data failed.");
  assert.equal(howls[0].unloaded, true);

  audio.play("voiceJoin");
  assert.equal(howls.length, 2);
  assert.equal(howls[1].plays, 1);
  // a late error from the forgotten sound leaves its replacement alone
  howls[0].options.onloaderror(null, "Decoding audio data failed.");
  assert.equal(howls[1].unloaded, false);
});

test("the audio context stays running between sounds and is resumed if the browser stopped it", async () => {
  const { audio, howler } = await player();
  assert.equal(howler.autoSuspend, false);
  audio.play("voiceJoin");
  assert.equal(howler.state, "running");

  // Howler still thinks it runs; it resumes the context only once told otherwise
  howler.ctx.state = "suspended";
  audio.play("voiceJoin");
  assert.equal(howler.state, "suspended");
});

test("an interrupting sound cuts only one that is playing, not one waiting to start", async () => {
  const { audio, howls } = await player();
  audio.play("voiceJoin", { interrupt: true });
  audio.play("voiceJoin", { interrupt: true });
  assert.equal(howls[0].stops, 0);
  assert.equal(howls[0].plays, 2);

  howls[0].isPlaying = true;
  audio.play("voiceJoin", { interrupt: true });
  assert.equal(howls[0].stops, 1);
});

test("entrance metadata changes and reordered participants do not replay join cues", async () => {
  const { sounds, render } = await bridge();
  const me = participant("me", true, true);
  render({ isConnected: true, connectionState: "connected", participants: [me] });
  render({ participants: [me, participant("guest", true)] });
  render({ participants: [participant("guest", false), me] });
  render({ participants: [me, participant("guest", true)] });
  assert.deepEqual(sounds, ["voiceJoin", "voiceJoin"]);
});
