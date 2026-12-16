import assert from "node:assert/strict";
import { electronAPI } from "../../src/lib/electron.ts";
import { describe, it, afterEach, mock } from "node:test";
import { RtcTrackCapture } from "../../src/lib/rtcTrackCapture.ts";
import { computeVideoGridLayout, layoutTiles, type TileRect } from "../../src/lib/videoGrid.ts";
import { DEFAULT_NOTIFICATION_VOLUME, notificationVolumePercent, soundVolume } from "../../src/lib/soundVolume.ts";
import { withAudioContext } from "../../src/lib/processorOptions.ts";
import { subscribeGlobalPushToTalk } from "../../src/lib/globalPushToTalk.ts";
import { MAX_SECONDS, SoundQueue, START_SECONDS } from "../../src/lib/appAudio.worklet.js";
import { defaultShareAudio, nextShareAudio, shareAudioAnswer } from "../../src/lib/screenShare.ts";
import {
  decodeWatching,
  encodeWatching,
  sameViewers,
  ShownStreams,
  viewersBySharer,
} from "../../src/lib/streamViewers.ts";
import {
  CallBarAnchorStore,
  clampFloatingOffset,
  DEFAULT_FLOATING_OFFSET,
  DOCK_GAP,
  dockedPlayerBox,
  isNearDock,
  parseFloatingOffset,
  WatchedStreamStore,
} from "../../src/lib/floatingPlayer.ts";
import { pingBetween, pingQuality, selectedPairRtt, VoicePingStore } from "../../src/lib/voicePing.ts";
import { formatBitrate, isHeldBack, readInboundStream, readOutboundStream } from "../../src/lib/streamStats.ts";
import {
  normalizeScreenShareCodec,
  pickAutoCodec,
  publishableCodecs,
  shareCodec,
} from "../../src/lib/screenShareCodec.ts";
import { entranceSoundFor, withEntranceSound } from "../../src/lib/entranceSound.ts";
import {
  readLastPlace,
  REJOIN_OFFER_MS,
  rememberCall,
  rememberedChannel,
  rememberedServer,
  rememberServerPlace,
  takeRecentCall,
} from "../../src/lib/lastPlace.ts";
import { normalizeCallLevels, peerVolumePercent } from "../../src/lib/callVolume.ts";
import { liveChannelStore } from "../../src/lib/stores/liveChannelStore.ts";
import { fetchScheduler, RESOURCES } from "../../src/lib/stores/fetchScheduler.ts";
import {
  assignHotkey,
  desktopHotkeys,
  globalHotkeys,
  HOTKEY_CONTROLS,
  hotkeyForKey,
  hotkeyForMouse,
  hotkeyFromKey,
  hotkeyFromMouse,
  hotkeyTypes,
} from "../../src/lib/hotkeys.ts";
import { api, HOTKEY_ACTIONS, SocketEventType } from "@refract-chat/sdk";

describe("call grid layout", () => {
  it("caps every global level at 100 without changing individual source boosts", () => {
    assert.deepEqual(
      normalizeCallLevels({ inputVolume: 400, outputVolume: 999, voiceVolume: Number.NaN, streamVolume: -1 }),
      {
        inputVolume: 100,
        outputVolume: 100,
        voiceVolume: 100,
        streamVolume: 0,
      },
    );
    assert.equal(peerVolumePercent({ volumePercent: 400 }), 400);
  });
  it("fits every tile inside the container, gaps included", () => {
    for (const [count, width, height] of [
      [2, 766, 778],
      [5, 1083, 700],
      [12, 1083, 700],
      [12, 400, 900],
    ]) {
      const layout = computeVideoGridLayout({ count, width, height, gap: 12 });
      assert.ok(layout.columns * layout.rows >= count, `${count} tiles have a cell each`);
      assert.ok(layout.columns * layout.tileWidth + (layout.columns - 1) * 12 <= width + 0.001, `${count} fit across`);
      assert.ok(layout.rows * layout.tileHeight + (layout.rows - 1) * 12 <= height + 0.001, `${count} fit down`);
    }
  });
});

describe("stage tile layout", () => {
  const within = (rect: TileRect, width: number, height: number) =>
    rect.left >= -0.001 &&
    rect.top >= -0.001 &&
    rect.left + rect.width <= width + 0.001 &&
    rect.top + rect.height <= height + 0.001;
  const overlap = (a: TileRect, b: TileRect) =>
    a.left < b.left + b.width - 0.001 &&
    b.left < a.left + a.width - 0.001 &&
    a.top < b.top + b.height - 0.001 &&
    b.top < a.top + a.height - 0.001;

  it("keeps every tile on the stage, apart, and its picture 16:9 beneath its title bar", () => {
    for (const [count, width, height] of [
      [1, 1200, 700],
      [3, 1600, 800],
      [5, 390, 760],
      [4, 900, 320],
      [9, 600, 500],
    ]) {
      const rects = layoutTiles({ count, width, height, header: 36 });
      assert.equal(rects.length, count);
      for (const [index, rect] of rects.entries()) {
        assert.ok(within(rect, width, height), `${count} tiles: tile ${index} stays on the stage`);
        assert.ok(Math.abs(rect.width / (rect.height - 36) - 16 / 9) < 0.001, `tile ${index}'s picture is 16:9`);
        for (const other of rects.slice(index + 1)) assert.ok(!overlap(rect, other), "tiles do not overlap");
      }
    }
  });

  it("centres the last row and the whole grid, rather than leaving the space at one side", () => {
    const rects = layoutTiles({ count: 3, width: 1000, height: 1000 });
    const last = rects[2];
    assert.ok(Math.abs(last.left + last.width / 2 - 500) < 0.001, "the odd tile out is centred");
    const top = Math.min(...rects.map((rect) => rect.top));
    const bottom = Math.max(...rects.map((rect) => rect.top + rect.height));
    assert.ok(Math.abs(top - (1000 - bottom)) < 0.001, "as much space above as below");
  });

  it("lays nothing out before the stage has been measured", () => {
    assert.deepEqual(layoutTiles({ count: 2, width: 0, height: 0 }), []);
    assert.deepEqual(layoutTiles({ count: 0, width: 800, height: 600 }), []);
    assert.deepEqual(layoutTiles({ count: 1, width: 800, height: 30, header: 36 }), []);
  });
});

describe("notification volume", () => {
  it("reads the saved preference as a whole percentage, defaulting to full", () => {
    assert.equal(DEFAULT_NOTIFICATION_VOLUME, 100);
    assert.equal(notificationVolumePercent(undefined), 100);
    assert.equal(notificationVolumePercent(null), 100);
    assert.equal(notificationVolumePercent("40"), 100);
    assert.equal(notificationVolumePercent(Number.NaN), 100);
    assert.equal(notificationVolumePercent(40), 40);
    assert.equal(notificationVolumePercent(0), 0);
    assert.equal(notificationVolumePercent(37.6), 38);
    assert.equal(notificationVolumePercent(250), 100);
    assert.equal(notificationVolumePercent(-5), 0);
  });

  it("scales a sound's own level by the user's volume rather than replacing it", () => {
    assert.equal(soundVolume(1), 1);
    assert.equal(soundVolume(0.5), 0.5);
    assert.equal(soundVolume(0.5, 0.5), 0.25);
    assert.equal(soundVolume(0, 1), 0);
    // out of range either way is held to 0-1
    assert.equal(soundVolume(2, 2), 1);
    assert.equal(soundVolume(1, -1), 0);
    assert.equal(soundVolume(Number.NaN, 0.5), 0.5);
    assert.equal(soundVolume(0.5, Number.NaN), 0.5);
  });
});

const globals = globalThis as any;

