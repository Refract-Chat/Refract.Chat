import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CallBarAnchorStore,
  clampFloatingWidth,
  clampFloatingOffset,
  DOCK_GAP,
  dockAnchor,
  dockedPlayerBox,
  dockedPlayerRect,
  isNearDock,
  WatchedStreamStore,
} from "../../src/lib/floatingPlayer.ts";
import { CallDropStore, type CallDrag } from "../../src/lib/callDrop.ts";
import {
  MAX_POP_OUTS,
  POP_OUT_TITLE_BAR,
  popOutFeatures,
  popOutKey,
  PopOutStore,
  type PopOutEnvironment,
  type PopOutTarget,
} from "../../src/lib/popOut.ts";
import { DEFAULT_CALL_BOX, fitCallBox, isNearCallBoxSlot, parseCallBoxPlacement } from "../../src/lib/callBox.ts";

describe("modern stream docking", () => {
  const bar = { left: 16, top: 630, width: 352, height: 54 };
  it("starts immediately above the persistent bar and fits a smaller viewport", () => {
    assert.deepEqual(dockedPlayerBox(bar, { width: 1000, height: 700 }), { left: 16, bottom: 78, width: 352 });
    const tiny = dockedPlayerBox({ ...bar, top: 150 }, { width: 320, height: 240 });
    assert.ok(tiny.left >= 16);
    assert.ok(tiny.left + tiny.width <= 304);
    assert.ok(240 - tiny.bottom - (tiny.width * 9) / 16 >= 16);
  });
  it("only snaps when both the bottom edge and horizontal position approach the bar", () => {
    assert.equal(isNearDock({ left: 30, top: 400, width: 352, height: 198 }, bar), true);
    assert.equal(isNearDock({ left: 600, top: 400, width: 352, height: 198 }, bar), false);
    assert.equal(isNearDock({ left: 30, top: 100, width: 352, height: 198 }, bar), false);
  });
  it("shares both edges with compact desktop, tablet and full-width mobile call bars", () => {
    for (const [viewportWidth, left, width] of [
      [1440, 12, 232],
      [600, 12, 166],
      [390, 10, 370],
    ]) {
      const anchor = { left, width, top: 720, height: 80 };
      const dock = dockedPlayerBox(anchor, { width: viewportWidth, height: 900 });
      assert.equal(dock.left, left);
      assert.equal(dock.width, width);
      assert.equal(dock.left + dock.width, anchor.left + anchor.width);
      assert.equal(900 - dock.bottom, anchor.top - 8);
    }
  });
  it("clamps offscreen, oversized and invalid anchors without producing offscreen rectangles", () => {
    const cases = [
      { anchor: { ...bar, left: -50, top: 40 }, viewport: { width: 640, height: 480 } },
      { anchor: { ...bar, left: 620, top: 460, width: 500 }, viewport: { width: 640, height: 480 } },
      { anchor: { ...bar, left: 12, top: 5, width: 232 }, viewport: { width: 640, height: 480 } },
      { anchor: { ...bar, left: NaN, top: Infinity, width: NaN }, viewport: { width: 640, height: 480 } },
      { anchor: { ...bar, left: 12, top: 700, width: 232 }, viewport: { width: 20, height: 10 } },
    ];
    for (const { anchor, viewport } of cases) {
      const dock = dockedPlayerBox(anchor, viewport);
      assert.ok(Object.values(dock).every(Number.isFinite));
      assert.ok(dock.width > 0);
      assert.ok(dock.left >= 0 && dock.left + dock.width <= viewport.width);
      assert.ok(dock.bottom >= 0);
      assert.ok(viewport.height - dock.bottom - (dock.width * 9) / 16 >= 0);
    }
  });
  it("keeps free-floating minimum size and margins independent from narrow docks", () => {
    const viewport = { width: 1440, height: 900 };
    const dock = dockedPlayerBox({ ...bar, left: 12, width: 166 }, viewport);
    assert.equal(dock.width, 166);
    const floatingWidth = clampFloatingWidth(dock.width, viewport);
    assert.equal(floatingWidth, 240);
    assert.deepEqual(
      clampFloatingOffset(
        { right: 0, bottom: 0 },
        { width: floatingWidth, height: (floatingWidth * 9) / 16 },
        viewport,
      ),
      { right: 16, bottom: 16 },
    );
  });
  it("limits resizing to the viewport including short windows", () => {
    assert.equal(clampFloatingWidth(900, { width: 1000, height: 700 }), 720);
    assert.equal(clampFloatingWidth(100, { width: 1000, height: 700 }), 240);
    assert.equal(clampFloatingWidth(NaN, { width: 1000, height: 700 }), 352);
    assert.ok((clampFloatingWidth(720, { width: 1000, height: 200 }) * 9) / 16 <= 168);
    assert.equal(clampFloatingWidth(352, { width: 220, height: 700 }), 188);
  });
  it("drops docking hover when the call bar removes its anchor", () => {
    const store = new CallBarAnchorStore();
    let changes = 0;
    store.subscribe(() => changes++);
    store.setRect(bar);
    store.setHover(true);
    store.setRect({ ...bar });
    assert.equal(changes, 2);
    store.setRect(null);
    assert.deepEqual(store.get(), { rect: null, hover: false });
  });
  it("ties an explicit PiP request to the exact publication and call", () => {
    const store = new WatchedStreamStore();
    let changes = 0;
    store.subscribe(() => changes++);
    store.set({ identity: "person", channelId: 1, trackSid: "share-a" });
    store.set({ identity: "person", channelId: 1, trackSid: "share-a" });
    assert.equal(changes, 1);
    store.set({ identity: "person", channelId: 1, trackSid: "share-b" });
    store.set(null);
    assert.equal(changes, 3);
  });
});

