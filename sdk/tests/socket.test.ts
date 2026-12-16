import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock } from "node:test";
import { describe, it } from "mocha";
import { io } from "socket.io-client";
import { SocketManager, browserMobilePlatform } from "../src/socket";
import { ACTIVITY_PROTOCOL, canSendActivityMessage, isActivityFrameMessage } from "../src/activity";
import { MAX_ACTIVITY_MESSAGE_BYTES } from "../src/types/activity";

class TestSocket extends EventEmitter {
  connected = false;
  active = true;
  anyHandlers = new Set<(...args: any[]) => void>();

  connects = 0;

  connect() {
    this.connects += 1;
  }

  disconnect() {
    this.connected = false;
    this.active = false;
    this.emit("disconnect");
  }

  onAny(handler: (...args: any[]) => void) {
    this.anyHandlers.add(handler);
  }
  offAny(handler?: (...args: any[]) => void) {
    if (handler) this.anyHandlers.delete(handler);
    else this.anyHandlers.clear();
  }
}

function setup() {
  const sockets: TestSocket[] = [];
  const manager = new SocketManager((() => {
    const socket = new TestSocket();
    sockets.push(socket);
    return socket;
  }) as unknown as typeof io);
  return { manager, sockets };
}

describe("SocketManager lifecycle", () => {
  it("detaches old session events and retry callbacks when replacing a socket", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { manager, sockets } = setup();
      const received: string[] = [];
      manager.on("message", (value) => received.push(value));
      manager.onAny(() => {});
      manager.ensureConnected("http://first", "first");
      manager.ensureConnected("http://second", "second");
      sockets[0].emit("message", "stale");
      sockets[0].emit("disconnect", "io server disconnect");
      sockets[1].emit("message", "current");
      mock.timers.tick(60_000);
      assert.deepEqual(received, ["current"]);
      assert.equal(sockets[0].anyHandlers.size, 0);
      assert.equal(sockets[1].connects, 0);
      manager.disconnect();
      sockets[1].emit("message", "signed out");
      assert.deepEqual(received, ["current"]);
    } finally {
      mock.timers.reset();
    }
  });
  it("reconnects after the server drops or briefly refuses it, but not when it refuses the token", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { manager, sockets } = setup();
      manager.ensureConnected("http://localhost", "token");
      const socket = sockets[0];
      socket.active = false;

      socket.emit("disconnect", "io server disconnect");
      mock.timers.tick(1_000);
      assert.equal(socket.connects, 1);

      socket.emit("connect_error", new Error("service_unavailable"));
      mock.timers.tick(1_999);
      assert.equal(socket.connects, 1, "backs off between attempts");
      mock.timers.tick(1);
      assert.equal(socket.connects, 2);

      socket.emit("connect_error", new Error("unauthorized"));
      mock.timers.tick(60_000);
      assert.equal(socket.connects, 2);

      socket.emit("disconnect", "io server disconnect");
      manager.disconnect();
      mock.timers.tick(60_000);
      assert.equal(socket.connects, 2, "signing out cancels a pending attempt");
    } finally {
      mock.timers.reset();
    }
  });

  it("advertises native mobile platforms on the initial connection and reconnects", () => {
    const metadata: any[] = [];
    const manager = new SocketManager(((_url, options) => {
      metadata.push(options.auth);
      return new TestSocket();
    }) as unknown as typeof io);
    manager.setMobilePlatform("ios");
    manager.ensureConnected("http://localhost", "session-token");
    manager.disconnect();
    manager.ensureConnected("http://localhost", "session-token");
    manager.setMobilePlatform("android");
    manager.ensureConnected("http://localhost", "new-token");
    assert.deepEqual(
      metadata.map((auth) => auth.mobilePlatform),
      ["ios", "ios", "android"],
    );
  });

  it("detects mobile browsers, including iPads using a desktop user agent", () => {
    assert.equal(browserMobilePlatform({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }), "ios");
    assert.equal(browserMobilePlatform({ userAgent: "Mozilla/5.0 (Linux; Android 15)" }), "android");
    assert.equal(browserMobilePlatform({ platform: "MacIntel", maxTouchPoints: 5 }), "ios");
    assert.equal(browserMobilePlatform({ platform: "MacIntel", maxTouchPoints: 0 }), null);
    assert.equal(browserMobilePlatform({ platform: "Win32", maxTouchPoints: 10 }), null);
    assert.equal(browserMobilePlatform({}), null);
  });

  it("sends the local timezone as optional connection metadata", () => {
    let auth: unknown;
    const manager = new SocketManager(((_url, options) => {
      auth = options.auth;
      return new TestSocket();
    }) as unknown as typeof io);
    manager.ensureConnected("http://localhost", "session-token");
    assert.deepEqual(auth, {
      token: "session-token",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it("can still connect when the runtime has no timezone support", () => {
    const original = Intl.DateTimeFormat;
    try {
      Intl.DateTimeFormat = (() => {
        throw new Error("Unavailable");
      }) as unknown as typeof original;
      let auth: unknown;
      const manager = new SocketManager(((_url, options) => {
        auth = options.auth;
        return new TestSocket();
      }) as unknown as typeof io);
      manager.ensureConnected("http://localhost", "session-token");
      assert.deepEqual(auth, { token: "session-token" });
    } finally {
      Intl.DateTimeFormat = original;
    }
  });

  it("preserves an in-flight connection and reconnects when credentials change", () => {
    const { manager, sockets } = setup();
    manager.ensureConnected("http://localhost", "first");
    manager.ensureConnected("http://localhost", "first");
    assert.equal(sockets.length, 1);
    sockets[0].connected = true;
    assert.equal(manager.isConnected, true);
    manager.ensureConnected("http://localhost", "second");
    assert.equal(sockets.length, 2);
    assert.equal(sockets[0].active, false);
    assert.equal(manager.isConnected, false);
    manager.ensureConnected("http://another-host", "second");
    assert.equal(sockets.length, 3);
  });

  it("restarts a connection that is no longer reconnecting automatically", () => {
    const { manager, sockets } = setup();
    manager.ensureConnected("http://localhost", "token");
    sockets[0].active = false;
    manager.ensureConnected("http://localhost", "token");
    assert.equal(sockets.length, 2);
  });

  it("deduplicates handlers and preserves subscriptions across socket replacement", () => {
    const { manager, sockets } = setup();
    let calls = 0;
    const handler = () => {
      calls++;
    };
    const off = manager.on("message", handler);
    manager.ensureConnected("http://localhost", "first");
    manager.on("message", handler);
    sockets[0].emit("message");
    assert.equal(calls, 1);
    manager.disconnect();
    manager.ensureConnected("http://localhost", "second");
    sockets[1].emit("message");
    assert.equal(calls, 2);
    off();
    sockets[1].emit("message");
    manager.disconnect();
    manager.ensureConnected("http://localhost", "third");
    sockets[2].emit("message");
    assert.equal(calls, 2);
  });

  it("registers catch-all listeners before connection and supports cleanup", () => {
    const { manager, sockets } = setup();
    const handler = () => {};
    const off = manager.onAny(handler);
    manager.ensureConnected("http://localhost", "first");
    manager.onAny(handler);
    assert.equal(sockets[0].anyHandlers.size, 1);
    manager.ensureConnected("http://localhost", "second");
    assert.ok(sockets[1].anyHandlers.has(handler));
    off();
    assert.equal(sockets[1].anyHandlers.size, 0);
    manager.ensureConnected("http://localhost", "third");
    assert.equal(sockets[2].anyHandlers.size, 0);
  });
});

describe("activity protocol", () => {
  it("tells a page's messages from anything else, and what can be relayed", () => {
    const message = (fields: Record<string, unknown>) => ({ protocol: ACTIVITY_PROTOCOL, ...fields });
    assert.equal(isActivityFrameMessage(message({ type: "ready" })), true);
    assert.equal(isActivityFrameMessage(message({ type: "broadcast", data: 1, to: [2], id: 3 })), true);
    assert.equal(isActivityFrameMessage(message({ type: "broadcast", data: 1, to: [0] })), false);
    assert.equal(isActivityFrameMessage(message({ type: "broadcast", data: 1, id: "3" })), false);
    assert.equal(isActivityFrameMessage(message({ type: "broadcast" })), false);
    assert.equal(isActivityFrameMessage(message({ type: "init" })), false);
    assert.equal(isActivityFrameMessage({ type: "ready" }), false);
    assert.equal(isActivityFrameMessage("ready"), false);

    const loop: Record<string, unknown> = {};
    loop.self = loop;
    assert.equal(canSendActivityMessage(loop), false);
    assert.equal(
      canSendActivityMessage(() => undefined),
      false,
    );
    assert.equal(canSendActivityMessage("x".repeat(MAX_ACTIVITY_MESSAGE_BYTES)), false);
    assert.equal(canSendActivityMessage({ ok: true }), true);
  });
});