describe("restarting the microphone chain", () => {
  it("runs in the context it started in when LiveKit restarts it without one", () => {
    const started = { sampleRate: 48000 } as unknown as AudioContext;
    const track = { kind: "audio" };
    // what LiveKit passes on a new capture: the track, and no audio context
    const restarted = withAudioContext({ track, kind: "audio" } as any, started);
    assert.equal(restarted.audioContext, started);
    assert.equal(restarted.track, track);
  });

  it("keeps a context that was passed", () => {
    const passed = {} as AudioContext;
    assert.equal(withAudioContext({ audioContext: passed } as any, {} as AudioContext).audioContext, passed);
  });

  it("refuses before anything is torn down when there is no context at all", () => {
    assert.throws(() => withAudioContext({} as any, undefined), /no audio context/);
  });
});

describe("push to talk from the desktop app", () => {
  afterEach(() => {
    delete globals.window;
  });

  function desktop(hookWorks = true) {
    const bindings: unknown[] = [];
    let listener: ((pressed: boolean) => void) | null = null;
    globals.window = {
      electronAPI: {
        isElectron: true,
        setPushToTalkBinding: async (binding: unknown) => {
          bindings.push(binding);
          return hookWorks && binding !== null;
        },
        onPushToTalk: (callback: (pressed: boolean) => void) => {
          listener = callback;
          return () => {
            listener = null;
          };
        },
      },
    };
    return { bindings, press: (pressed: boolean) => listener?.(pressed), listening: () => listener !== null };
  }

  it("is unavailable in a browser", async () => {
    globals.window = {};
    const subscription = subscribeGlobalPushToTalk({ kind: "key", code: "KeyV" }, () => {});
    assert.equal(await subscription.active, false);
    subscription.unsubscribe();
  });

  it("shares one binding between the call and the settings test, and clears it after the last", async () => {
    const app = desktop();
    const call: boolean[] = [];
    const settings: boolean[] = [];
    const first = subscribeGlobalPushToTalk({ kind: "key", code: "KeyV" }, (pressed) => call.push(pressed));
    const second = subscribeGlobalPushToTalk({ kind: "key", code: "KeyV" }, (pressed) => settings.push(pressed));
    assert.equal(await first.active, true);
    assert.equal(await second.active, true);
    assert.deepEqual(app.bindings, [{ kind: "key", code: "KeyV" }]);

    app.press(true);
    app.press(false);
    assert.deepEqual(call, [true, false]);
    assert.deepEqual(settings, [true, false]);

    first.unsubscribe();
    first.unsubscribe(); // twice is harmless
    assert.equal(app.listening(), true);
    second.unsubscribe();
    assert.equal(app.listening(), false);
    assert.deepEqual(app.bindings, [{ kind: "key", code: "KeyV" }, null]);
  });

  it("reports when the system refused the input hook", async () => {
    desktop(false);
    const subscription = subscribeGlobalPushToTalk({ kind: "mouse", button: 3 }, () => {});
    assert.equal(await subscription.active, false);
    subscription.unsubscribe();
  });
});

describe("sharing one app's sound", () => {
  const RATE = 48_000;
  const QUANTUM = 128;
  /** a block of interleaved stereo, each frame's left sample its index plus from, the right its negative */
  const stereo = (frames: number, from = 0) => {
    const samples = new Float32Array(frames * 2);
    for (let frame = 0; frame < frames; frame++) {
      samples[frame * 2] = (from + frame) / 100_000;
      samples[frame * 2 + 1] = -(from + frame) / 100_000;
    }
    return { channels: 2, sampleRate: RATE, samples };
  };
  const START = Math.round(RATE * START_SECONDS);
  const f32 = Math.fround;
  const quantum = () => [new Float32Array(QUANTUM).fill(9), new Float32Array(QUANTUM).fill(9)] as const;

  it("waits until a little sound has queued before playing, so the first block does not click", () => {
    const queue = new SoundQueue(RATE);
    const startFrames = Math.round(RATE * START_SECONDS);
    queue.push(stereo(startFrames - 1));
    const [left, right] = quantum();
    assert.equal(queue.pull(left, right), 0);
    assert.ok(left.every((sample) => sample === 0) && right.every((sample) => sample === 0));

    queue.push(stereo(1, startFrames - 1));
    assert.equal(queue.pull(left, right), QUANTUM);
    assert.equal(left[5], f32(5 / 100_000));
    assert.equal(right[5], f32(-5 / 100_000));
  });

  it("plays interleaved stereo in order, and mono in both channels", () => {
    const queue = new SoundQueue(RATE);
    queue.push(stereo(START * 2));
    const [left, right] = quantum();
    queue.pull(left, right);
    queue.pull(left, right);
    assert.equal(left[0], f32(QUANTUM / 100_000));

    const mono = new SoundQueue(RATE);
    const samples = new Float32Array(START).fill(0.25);
    mono.push({ channels: 1, sampleRate: RATE, samples });
    mono.pull(left, right);
    assert.equal(left[0], 0.25);
    assert.equal(right[0], 0.25);

    // past the second channel, channels are left out
    const surround = new SoundQueue(RATE);
    const six = new Float32Array(START * 6);
    for (let index = 0; index < six.length; index++) six[index] = (index % 6) / 10;
    surround.push({ channels: 6, sampleRate: RATE, samples: six });
    surround.pull(left, right);
    assert.equal(left[3], 0);
    assert.equal(right[3], f32(0.1));
  });

  it("plays silence once it runs dry, and waits to refill before playing again", () => {
    const queue = new SoundQueue(RATE);
    const startFrames = Math.round(RATE * START_SECONDS);
    queue.push(stereo(startFrames + 10));
    const [left, right] = quantum();
    let played = 0;
    while (queue.pull(left, right) === QUANTUM) played += QUANTUM;
    // the last pull played what was left, then silence
    assert.equal(left[QUANTUM - 1], 0);
    assert.ok(played < startFrames + 10);

    queue.push(stereo(QUANTUM));
    assert.equal(queue.pull(left, right), 0, "a few frames are not enough to start again");
  });

  it("drops the oldest sound when too much has queued, so the delay stays short", () => {
    const queue = new SoundQueue(RATE);
    const maxFrames = Math.round(RATE * MAX_SECONDS);
    const startFrames = Math.round(RATE * START_SECONDS);
    // a burst after a stall: a whole second at once
    queue.push(stereo(RATE));
    assert.equal(queue.size, startFrames);
    const [left, right] = quantum();
    queue.pull(left, right);
    // what plays is the newest sound, not the start of the burst
    assert.equal(left[0], f32((RATE - startFrames) / 100_000));
    assert.ok(queue.size <= maxFrames);
  });

  it("refuses sound at another rate, or that is not sound", () => {
    const queue = new SoundQueue(RATE);
    for (const block of [
      null,
      { channels: 2, sampleRate: 44_100, samples: new Float32Array(100) },
      { channels: 0, sampleRate: RATE, samples: new Float32Array(100) },
      { channels: 1.5, sampleRate: RATE, samples: new Float32Array(100) },
      { channels: 64, sampleRate: RATE, samples: new Float32Array(128) },
      { channels: 2, sampleRate: RATE, samples: [0.1, 0.2] },
      { channels: 2, sampleRate: RATE, samples: new Int16Array(100) },
    ]) {
      assert.equal(queue.push(block), false, JSON.stringify(block));
    }
    assert.equal(queue.size, 0);
  });

  it("answers the picker with the system's sound, an offered app, or none", () => {
    const apps = [
      { id: "app:1", name: "Music", icon: null },
      { id: "app:2", name: "Game", icon: null },
    ];
    const withApps = { requestId: 1, sources: [], audio: true, apps };
    assert.equal(defaultShareAudio(withApps), "system");
    assert.equal(shareAudioAnswer("system", withApps), true);
    assert.equal(shareAudioAnswer("app:2", withApps), "app:2");
    assert.equal(shareAudioAnswer("none", withApps), false);
    assert.equal(shareAudioAnswer("app:3", withApps), false);

    // the system's sound only where it is offered; an older desktop build offers no apps
    const noSystem = { requestId: 2, sources: [], audio: false, apps };
    assert.equal(defaultShareAudio(noSystem), "none");
    assert.equal(shareAudioAnswer("system", noSystem), false);
    const older = { requestId: 3, sources: [], audio: true };
    assert.equal(shareAudioAnswer("app:1", older), false);
    assert.equal(shareAudioAnswer("system", older), true);
  });
});