describe("stacking docked windows", () => {
  const bar = { left: 16, top: 630, width: 352, height: 54 };
  const viewport = { width: 1000, height: 700 };
  it("docks the activity on a docked stream, or on the bar when none is, and nowhere without a bar", () => {
    const stream = dockedPlayerRect(bar, viewport);
    assert.equal(dockAnchor(stream, bar), stream);
    assert.equal(dockAnchor(null, bar), bar);
    // a stream left docked by a bar that has gone is no anchor of its own
    assert.equal(dockAnchor(stream, null), null);
  });
  it("puts a window docked on the stream directly above it, both as wide as the bar", () => {
    const stream = dockedPlayerRect(bar, viewport);
    assert.deepEqual(stream, { left: 16, top: 630 - DOCK_GAP - 198, width: 352, height: 198 });
    const above = dockedPlayerBox(stream, viewport);
    assert.equal(above.left, bar.left);
    assert.equal(above.width, bar.width);
    assert.equal(viewport.height - above.bottom, stream.top - DOCK_GAP);
  });
});

describe("dropping a call's window on a conversation", () => {
  const box = (left: number, top: number, width = 100, height = 100) => ({
    getBoundingClientRect: () => ({ left, top, width, height }),
  });
  const drag: CallDrag = { channelId: 11, content: { kind: "screen", identity: "alice" }, label: "Alice's stream" };
  it("follows the target under the pointer while a window is held", () => {
    const store = new CallDropStore();
    const left = { channelId: 30, serverId: null, element: box(0, 0) };
    const right = { channelId: 31, serverId: 1, element: box(200, 0) };
    store.register(left);
    store.register(right);
    let changes = 0;
    store.subscribe(() => changes++);
    store.move(drag, 50, 50);
    assert.deepEqual(store.get(), { drag, over: left });
    store.move(drag, 60, 60);
    assert.equal(changes, 1);
    store.move(drag, 250, 50);
    assert.equal(store.get().over, right);
    store.move(drag, 150, 50);
    assert.deepEqual(store.get(), { drag, over: null });
  });
  it("hands a drop over a target to the shell, and anything else back to the window", () => {
    const store = new CallDropStore();
    const zone = { channelId: 30, serverId: null, element: box(0, 0) };
    store.register(zone);
    const dropped: unknown[] = [];
    store.setHandler((on, carried) => {
      dropped.push([on.channelId, carried.channelId]);
      return true;
    });
    store.move(drag, 150, 150);
    assert.equal(store.drop(150, 150), false);
    store.move(drag, 50, 50);
    assert.equal(store.drop(50, 50), true);
    assert.deepEqual(dropped, [[30, 11]]);
    assert.deepEqual(store.get(), { drag: null, over: null });
    // nothing held, nothing dropped
    assert.equal(store.drop(50, 50), false);
  });
  it("leaves the window where it was let go when the shell declines or has gone", () => {
    const store = new CallDropStore();
    store.register({ channelId: 30, serverId: null, element: box(0, 0) });
    const remove = store.setHandler(() => false);
    store.move(drag, 50, 50);
    assert.equal(store.drop(50, 50), false);
    remove();
    store.move(drag, 50, 50);
    assert.equal(store.drop(50, 50), false);
  });
  it("prefers the target drawn last, and forgets one that goes while under the pointer", () => {
    const store = new CallDropStore();
    const below = { channelId: 30, serverId: null, element: box(0, 0) };
    const above = { channelId: 31, serverId: null, element: box(0, 0) };
    store.register(below);
    const removeAbove = store.register(above);
    store.move(drag, 50, 50);
    assert.equal(store.get().over, above);
    removeAbove();
    assert.equal(store.get().over, null);
    store.move(drag, 50, 50);
    assert.equal(store.get().over, below);
    store.cancel();
    assert.deepEqual(store.get(), { drag: null, over: null });
  });
});

