import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { SocketManager } from "@refract-chat/sdk";
import { it } from "mocha";
import type { Socket } from "socket.io-client";
import { waitForAnyEvent, waitForEvent, waitForEventWithPredicate, waitForMultipleEvents } from "../socket-helpers";

it("the application socket falls back to polling when WebSockets are refused", async () => {
  const http = createServer();
  const server = new Server(http, { path: "/api/socket.io", transports: ["polling"] });
  const manager = new SocketManager();
  server.on("connection", (socket) => {
    assert.equal(socket.conn.transport.name, "polling");
    socket.on("echo", (value, acknowledge) => acknowledge(value));
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const connected = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("polling fallback did not connect")), 3_000);
      manager.on("connect", resolve);
    });
    const address = http.address();
    assert.ok(address && typeof address !== "string");
    manager.ensureConnected(`http://127.0.0.1:${address.port}`, "test-session");
    await connected;
    assert.equal(await manager.emitWithAck("echo", "voice-presence", 1_000), "voice-presence");
  } finally {
    clearTimeout(timer);
    manager.disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("socket waiters preserve other subscribers and concurrent waits for the same event", async () => {
  const events = new EventEmitter();
  const socket = events as unknown as Socket;
  const observed: number[] = [];
  events.on("message", (value) => observed.push(value));
  const first = waitForEventWithPredicate(socket, "message", (value) => value === 1);
  const second = waitForEventWithPredicate(socket, "message", (value) => value === 2);
  const both = waitForMultipleEvents(socket, "message", 2);
  const either = waitForAnyEvent(socket, ["message", "error", "message"]);
  events.emit("message", 1);
  events.emit("message", 2);
  assert.deepEqual(await Promise.all([first, second, both, either]), [1, 2, [1, 2], { event: "message", data: 1 }]);
  assert.deepEqual(observed, [1, 2]);
  assert.equal(events.listenerCount("message"), 1);
  assert.equal(events.listenerCount("error"), 0);
});

it("a timed-out socket waiter removes only its own listener", async () => {
  const events = new EventEmitter();
  const socket = events as unknown as Socket;
  let observed = 0;
  events.on("message", () => observed++);
  await assert.rejects(waitForEvent(socket, "message", 1), /timeout waiting for event/);
  const next = waitForEvent(socket, "message");
  events.emit("message", "delivered");
  assert.equal(await next, "delivered");
  assert.equal(observed, 1);
  assert.equal(events.listenerCount("message"), 1);
});