describe("stream viewers", () => {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

  it("round-trips what a viewer is watching, and whether they are asking for everyone's", () => {
    assert.deepEqual(decodeWatching(encodeWatching({ watching: ["a", "b"] })), { watching: ["a", "b"], sync: false });
    assert.deepEqual(decodeWatching(encodeWatching({ watching: [], sync: true })), { watching: [], sync: true });
    assert.deepEqual(decodeWatching(bytes({ watching: ["a", "a", "b"] })), { watching: ["a", "b"], sync: false });
  });

  it("ignores anything a peer sends that is not a watching list", () => {
    for (const payload of [
      new TextEncoder().encode("not json"),
      bytes(null),
      bytes(["a"]),
      bytes({}),
      bytes({ watching: "a" }),
      bytes({ watching: [1] }),
      bytes({ watching: [""] }),
      bytes({ watching: ["x".repeat(129)] }),
      bytes({ watching: Array.from({ length: 65 }, (_, index) => `id-${index}`) }),
      new Uint8Array(17 * 1024),
    ]) {
      assert.equal(decodeWatching(payload), null);
    }
  });

  it("lists each sharer's viewers in call order, leaving out anyone not in the call", () => {
    const watching = new Map([
      ["carol", ["alice"]],
      ["bob", ["alice", "dave"]],
      // nobody is their own audience
      ["alice", ["alice", "bob"]],
      // left the call, but their last message is still held
      ["erin", ["alice"]],
    ]);
    assert.deepEqual(viewersBySharer(watching, ["alice", "bob", "carol"]), {
      alice: ["bob", "carol"],
      bob: ["alice"],
    });
  });

  it("compares viewer maps by content", () => {
    assert.ok(sameViewers({ a: ["b", "c"] }, { a: ["b", "c"] }));
    assert.ok(!sameViewers({ a: ["b", "c"] }, { a: ["c", "b"] }));
    assert.ok(!sameViewers({ a: ["b"] }, { a: ["b"], c: ["d"] }));
    assert.ok(!sameViewers({ a: ["b"] }, { c: ["b"] }));
  });

  it("counts a stream as shown until every place drawing it lets go", () => {
    const shown = new ShownStreams();
    let changes = 0;
    const unsubscribe = shown.subscribe(() => changes++);

    const stage = shown.show("alice");
    const tile = shown.show("alice");
    stage();
    assert.ok(shown.has("alice"), "still on a tile");
    // letting go twice does not take the tile's share with it
    stage();
    assert.ok(shown.has("alice"));
    tile();
    assert.ok(!shown.has("alice"));
    assert.equal(changes, 4);

    unsubscribe();
    shown.show("bob");
    assert.equal(changes, 4);
  });

  it("tells a stream drawn in the page from one only in the floating player, counting both as watched", () => {
    const shown = new ShownStreams();
    const floating = shown.show("alice", "floating");
    const stage = shown.show("alice");
    assert.ok(shown.onPage("alice"));
    // leaving the call's page: still watched, so the sharer sees no change
    stage();
    assert.ok(shown.has("alice"));
    assert.ok(!shown.onPage("alice"));
    floating();
    assert.ok(!shown.has("alice"));
  });
});

describe("floating stream player", () => {
  const player = { width: 352, height: 198 };
  const viewport = { width: 1000, height: 700 };

  it("keeps the player inside the window", () => {
    assert.deepEqual(clampFloatingOffset({ right: 100, bottom: 50 }, player, viewport), { right: 100, bottom: 50 });
    // dragged past the edges it stops a margin short of them, on every side
    assert.deepEqual(clampFloatingOffset({ right: -40, bottom: 5 }, player, viewport), { right: 16, bottom: 16 });
    assert.deepEqual(clampFloatingOffset({ right: 900, bottom: 900 }, player, viewport), {
      right: 1000 - 352 - 16,
      bottom: 700 - 198 - 16,
    });
    // a window smaller than the player keeps its bottom right corner in view
    assert.deepEqual(clampFloatingOffset({ right: 200, bottom: 200 }, player, { width: 300, height: 150 }), {
      right: 16,
      bottom: 16,
    });
  });

  it("reads back a saved position, and falls back to the corner for anything else", () => {
    assert.deepEqual(parseFloatingOffset(JSON.stringify({ right: 40, bottom: 80 })), { right: 40, bottom: 80 });
    for (const stored of [null, "", "not json", "null", "[]", '{"right":"40","bottom":80}', '{"right":40}']) {
      assert.deepEqual(parseFloatingOffset(stored), DEFAULT_FLOATING_OFFSET);
    }
  });

  it("only announces a different watched stream", () => {
    const store = new WatchedStreamStore();
    let changes = 0;
    store.subscribe(() => changes++);
    const watched = { identity: "alice", channelId: 11, trackSid: "TR_1" };
    store.set(watched);
    const first = store.get();
    store.set({ ...watched });
    // the same stream keeps the same snapshot, which useSyncExternalStore relies on
    assert.equal(store.get(), first);
    store.set({ ...watched, trackSid: "TR_2" });
    store.set(null);
    store.set(null);
    assert.equal(changes, 3);
  });

  describe("docking onto the call panel", () => {
    const bar = { left: 20, top: 600, width: 260, height: 80 };

    it("docks when let go with its bottom edge near the panel's top, over or beside it", () => {
      const over = { left: 30, top: 600 - 150, width: 240, height: 135 };
      assert.equal(isNearDock(over, bar), true);
      // dropped a little below the panel's top still counts
      assert.equal(isNearDock({ ...over, top: 600 - 135 + 40 }, bar), true);
      // too high above it, or off to the side, does not
      assert.equal(isNearDock({ ...over, top: 200 }, bar), false);
      assert.equal(isNearDock({ ...over, left: 700 }, bar), false);
    });

    it("sits on top of the panel, as wide as it and inside the window", () => {
      assert.deepEqual(dockedPlayerBox(bar, viewport), { left: 20, bottom: 700 - 600 + DOCK_GAP, width: 260 });
      // a narrow panel and its dock share edges; free-floating minimums do not apply here
      assert.equal(dockedPlayerBox({ ...bar, width: 120 }, viewport).width, 120);
      // a panel near the right edge keeps the player in the window
      const edge = dockedPlayerBox({ ...bar, left: 900 }, viewport);
      assert.equal(edge.left + edge.width, 1000 - 16);
    });

    it("announces only real moves of the panel, and forgets a hover once it goes", () => {
      const anchor = new CallBarAnchorStore();
      let changes = 0;
      anchor.subscribe(() => changes++);
      anchor.setRect(bar);
      anchor.setRect({ ...bar });
      anchor.setHover(true);
      anchor.setHover(true);
      assert.equal(changes, 2);
      anchor.setRect(null);
      assert.deepEqual(anchor.get(), { rect: null, hover: false });
    });
  });
});