describe("call panel placement", () => {
  it("reads back a saved placement, and anything unreadable as docked", () => {
    const floating = { docked: false, position: { left: 300, top: 120 }, locked: true };
    assert.deepEqual(parseCallBoxPlacement(JSON.stringify(floating)), floating);
    // a size kept from when the panel had one is dropped
    assert.deepEqual(parseCallBoxPlacement(JSON.stringify({ ...floating, size: "compact" })), floating);
    for (const stored of [null, "", "not json", "[]", "7", JSON.stringify({ size: "huge", docked: "yes" })]) {
      assert.deepEqual(parseCallBoxPlacement(stored), DEFAULT_CALL_BOX, String(stored));
    }
    // floating with nowhere to be is docked
    assert.equal(parseCallBoxPlacement(JSON.stringify({ docked: false, position: { left: "a" } })).docked, true);
  });

  it("keeps a floating panel inside the window, a margin from its edges", () => {
    const panel = { width: 232, height: 150 };
    const window = { width: 1280, height: 720 };
    assert.deepEqual(fitCallBox({ left: 400, top: 300 }, panel, window), { left: 400, top: 300 });
    assert.deepEqual(fitCallBox({ left: -50, top: -50 }, panel, window), { left: 8, top: 8 });
    assert.deepEqual(fitCallBox({ left: 5000, top: 5000 }, panel, window), { left: 1040, top: 562 });
    // a window smaller than the panel pins it to the top left margin
    assert.deepEqual(fitCallBox({ left: 100, top: 100 }, panel, { width: 200, height: 100 }), { left: 8, top: 8 });
  });

  it("docks when dropped with its left and bottom edges near the slot's", () => {
    const slot = { left: 12, top: 560, width: 232, height: 68 };
    assert.equal(isNearCallBoxSlot({ left: 30, top: 540, width: 232, height: 68 }, slot), true);
    assert.equal(isNearCallBoxSlot({ left: 120, top: 560, width: 232, height: 68 }, slot), false);
    assert.equal(isNearCallBoxSlot({ left: 12, top: 400, width: 232, height: 68 }, slot), false);
    // a taller panel lines up by its bottom edge, as it docks
    assert.equal(isNearCallBoxSlot({ left: 12, top: 470, width: 232, height: 160 }, slot), true);
  });
});

