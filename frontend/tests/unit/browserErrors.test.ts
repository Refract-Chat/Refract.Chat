import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { watchBrowserErrors } from "../regression/browser-errors.ts";

function fixture() {
  const page = Object.assign(new EventEmitter(), { url: () => "http://localhost:3107/fixture" });
  const context = Object.assign(new EventEmitter(), { pages: () => [page] });
  const guard = watchBrowserErrors(context as any, "http://localhost:3107");
  return { page, context, guard };
}

test("guard records only Vite reload frames and removes all event subscriptions on disposal", () => {
  const { page, context, guard } = fixture();
  const socket = Object.assign(new EventEmitter(), { url: () => "ws://localhost:3107/?token=test" });
  page.emit("websocket", socket);
  const frame = (payload: unknown) => socket.emit("framereceived", { payload: JSON.stringify(payload) });
  frame({ type: "full-reload" }); // A socket must identify itself as Vite first.
  frame({ type: "connected" });
  frame({ type: "update" });
  socket.emit("framereceived", { payload: "invalid JSON" });
  assert.doesNotThrow(() => guard.assertClean());
  frame({ type: "full-reload", path: "*", triggeredBy: "/fixture.ts" });
  assert.deepEqual(guard.errors[0].reload, { path: "*", triggeredBy: "/fixture.ts" });
  assert.throws(() => guard.assertClean(), /Vite requested a full page reload/);
  guard.dispose();
  assert.deepEqual([context.eventNames(), page.eventNames(), socket.eventNames()], [[], [], []]);
});

test("guard distinguishes broken local bootstrap assets from handled network failures", () => {
  const { context, guard } = fixture();
  const fail = (url: string, resourceType: string, errorText = "net::ERR_CONNECTION_RESET", destination = "") =>
    context.emit("requestfailed", {
      url: () => url,
      resourceType: () => resourceType,
      failure: () => ({ errorText }),
      headers: () => ({ "sec-fetch-dest": destination }),
    });
  fail("http://localhost:3107/avatar.png", "image");
  fail("http://remote.test/optional.js", "script");
  fail("http://localhost:3107/cancelled.js", "script", "net::ERR_ABORTED");
  fail("http://localhost:3107/handled.js", "script", "net::ERR_FAILED", "audioworklet");
  assert.doesNotThrow(() => guard.assertClean());
  for (const type of ["script", "stylesheet"]) fail(`http://localhost:3107/${type}`, type);
  assert.deepEqual(
    guard.errors.map((error) => error.request),
    ["script", "stylesheet"].map((resourceType) => ({ resourceType, errorText: "net::ERR_CONNECTION_RESET" })),
  );
  assert.throws(() => guard.assertClean(), /ERR_CONNECTION_RESET/);
  guard.dispose();
});

test("guard watches existing and new pages and fails on exceptions and crashes", () => {
  const { page, context, guard } = fixture();
  context.emit("weberror", { error: () => new Error("broken application"), page: () => page });
  const other = Object.assign(new EventEmitter(), { url: () => "http://localhost:3107/other" });
  context.emit("page", other);
  other.emit("crash");
  assert.deepEqual(
    guard.errors.map(({ message }) => message),
    ["broken application", "Browser page crashed"],
  );
  assert.throws(() => guard.assertClean(), /broken application/);
  guard.dispose();
  assert.deepEqual(other.eventNames(), []);
});