describe("voice ping", () => {
  const pair = (id: string, total: number, responses: number, current: number | null = 0.04) =>
    [
      id,
      {
        id,
        type: "candidate-pair",
        totalRoundTripTime: total,
        responsesReceived: responses,
        currentRoundTripTime: current,
      },
    ] as const;

  it("reads the pair the transport selected, not just any pair that answered", () => {
    const report = new Map<string, any>([
      pair("CP-relay", 3, 10, 0.3),
      pair("CP-direct", 0.5, 10, 0.05),
      ["T01", { id: "T01", type: "transport", selectedCandidatePairId: "CP-direct" }],
    ]);
    assert.deepEqual(selectedPairRtt(report), { pairId: "CP-direct", total: 0.5, responses: 10, current: 0.05 });
  });

  it("falls back to the pair Firefox marks, and has nothing before a check is answered", () => {
    const firefox = new Map<string, any>([pair("a", 1, 5), ["b", { ...pair("b", 0.2, 4)[1], selected: true }]]);
    assert.equal(selectedPairRtt(firefox)?.pairId, "b");
    const fresh = new Map<string, any>([
      ["T01", { id: "T01", type: "transport", selectedCandidatePairId: "p" }],
      pair("p", 0, 0, null),
    ]);
    assert.equal(selectedPairRtt(fresh), null);
    assert.equal(selectedPairRtt(new Map()), null);
  });

  it("averages the checks answered since the last reading, so one spike does not stick", () => {
    const first = { pairId: "p", total: 0.4, responses: 10, current: 0.04 };
    assert.equal(pingBetween(null, first), 40);
    // 24 checks in a minute at 50 ms, then a 400 ms one last
    const later = { pairId: "p", total: 0.4 + 23 * 0.05 + 0.4, responses: 34, current: 0.4 };
    assert.equal(pingBetween(first, later), 65);
    assert.equal(pingBetween(later, { ...later, current: 0.07 }), 70);
    // a new pair after an ICE restart starts its own average
    assert.equal(pingBetween(later, { pairId: "q", total: 0.09, responses: 3, current: 0.03 }), 30);
    assert.equal(pingBetween(later, { ...later, current: null }), null);
    // answered checks with no running total are not a 0 ms ping
    assert.equal(pingBetween(null, { pairId: "p", total: 0, responses: 10, current: 0.04 }), 40);
  });

  it("grades the ping and only announces real changes", () => {
    assert.deepEqual(
      [pingQuality(100), pingQuality(101), pingQuality(250), pingQuality(251)],
      ["good", "fair", "fair", "poor"],
    );
    const store = new VoicePingStore();
    let changes = 0;
    store.subscribe(() => changes++);
    store.set(42);
    store.set(42);
    store.set(null);
    assert.equal(changes, 2);
    assert.equal(store.get(), null);
  });
});

describe("switching what a stream shows", () => {
  /** an app's sound being shared, logging what is done to it and when */
  const appSound = (name: string, log: string[]) => ({
    name,
    release: () => log.push(`release ${name}`),
    stop: () => log.push(`stop ${name}`),
  });
  const track = (id: string) => ({ id }) as unknown as MediaStreamTrack;

  it("hands an app's sound to the next app without telling the desktop app to stop", async () => {
    const log: string[] = [];
    const next = appSound("game", log);
    const audio = await nextShareAudio({
      displayAudio: null,
      wantsAudio: true,
      previousApp: appSound("browser", log),
      startApp: async () => {
        log.push("start");
        return { status: "started" as const, capture: next };
      },
    });
    // let go here before the new start, so the old one's "ended" cannot fire for it; a stop would end the new capture
    assert.deepEqual(log, ["release browser", "start"]);
    assert.deepEqual(audio, { kind: "app", capture: next });
  });

  it("ends the old app's sound in the desktop app when the new source brings its own or none", async () => {
    for (const [displayAudio, wantsAudio, kind] of [
      [track("system"), true, "display"],
      [null, false, "none"],
    ] as const) {
      const log: string[] = [];
      const audio = await nextShareAudio({
        displayAudio,
        wantsAudio,
        previousApp: appSound("browser", log),
        startApp: async () => {
          log.push("start");
          return { status: "none" as const };
        },
      });
      assert.deepEqual(log, ["stop browser"]);
      assert.equal(audio.kind, kind);
    }
  });

  it("stops the old app after a new pick with no app, and says when an app's sound failed", async () => {
    for (const status of ["none", "failed"] as const) {
      const log: string[] = [];
      const audio = await nextShareAudio({
        displayAudio: null,
        wantsAudio: true,
        previousApp: appSound("browser", log),
        startApp: async () => {
          log.push("start");
          return { status };
        },
      });
      assert.deepEqual(log, ["release browser", "start", "stop browser"]);
      assert.deepEqual(audio, { kind: "none", failed: status === "failed" });
    }
    // without an app before, a share simply picks up the new sound
    assert.deepEqual(
      await nextShareAudio({
        displayAudio: track("tab"),
        wantsAudio: true,
        previousApp: null,
        startApp: async () => ({ status: "none" as const }),
      }),
      { kind: "display", track: track("tab") },
    );
  });
});

describe("manual microphone and camera capture", () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  const track = () => ({
    stopped: false,
    stop() {
      this.stopped = true;
    },
  });

  it("stops a capture when publication fails and permits another attempt", async () => {
    const owner = new RtcTrackCapture<ReturnType<typeof track>>();
    const failed = track();
    await assert.rejects(
      owner.publish(
        async () => failed,
        async () => {
          throw new Error("denied");
        },
        () => true,
        async () => {},
      ),
    );
    assert.equal(failed.stopped, true);
    const next = track();
    assert.equal(
      await owner.publish(
        async () => next,
        async () => {},
        () => true,
        async () => {},
      ),
      next,
    );
    assert.equal(next.stopped, false);
  });

  it("cancels a pending permission prompt without publishing the resulting track", async () => {
    const owner = new RtcTrackCapture<ReturnType<typeof track>>();
    const capture = deferred<ReturnType<typeof track>>();
    let published = false;
    const pending = owner.publish(
      () => capture.promise,
      async () => {
        published = true;
      },
      () => true,
      async () => {},
    );
    owner.cancel();
    const captured = track();
    capture.resolve(captured);
    assert.equal(await pending, null);
    assert.equal(captured.stopped, true);
    assert.equal(published, false);
  });

  it("stops immediately during publication, then removes the late publication", async () => {
    const owner = new RtcTrackCapture<ReturnType<typeof track>>();
    const captured = track();
    const publishing = deferred<void>();
    const started = deferred<void>();
    let unpublished = false;
    const pending = owner.publish(
      async () => captured,
      async () => {
        started.resolve();
        await publishing.promise;
      },
      () => true,
      async () => {
        unpublished = true;
      },
    );
    await started.promise;
    owner.cancel();
    assert.equal(captured.stopped, true);
    publishing.resolve();
    assert.equal(await pending, null);
    assert.equal(unpublished, true);
  });

  it("deduplicates rapid toggles and refuses a track for a replaced participant", async () => {
    const owner = new RtcTrackCapture<ReturnType<typeof track>>();
    const capture = deferred<ReturnType<typeof track>>();
    let captures = 0;
    let current = true;
    const begin = () =>
      owner.publish(
        () => {
          captures++;
          return capture.promise;
        },
        async () => {},
        () => current,
        async () => {},
      );
    const first = begin();
    assert.equal(await begin(), null);
    current = false;
    const captured = track();
    capture.resolve(captured);
    assert.equal(await first, null);
    assert.equal(captured.stopped, true);
    assert.equal(captures, 1);
  });
});

describe("entrance sounds", () => {
  it("finds a server's sound, and nothing for a server without one or a damaged entry", () => {
    const sounds = { "4": 12, "9": 0, "11": 2.5 } as Record<string, number>;
    assert.equal(entranceSoundFor(sounds, 4), 12);
    for (const serverId of [5, 9, 11]) assert.equal(entranceSoundFor(sounds, serverId), null);
    assert.equal(entranceSoundFor(undefined, 4), null);
  });

  it("sets, replaces and clears one server's sound without touching the others or the saved copy", () => {
    const saved = { "4": 12 };
    const added = withEntranceSound(saved, 7, 3);
    assert.deepEqual(added, { "4": 12, "7": 3 });
    assert.deepEqual(withEntranceSound(added, 4, 8), { "4": 8, "7": 3 });
    assert.deepEqual(withEntranceSound(added, 4, null), { "7": 3 });
    assert.deepEqual(withEntranceSound(undefined, 2, 5), { "2": 5 });
    assert.deepEqual(saved, { "4": 12 });
  });
});