describe("pop-out windows", () => {
  const screen = (trackSid: string): PopOutTarget => ({ kind: "screen", channelId: 7, identity: "alice", trackSid });
  const size = { title: "Alice's stream", width: 480, height: 270 };

  class FakeWindow {
    closed = false;
    focused = 0;
    closeListener: (() => void) | null = null;
    focus() {
      this.focused += 1;
    }
    close() {
      this.closed = true;
    }
    /** the person closing it with the title bar's button */
    closeByHand() {
      this.closed = true;
      this.closeListener?.();
    }
  }

  function environment(overrides: Partial<PopOutEnvironment> = {}) {
    const opened: { name: string; features: string; window: FakeWindow }[] = [];
    const allowed: string[] = [];
    const prepared: { title: string; titleBar: boolean }[] = [];
    let stops = 0;
    let names = 0;
    const env: PopOutEnvironment = {
      allow: async (name) => {
        allowed.push(name);
        return true;
      },
      open: (name, features) => {
        const window = new FakeWindow();
        opened.push({ name, features, window });
        return window as unknown as Window;
      },
      drawsTitleBar: () => false,
      prepare: (_child, title, titleBar) => {
        prepared.push({ title, titleBar });
        return {
          root: {} as HTMLElement,
          titleBar: titleBar ? ({ bar: title } as unknown as HTMLElement) : null,
          stop: () => (stops += 1),
        };
      },
      watchClosed: (child, onClosed) => {
        (child as unknown as FakeWindow).closeListener = onClosed;
        return () => ((child as unknown as FakeWindow).closeListener = null);
      },
      screen: () => ({ availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040 }),
      randomName: () => `name${String((names += 1)).padStart(12, "0")}`,
      ...overrides,
    };
    return { env, opened, allowed, prepared, stops: () => stops };
  }

  it("names one window per stream, camera or activity of a call", () => {
    assert.equal(popOutKey(screen("TR_1")), "screen:7:TR_1");
    assert.equal(popOutKey({ kind: "camera", channelId: 7, identity: "alice" }), "camera:7:alice");
    assert.equal(popOutKey({ kind: "activity", channelId: 7, sessionId: "s1" }), "activity:7:s1");
  });

  it("opens in the screen's bottom right corner, each further one a step up and left, never off it", () => {
    const area = { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040 };
    assert.equal(popOutFeatures({ width: 480, height: 270 }, 0, area), "popup,width=480,height=270,left=1416,top=714");
    assert.equal(popOutFeatures({ width: 480, height: 270 }, 1, area), "popup,width=480,height=270,left=1384,top=682");
    // a second screen to the left, and one too small for the size asked
    assert.equal(
      popOutFeatures({ width: 480, height: 270 }, 0, {
        availLeft: -1280,
        availTop: 0,
        availWidth: 1280,
        availHeight: 984,
      }),
      "popup,width=480,height=270,left=-504,top=658",
    );
    assert.equal(
      popOutFeatures({ width: 640, height: 400 }, 3, { availWidth: 400, availHeight: 300 }),
      "popup,width=320,height=240,left=0,top=0",
    );
    // with the title bar drawn inside it, the window is that much taller and ends in the same place
    assert.equal(
      popOutFeatures({ width: 480, height: 270 }, 0, area, POP_OUT_TITLE_BAR),
      "popup,width=480,height=302,left=1416,top=714",
    );
  });

  it("draws its own title bar where the window comes without the system's, and none where it has it", async () => {
    const framed = environment();
    const store = new PopOutStore(framed.env);
    await store.open(screen("TR_1"), size);
    assert.match(framed.opened[0].features, /,height=270,/);
    assert.deepEqual(framed.prepared, [{ title: "Alice's stream", titleBar: false }]);
    assert.equal(store.list()[0].titleBar, null);

    const frameless = environment({ drawsTitleBar: () => true });
    const drawn = new PopOutStore(frameless.env);
    await drawn.open(screen("TR_1"), size);
    assert.match(frameless.opened[0].features, /,height=302,/);
    assert.deepEqual(frameless.prepared, [{ title: "Alice's stream", titleBar: true }]);
    // what its title bar needs: where to draw, what to say, and the name the desktop app knows the window by
    const [entry] = drawn.list();
    assert.ok(entry.titleBar);
    assert.equal(entry.title, "Alice's stream");
    assert.equal(entry.name, frameless.opened[0].name);
  });

  it("asks the desktop app for each window by a fresh name, and brings an open one forward instead", async () => {
    const { env, opened, allowed } = environment();
    const store = new PopOutStore(env);
    const changes: number[] = [];
    store.subscribe(() => changes.push(store.list().length));
    assert.equal(await store.open(screen("TR_1"), size), "opened");
    assert.equal(opened.length, 1);
    assert.equal(opened[0].name, "refract-popout-name000000000001");
    assert.deepEqual(allowed, [opened[0].name]);
    assert.equal(store.find("screen:7:TR_1")?.window, opened[0].window as unknown as Window);
    assert.equal(await store.open(screen("TR_1"), size), "focused");
    assert.equal(opened.length, 1);
    assert.equal(opened[0].window.focused, 1);
    // a second, set apart from the first
    assert.equal(await store.open(screen("TR_2"), size), "opened");
    assert.notEqual(opened[1].name, opened[0].name);
    assert.notEqual(opened[1].features, opened[0].features);
    assert.deepEqual(changes, [1, 2]);
  });

  it("forgets a window the person closed, and closes one when asked, putting it back in the app", async () => {
    const { env, opened, stops } = environment();
    const store = new PopOutStore(env);
    await store.open(screen("TR_1"), size);
    await store.open(screen("TR_2"), size);
    opened[0].window.closeByHand();
    assert.deepEqual(
      store.list().map((entry) => entry.key),
      ["screen:7:TR_2"],
    );
    assert.equal(stops(), 1);
    store.close("screen:7:TR_2");
    assert.equal(opened[1].window.closed, true);
    assert.equal(store.list().length, 0);
    assert.equal(stops(), 2);
    // and closing what is no longer open changes nothing
    store.close("screen:7:TR_2");
    assert.equal(stops(), 2);
  });

  it("closes the windows of a call that ended, and opens only so many", async () => {
    const { env } = environment();
    const store = new PopOutStore(env);
    for (let index = 0; index < MAX_POP_OUTS; index += 1)
      assert.equal(await store.open(screen(`TR_${index}`), size), "opened");
    assert.equal(await store.open(screen("TR_more"), size), "limit");
    await store.open({ kind: "camera", channelId: 8, identity: "bob" }, size).catch(() => undefined);
    store.closeWhere((target) => target.channelId !== 8);
    assert.equal(store.list().length, 0);
    assert.equal(await store.open({ kind: "camera", channelId: 8, identity: "bob" }, size), "opened");
  });

  it("opens nothing the desktop app refused, or a window that could not be made ready", async () => {
    const refused = environment({ allow: async () => false });
    assert.equal(await new PopOutStore(refused.env).open(screen("TR_1"), size), "failed");
    assert.equal(refused.opened.length, 0);
    const blocked = environment({ open: () => null });
    assert.equal(await new PopOutStore(blocked.env).open(screen("TR_1"), size), "failed");
    const broken = environment({
      prepare: () => {
        throw new Error("no document");
      },
    });
    const store = new PopOutStore(broken.env);
    assert.equal(await store.open(screen("TR_1"), size), "failed");
    assert.equal(broken.opened[0].window.closed, true);
    assert.equal(store.list().length, 0);
  });
});