/** local storage as far as lib/lastPlace uses it */
function memoryStore() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("where the app opens again", () => {
  const ana = { userId: 1, instance: "" };

  it("opens the server last open, and the channel last open in each server", () => {
    const store = memoryStore();
    assert.deepEqual(readLastPlace(ana, store), { serverId: null, channels: [] });
    rememberServerPlace(ana, 4, null, store);
    rememberServerPlace(ana, 4, 40, store);
    rememberServerPlace(ana, 5, 50, store);
    rememberServerPlace(ana, 4, 41, store);
    const place = readLastPlace(ana, store);
    assert.equal(place.serverId, 4);
    assert.deepEqual(place.channels, [
      [4, 41],
      [5, 50],
    ]);
    // opening a server keeps the channel it had, until another is opened there
    rememberServerPlace(ana, 5, null, store);
    assert.equal(rememberedChannel(readLastPlace(ana, store), 5, [{ id: 50 }, { id: 51 }]), 50);
    assert.equal(rememberedServer(readLastPlace(ana, store), [{ id: 4 }, { id: 5 }]), 5);
  });

  it("falls back once the server is left or the channel is gone", () => {
    const store = memoryStore();
    rememberServerPlace(ana, 4, 40, store);
    const place = readLastPlace(ana, store);
    assert.equal(rememberedServer(place, [{ id: 5 }]), null);
    assert.equal(rememberedChannel(place, 4, [{ id: 42 }]), null);
    assert.equal(rememberedChannel(place, 5, [{ id: 40 }]), null);
  });

  it("keeps each account on each instance apart, and the last fifty servers", () => {
    const store = memoryStore();
    rememberServerPlace(ana, 4, 40, store);
    assert.equal(readLastPlace({ userId: 2, instance: "" }, store).serverId, null);
    assert.equal(readLastPlace({ userId: 1, instance: "https://other.example" }, store).serverId, null);
    for (let server = 100; server < 160; server++) rememberServerPlace(ana, server, server * 10, store);
    const { channels } = readLastPlace(ana, store);
    assert.equal(channels.length, 50);
    assert.deepEqual(channels[0], [159, 1590]);
  });

  it("ignores what it cannot read, and storage that refuses", () => {
    const store = memoryStore();
    store.values.set("refract:last-place::1", '{"serverId":"4","channels":[[4,40],[0,1],"x",[5]]}');
    assert.deepEqual(readLastPlace(ana, store), { serverId: null, channels: [[4, 40]] });
    store.values.set("refract:last-place::1", "{not json");
    assert.deepEqual(readLastPlace(ana, store), { serverId: null, channels: [] });
    const refusing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    rememberServerPlace(ana, 4, 40, refusing);
    rememberCall(ana, { channelId: 9, serverId: null, name: "Bo", at: 0 }, refusing);
    assert.equal(takeRecentCall(ana, 0, refusing), null);
  });
});

describe("offering to rejoin a call", () => {
  const ana = { userId: 1, instance: "" };
  const call = { channelId: 11, serverId: 4, name: "General in Lounge", at: 1_000_000 };

  it("offers a call the app went away from recently, once", () => {
    const store = memoryStore();
    rememberCall(ana, call, store);
    assert.equal(takeRecentCall({ userId: 2, instance: "" }, call.at, store), null);
    assert.deepEqual(takeRecentCall(ana, call.at + REJOIN_OFFER_MS, store), call);
    assert.equal(takeRecentCall(ana, call.at + 1, store), null);
  });

  it("offers nothing for a call that ended long ago, or later than now, or was left", () => {
    const store = memoryStore();
    rememberCall(ana, call, store);
    assert.equal(takeRecentCall(ana, call.at + REJOIN_OFFER_MS + 1, store), null);
    rememberCall(ana, call, store);
    assert.equal(takeRecentCall(ana, call.at - 1, store), null);
    rememberCall(ana, call, store);
    rememberCall(ana, null, store);
    assert.equal(takeRecentCall(ana, call.at, store), null);
  });

  it("names a call it knows nothing about plainly, and refuses a malformed one", () => {
    const store = memoryStore();
    rememberCall(ana, { ...call, serverId: null, name: " " }, store);
    assert.equal(takeRecentCall(ana, call.at, store)?.name, "the call");
    store.values.set("refract:last-call::1", JSON.stringify({ ...call, channelId: -1 }));
    assert.equal(takeRecentCall(ana, call.at, store), null);
    store.values.set("refract:last-call::1", JSON.stringify({ ...call, serverId: "4" }));
    assert.equal(takeRecentCall(ana, call.at, store), null);
  });
});

describe("volume for each app someone calls from", () => {
  it("keeps the mobile app's volume apart, defaulting to 100% rather than the desktop one", () => {
    const boosted = { volumePercent: 400, mobileVolumePercent: null };
    assert.equal(peerVolumePercent(boosted), 400);
    assert.equal(peerVolumePercent(boosted, "desktop"), 400);
    assert.equal(peerVolumePercent(boosted, "mobile"), 100);
    assert.equal(peerVolumePercent({ volumePercent: null, mobileVolumePercent: 30 }, "mobile"), 30);
    // older servers say nothing about the mobile app
    assert.equal(peerVolumePercent({ volumePercent: 250 }, "mobile"), 100);
    assert.equal(peerVolumePercent(undefined, "mobile"), 100);
  });
});

describe("a shown stream's live figures", () => {
  const codec = ["codec-1", { type: "codec", id: "codec-1", mimeType: "video/H264" }] as const;
  const layer = (id: string, at: number, bytesSent: number, extra: Record<string, unknown> = {}) =>
    [id, { type: "outbound-rtp", kind: "video", id, timestamp: at, bytesSent, codecId: "codec-1", ...extra }] as const;

  it("reports what a simulcast share sends: the largest layer's picture, every layer's bitrate", () => {
    const first = readOutboundStream(
      new Map<string, any>([
        codec,
        layer("q", 1_000, 10_000, { frameWidth: 960, frameHeight: 540, framesSent: 30 }),
        layer("f", 1_000, 90_000, { frameWidth: 1920, frameHeight: 1080, framesSent: 60, framesPerSecond: 60 }),
      ]),
      null,
    );
    assert.ok(first);
    // the first reading has nothing to work a rate out against
    assert.equal(first.stats.bitrate, null);
    assert.equal(first.stats.fps, 60);
    assert.equal(first.stats.width, 1920);
    assert.equal(first.stats.codec, "H264");

    const second = readOutboundStream(
      new Map<string, any>([
        codec,
        layer("q", 2_000, 110_000, { frameWidth: 960, frameHeight: 540 }),
        layer("f", 2_000, 890_000, {
          frameWidth: 1920,
          frameHeight: 1080,
          framesSent: 118,
          encoderImplementation: "MediaFoundationVideoEncodeAccelerator",
          qualityLimitationReason: "none",
        }),
      ]),
      first.sample,
    );
    assert.ok(second);
    // 900 kB more over a second, both layers counted
    assert.equal(second.stats.bitrate, 900_000 * 8);
    // no framesPerSecond: worked out from frames sent on the same layer
    assert.equal(second.stats.fps, 58);
    assert.equal(second.stats.hardware, true);
    assert.equal(second.stats.limitation, null);
    assert.equal(isHeldBack(second.stats), false);
  });

  it("takes libvpx for software and flags a share held back by the processor", () => {
    const reading = readOutboundStream(
      new Map<string, any>([
        layer("f", 1_000, 1, {
          frameWidth: 1280,
          encoderImplementation: "SimulcastEncoderAdapter (libvpx, libvpx)",
          qualityLimitationReason: "cpu",
        }),
      ]),
      null,
    );
    assert.equal(reading?.stats.hardware, false);
    assert.equal(reading?.stats.codec, null);
    assert.equal(reading?.stats.limitation, "cpu");
    assert.equal(isHeldBack(reading!.stats), true);
    // the browser's own flag wins over the name
    const flagged = readOutboundStream(
      new Map<string, any>([layer("f", 1_000, 1, { encoderImplementation: "libvpx", powerEfficientEncoder: true })]),
      null,
    );
    assert.equal(flagged?.stats.hardware, true);
    assert.equal(readOutboundStream(new Map(), null), null);
  });

  it("reports what a viewer receives, with the packets lost since the last reading", () => {
    const inbound = (
      at: number,
      bytesReceived: number,
      framesDecoded: number,
      packetsLost: number,
      packetsReceived: number,
    ) =>
      new Map<string, any>([
        codec,
        [
          "in",
          {
            type: "inbound-rtp",
            kind: "video",
            id: "in",
            timestamp: at,
            bytesReceived,
            framesDecoded,
            packetsLost,
            packetsReceived,
            frameWidth: 2560,
            frameHeight: 1440,
            codecId: "codec-1",
            decoderImplementation: "D3D11VideoDecoder",
          },
        ],
        ["audio", { type: "inbound-rtp", kind: "audio", id: "audio", timestamp: at, bytesReceived: 5 }],
      ]);
    const first = readInboundStream(inbound(0, 0, 0, 2, 100), null);
    assert.equal(first?.stats.packetLoss, null);
    const second = readInboundStream(inbound(500, 250_000, 15, 3, 199), first!.sample);
    assert.ok(second);
    assert.equal(second.stats.bitrate, 4_000_000);
    assert.equal(second.stats.fps, 30);
    assert.equal(second.stats.packetLoss, 1);
    assert.equal(second.stats.width, 2560);
    assert.equal(second.stats.hardware, true);
    assert.equal(second.stats.limitation, null);
    // counters that went backwards (a new stream) give no rate rather than a negative one
    const reset = readInboundStream(inbound(1_000, 10, 1, 0, 1), second.sample);
    assert.equal(reset?.stats.bitrate, null);
    assert.equal(reset?.stats.fps, null);
    assert.equal(reset?.stats.packetLoss, null);
  });

  it("shows bitrates as a person reads them", () => {
    assert.equal(formatBitrate(6_240_000), "6.2 Mb/s");
    assert.equal(formatBitrate(850_400), "850 kb/s");
  });
});

describe("a screen share's codec", () => {
  it("is published only in codecs this browser encodes, with VP9 and AV1 also needing livekit's say-so", () => {
    const mimes = ["video/VP8", "video/H264", "video/VP9", "video/AV1", "video/rtx"];
    assert.deepEqual(publishableCodecs(mimes, { vp9: true, av1: true }), ["vp8", "h264", "vp9", "av1"]);
    assert.deepEqual(publishableCodecs(mimes, { vp9: false, av1: false }), ["vp8", "h264"]);
    // VP8 stays, as livekit falls back to it
    assert.deepEqual(publishableCodecs([], { vp9: true, av1: true }), ["vp8"]);
  });

  it("is H.264 automatically only where a hardware encoder does it", () => {
    const all = ["vp8", "h264"] as const;
    assert.deepEqual(pickAutoCodec({ supported: true, powerEfficient: true }, all), { codec: "h264", hardware: true });
    assert.deepEqual(pickAutoCodec({ supported: true, powerEfficient: false }, all), { codec: "vp8", hardware: false });
    assert.deepEqual(pickAutoCodec(null, all), { codec: "vp8", hardware: false });
    assert.deepEqual(pickAutoCodec({ supported: true, powerEfficient: true }, ["vp8"]), {
      codec: "vp8",
      hardware: false,
    });
  });

  it("keeps a choice the browser can encode, and treats anything else as automatic", async () => {
    const encoding = { width: 1920, height: 1080, frameRate: 60, bitrate: 8_000_000 };
    assert.equal(await shareCodec("vp9", encoding, ["vp8", "h264", "vp9"]), "vp9");
    // nothing to ask in Node, so automatic is VP8
    assert.equal(await shareCodec("av1", encoding, ["vp8", "h264"]), "vp8");
    assert.equal(await shareCodec("auto", encoding, ["vp8", "h264"]), "vp8");
    assert.equal(normalizeScreenShareCodec("h264"), "h264");
    assert.equal(normalizeScreenShareCodec("h265"), "auto");
    assert.equal(normalizeScreenShareCodec(undefined), "auto");
  });
});

describe("who is in each call", () => {
  const getServersLiveData = api.live.getServersLiveData;
  const getPrivateLiveData = api.live.getPrivateLiveData;
  const caller = (id: number, streams: { streamType: "screen"; streamData: object }[] = []) => ({
    id,
    guid: `guid-${id}`,
    username: `user-${id}`,
    isMuted: false,
    isDeaf: false,
    streams,
  });

  afterEach(() => {
    api.live.getServersLiveData = getServersLiveData;
    api.live.getPrivateLiveData = getPrivateLiveData;
    liveChannelStore.clear();
    fetchScheduler.clear();
    mock.timers.reset();
  });

  it("follows a call through its events and leaves every other call as it was", () => {
    const events = liveChannelStore.events();
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 5,
      channelLive: { channelId: 5, users: [caller(1)], lastUpdated: 100 },
    });
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 6,
      channelLive: { channelId: 6, users: [caller(2)], lastUpdated: 100 },
    });
    const other = liveChannelStore.get(6);
    let changes = 0;
    const unsubscribe = liveChannelStore.subscribe(() => changes++);

    events[SocketEventType.CHANNEL_USER_SCREEN_START]({
      channelId: 5,
      channelLive: { channelId: 5, users: [caller(1, [{ streamType: "screen", streamData: {} }])], lastUpdated: 200 },
    });
    assert.equal(changes, 1);
    assert.equal(liveChannelStore.get(5)?.users?.[0].streams[0].streamType, "screen");
    assert.equal(liveChannelStore.get(6), other);
    assert.equal(liveChannelStore.all()[6], other);

    // delivered late, and older than what is held: nothing changes
    events[SocketEventType.CHANNEL_LIVE_UPDATED]({
      channelId: 5,
      channelLive: { channelId: 5, users: [], lastUpdated: 150 },
    });
    assert.equal(changes, 1);
    assert.equal(liveChannelStore.get(5)?.users?.length, 1);

    // the record expired under a long call: only the one who left goes
    events[SocketEventType.CHANNEL_PARTICIPANT_LEFT]({ channelId: 6, userId: 2 });
    assert.deepEqual(liveChannelStore.get(6)?.users, []);

    events[SocketEventType.CHANNEL_ROOM_FINISHED]({ channelId: 5 });
    assert.equal(liveChannelStore.get(5), undefined);
    assert.equal(5 in liveChannelStore.all(), false);
    unsubscribe();
  });

  it("takes the calls already running from the API, but not an answer meant for the last session", async () => {
    let answer!: (value: unknown) => void;
    api.live.getServersLiveData = (() => new Promise((resolve) => (answer = resolve))) as any;
    const loading = liveChannelStore.loadServers();
    liveChannelStore.clear();
    answer({ channels: [{ channelId: 5, users: [caller(1)] }] });
    await loading;
    assert.equal(liveChannelStore.get(5), undefined);

    api.live.getServersLiveData = (async () => ({
      channels: [{ channelId: 5, serverId: 1, users: [caller(1)] }],
    })) as any;
    await liveChannelStore.loadServers();
    assert.equal(liveChannelStore.get(5)?.serverId, 1);
    assert.equal(liveChannelStore.all()[5], liveChannelStore.get(5));
  });

  it("keeps a federated socket refresh that arrives before the cached API snapshot", async () => {
    let answer!: (value: unknown) => void;
    api.live.getServersLiveData = (() => new Promise((resolve) => (answer = resolve))) as any;
    const loading = liveChannelStore.loadServers();
    liveChannelStore.events()[SocketEventType.CHANNEL_LIVE_UPDATED]({
      channelId: 5,
      channelLive: { channelId: 5, serverId: 1, users: [caller(1)], lastUpdated: 200 },
    });
    const refreshed = liveChannelStore.get(5);
    answer({
      channels: [
        { channelId: 5, serverId: 1, users: [], lastUpdated: 100 },
        { channelId: 6, serverId: 1, users: [caller(2)], lastUpdated: 100 },
      ],
    });
    await loading;
    assert.equal(liveChannelStore.get(5), refreshed);
    assert.deepEqual(liveChannelStore.get(6)?.users, [caller(2)]);
  });

  it("does not revive finished calls when an older HTTP snapshot completes", async () => {
    const events = liveChannelStore.events();
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 5,
      channelLive: { channelId: 5, users: [caller(1)] },
    });
    let answer!: (value: unknown) => void;
    api.live.getServersLiveData = (() => new Promise((resolve) => (answer = resolve))) as any;
    const loading = liveChannelStore.loadServers();
    events[SocketEventType.CHANNEL_ROOM_FINISHED]({ channelId: 5 });
    // The finish event can arrive before this client ever saw the call.
    events[SocketEventType.CHANNEL_ROOM_FINISHED]({ channelId: 6 });
    answer({ channels: [5, 6].map((channelId) => ({ channelId, users: [caller(1)] })) });
    await loading;
    assert.equal(liveChannelStore.get(5), undefined);
    assert.equal(liveChannelStore.get(6), undefined);
  });

  it("ignores an older cached snapshot even when the newer event preceded its request", async () => {
    liveChannelStore.events()[SocketEventType.CHANNEL_LIVE_UPDATED]({
      channelId: 5,
      channelLive: { channelId: 5, users: [caller(1)], lastUpdated: 200 },
    });
    const refreshed = liveChannelStore.get(5);
    api.live.getServersLiveData = (async () => ({
      channels: [{ channelId: 5, users: [], lastUpdated: 100 }],
    })) as any;
    await liveChannelStore.loadServers();
    assert.equal(liveChannelStore.get(5), refreshed);
  });

  it("reads every call again when the socket comes back, dropping who left while it was away", async () => {
    const events = liveChannelStore.events();
    // before anything has been read, the first connection is the startup load's
    events.connect!(undefined);
    assert.equal(fetchScheduler.isPending(RESOURCES.liveCalls), false);

    api.live.getServersLiveData = (async () => ({
      channels: [
        { channelId: 5, serverId: 1, users: [caller(1), caller(2)], lastUpdated: 100 },
        { channelId: 6, serverId: 1, users: [caller(3)], lastUpdated: 100 },
      ],
    })) as any;
    await liveChannelStore.loadServers();
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 7,
      channelLive: { channelId: 7, serverId: null, users: [caller(4)], lastUpdated: 100 },
    });
    const untouched = liveChannelStore.get(6);

    // asleep: this user dropped out of 5, and the calls in 7 and 9 came and went unheard
    api.live.getServersLiveData = (async () => ({
      channels: [
        { channelId: 5, serverId: 1, users: [caller(2)], lastUpdated: 300 },
        { channelId: 6, serverId: 1, users: [caller(3)], lastUpdated: 100 },
        { channelId: 8, serverId: 2, users: [caller(5)], lastUpdated: 250 },
      ],
    })) as any;
    api.live.getPrivateLiveData = (async () => ({ channels: [] })) as any;
    events.connect!(undefined);
    assert.equal(fetchScheduler.isPending(RESOURCES.liveCalls), true);
    await liveChannelStore.refresh();

    assert.deepEqual(liveChannelStore.get(5)?.users, [caller(2)]);
    assert.equal(liveChannelStore.get(6), untouched);
    assert.equal(liveChannelStore.get(7), undefined);
    assert.deepEqual(liveChannelStore.get(8)?.users, [caller(5)]);
    assert.equal(7 in liveChannelStore.all(), false);
  });

  it("keeps what one half could not answer for, and what an event said while it was asked", async () => {
    const events = liveChannelStore.events();
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 5,
      channelLive: { channelId: 5, serverId: 1, users: [caller(1)], lastUpdated: 100 },
    });
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 7,
      channelLive: { channelId: 7, serverId: null, users: [caller(4)], lastUpdated: 100 },
    });
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 9,
      channelLive: { channelId: 9, serverId: 1, users: [caller(6)], lastUpdated: 100 },
    });

    // the conversations' read fails: the private call stays, the server's ended call goes
    let answer!: (value: unknown) => void;
    api.live.getServersLiveData = (() => new Promise((resolve) => (answer = resolve))) as any;
    api.live.getPrivateLiveData = (async () => {
      throw new Error("offline");
    }) as any;
    const refreshing = liveChannelStore.refresh();
    // heard while the answer was on its way: newer than the answer, whatever it says
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({
      channelId: 9,
      channelLive: { channelId: 9, serverId: 1, users: [caller(6), caller(7)], lastUpdated: 400 },
    });
    answer({ channels: [] });
    await refreshing;

    assert.equal(liveChannelStore.get(5), undefined);
    assert.deepEqual(liveChannelStore.get(7)?.users, [caller(4)]);
    assert.equal(liveChannelStore.get(9)?.users?.length, 2);

    // an answer for the account signed in before is for nobody now
    api.live.getServersLiveData = (() => new Promise((resolve) => (answer = resolve))) as any;
    api.live.getPrivateLiveData = (async () => ({ channels: [] })) as any;
    const stale = liveChannelStore.refresh();
    liveChannelStore.clear();
    answer({ channels: [{ channelId: 5, serverId: 1, users: [caller(1)], lastUpdated: 500 }] });
    await stale;
    assert.equal(liveChannelStore.get(5), undefined);
  });

  it("asks again when the read after a reconnection did not get through, a few times", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    // the wait before a read, as the scheduler coalesces them
    const read = async (after = 0) => {
      mock.timers.tick(after);
      mock.timers.tick(250);
      await settle();
    };
    const events = liveChannelStore.events();
    api.live.getServersLiveData = (async () => ({
      channels: [{ channelId: 5, serverId: 1, users: [caller(1), caller(2)], lastUpdated: 100 }],
    })) as any;
    await liveChannelStore.loadServers();

    // just awake: the socket is back, but the requests do not get through yet
    let reads = 0;
    const offline = (async () => {
      throw new Error("offline");
    }) as any;
    api.live.getServersLiveData = (() => (reads++, offline())) as any;
    api.live.getPrivateLiveData = offline;
    events.connect!(undefined);
    await read();
    assert.equal(reads, 1);
    assert.equal(liveChannelStore.get(5)?.users?.length, 2);
    await read(2_000);
    assert.equal(reads, 2);

    // then they do: who left while it slept goes, and nothing more is asked
    api.live.getServersLiveData = (async () => {
      reads++;
      return { channels: [{ channelId: 5, serverId: 1, users: [caller(2)], lastUpdated: 300 }] };
    }) as any;
    api.live.getPrivateLiveData = (async () => ({ channels: [] })) as any;
    await read(6_000);
    assert.equal(reads, 3);
    assert.deepEqual(liveChannelStore.get(5)?.users, [caller(2)]);
    await read(60_000);
    assert.equal(reads, 3);

    // one half failing is asked again too, and it gives up in the end: the next reconnection starts over
    api.live.getPrivateLiveData = offline;
    events.connect!(undefined);
    await read();
    await read(2_000);
    await read(6_000);
    await read(20_000);
    assert.equal(reads, 7);
    await read(120_000);
    assert.equal(reads, 7);
    events.connect!(undefined);
    await read();
    assert.equal(reads, 8);
  });
});

describe("hotkeys for the call's controls", () => {
  const held = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
  const press = (code: string, key: string, modifiers: Partial<typeof held> = {}) => ({
    ...held,
    ...modifiers,
    code,
    key,
  });

  it("has a named control for everything a hotkey can run", () => {
    assert.deepEqual(
      HOTKEY_CONTROLS.map((control) => control.action),
      [...HOTKEY_ACTIONS],
    );
  });

  it("reads a press into the key and the modifiers held with it, named by position", () => {
    assert.deepEqual(hotkeyFromKey(press("KeyM", "M", { ctrlKey: true, shiftKey: true }), "win32"), {
      kind: "key",
      code: "KeyM",
      ctrl: true,
      shift: true,
      label: "Ctrl + Shift + M",
    });
    // Shift and AltGr change the character; the key stays the one that was pressed
    assert.equal(hotkeyFromKey(press("Digit1", "!", { shiftKey: true }), "win32")?.label, "Shift + 1");
    assert.equal(hotkeyFromKey(press("KeyQ", "@", { ctrlKey: true, altKey: true }), "linux")?.label, "Ctrl + Alt + Q");
    assert.equal(hotkeyFromKey(press("F9", "F9"), "win32")?.label, "F9");
    assert.equal(hotkeyFromKey(press("Numpad5", "5", { altKey: true }), "darwin")?.label, "Option + 5");
    assert.equal(hotkeyFromKey(press("KeyK", "k", { metaKey: true }), "darwin")?.label, "Cmd + K");
    assert.equal(hotkeyFromKey(press("KeyK", "k", { metaKey: true }), "win32")?.label, "Win + K");

    // a modifier on its way down is not a hotkey yet, and Escape cancels
    assert.equal(hotkeyFromKey(press("ControlLeft", "Control", { ctrlKey: true })), null);
    assert.equal(hotkeyFromKey(press("ShiftRight", "Shift", { shiftKey: true })), null);
    assert.equal(hotkeyFromKey(press("Escape", "Escape")), null);
    // Enter, Tab and Backspace keep their job unless something is held with them
    assert.equal(hotkeyFromKey(press("Enter", "Enter")), null);
    assert.equal(hotkeyFromKey(press("Tab", "Tab", { shiftKey: true })), null);
    assert.equal(hotkeyFromKey(press("Enter", "Enter", { ctrlKey: true }), "win32")?.label, "Ctrl + Enter");

    assert.deepEqual(hotkeyFromMouse({ ...held, altKey: true, button: 3 }, "win32"), {
      kind: "mouse",
      button: 3,
      alt: true,
      label: "Alt + Mouse 4",
    });
    assert.equal(hotkeyFromMouse({ ...held, button: 0 }), null);
    assert.equal(hotkeyFromMouse({ ...held, ctrlKey: true, button: 2 }), null);
  });

  it("runs a control only for its own key with exactly its modifiers", () => {
    const mute = hotkeyFromKey(press("KeyM", "M", { ctrlKey: true, shiftKey: true }), "win32")!;
    const deafen = hotkeyFromKey(press("F9", "F9"), "win32")!;
    const leave = hotkeyFromMouse({ ...held, button: 4 }, "win32")!;
    const bindings = { toggleMute: mute, toggleDeafen: deafen, leaveCall: leave };

    assert.equal(hotkeyForKey(bindings, press("KeyM", "M", { ctrlKey: true, shiftKey: true })), "toggleMute");
    assert.equal(hotkeyForKey(bindings, press("KeyM", "m", { ctrlKey: true })), null);
    assert.equal(hotkeyForKey(bindings, press("KeyM", "m")), null);
    assert.equal(hotkeyForKey(bindings, press("KeyM", "M", { ctrlKey: true, shiftKey: true, altKey: true })), null);
    assert.equal(hotkeyForKey(bindings, press("F9", "F9")), "toggleDeafen");
    assert.equal(hotkeyForKey(bindings, press("F9", "F9", { shiftKey: true })), null);
    assert.equal(hotkeyForMouse(bindings, { ...held, button: 4 }), "leaveCall");
    assert.equal(hotkeyForMouse(bindings, { ...held, button: 3 }), null);
    assert.equal(hotkeyForMouse(bindings, { ...held, ctrlKey: true, button: 4 }), null);
    assert.equal(hotkeyForKey({}, press("F9", "F9")), null);
  });

  it("leaves a key that types alone while a text box has the keyboard", () => {
    const plain = (code: string, key: string) => hotkeyFromKey(press(code, key), "win32")!;
    assert.equal(hotkeyTypes(plain("KeyM", "m")), true);
    assert.equal(hotkeyTypes(plain("Space", " ")), true);
    assert.equal(hotkeyTypes(plain("Numpad5", "5")), true);
    assert.equal(hotkeyTypes(hotkeyFromKey(press("KeyM", "M", { shiftKey: true }), "win32")!), true);
    assert.equal(hotkeyTypes(plain("F9", "F9")), false);
    assert.equal(hotkeyTypes(plain("Pause", "Pause")), false);
    assert.equal(hotkeyTypes(hotkeyFromKey(press("KeyM", "m", { ctrlKey: true }), "win32")!), false);
    assert.equal(hotkeyTypes(hotkeyFromMouse({ ...held, button: 3 }, "win32")!), false);
  });

  it("gives a press to one control at a time, and tells the desktop app only what to listen for", () => {
    const combo = hotkeyFromKey(press("KeyM", "M", { ctrlKey: true, shiftKey: true }), "win32")!;
    const other = hotkeyFromKey(press("F9", "F9"), "win32")!;
    let bindings = assignHotkey({}, "toggleMute", combo);
    bindings = assignHotkey(bindings, "toggleDeafen", other);
    assert.deepEqual(bindings, { toggleMute: combo, toggleDeafen: other });

    // bound to another control, the same press moves to it rather than running both
    bindings = assignHotkey(bindings, "leaveCall", { ...combo });
    assert.deepEqual(bindings, { toggleDeafen: other, leaveCall: combo });
    assert.deepEqual(assignHotkey(bindings, "toggleDeafen", null), { leaveCall: combo });
    assert.deepEqual(assignHotkey(bindings, "toggleCamera", null), bindings);

    assert.deepEqual(desktopHotkeys(bindings), [
      { action: "toggleDeafen", binding: { kind: "key", code: "F9" } },
      { action: "leaveCall", binding: { kind: "key", code: "KeyM", ctrl: true, shift: true } },
    ]);
    assert.deepEqual(desktopHotkeys({}), []);
  });

  it("tells its readers when the desktop app says which of them it hears everywhere", () => {
    let changes = 0;
    const stop = globalHotkeys.subscribe(() => changes++);
    assert.equal(globalHotkeys.get(), null);
    globalHotkeys.set({ asked: ["toggleMute", "endStream"], heard: ["toggleMute"] });
    // the same answer again tells no one
    globalHotkeys.set({ asked: ["toggleMute", "endStream"], heard: ["toggleMute"] });
    assert.equal(changes, 1);
    assert.deepEqual(globalHotkeys.get(), { asked: ["toggleMute", "endStream"], heard: ["toggleMute"] });
    globalHotkeys.set({ asked: ["toggleMute", "endStream"], heard: [] });
    assert.equal(changes, 2);
    globalHotkeys.set(null);
    globalHotkeys.set(null);
    assert.equal(changes, 3);
    stop();
    globalHotkeys.set({ asked: ["toggleMute"], heard: ["toggleMute"] });
    assert.equal(changes, 3);
    globalHotkeys.set(null);
  });
});
