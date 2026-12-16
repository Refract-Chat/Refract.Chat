import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { SocketEventType } from "@refract-chat/sdk";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/contexts/SocketContext.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });

for (const platform of ["ios", "android"]) {
  test(`${platform} identifies itself before connecting and stops mobile activity in the background`, (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const reports = [];
    const calls = [];
    const listeners = new Map();
    let settingsRefreshes = 0;
    const refreshInstance = async () => {
      settingsRefreshes++;
    };
    let userRefreshes = 0;
    const refreshUser = async () => {
      userRefreshes++;
    };
    let changeState;
    const appState = {
      currentState: "active",
      addEventListener(_event, callback) {
        changeState = callback;
        return { remove() {} };
      },
    };
    const socketManager = {
      isConnected: false,
      setMobilePlatform(value) {
        calls.push(["platform", value]);
      },
      ensureConnected() {
        if (this.isConnected) return;
        calls.push(["connect"]);
        this.isConnected = true;
        for (const listener of listeners.get("connect") ?? []) listener();
      },
      disconnect() {
        this.isConnected = false;
      },
      emit(event, data) {
        assert.equal(event, SocketEventType.CLIENT_ACTIVE);
        reports.push(data);
      },
      on(event, callback) {
        const handlers = listeners.get(event) ?? new Set();
        handlers.add(callback);
        listeners.set(event, handlers);
        return () => handlers.delete(callback);
      },
    };
    let SocketProvider;
    const renderer = createHookRenderer(() => SocketProvider({ children: null }));
    const modules = {
      react: {
        ...renderer.react,
        createContext: () => ({ Provider: "Provider" }),
        useMemo: (factory, deps) => renderer.react.useCallback(factory, deps)(),
      },
      "react-native": { AppState: appState, Platform: { OS: platform } },
      "@refract-chat/sdk": { socketManager, SocketEventType },
      "./SessionContext": {
        useSession: () => ({
          token: "test-token",
          instanceUrl: "https://example.test",
          logout() {},
          refreshInstance,
          refreshUser,
        }),
      },
    };
    const exports = {};
    evaluate((name) => {
      assert.ok(name in modules, `Unexpected socket dependency: ${name}`);
      return modules[name];
    }, exports);
    SocketProvider = exports.SocketProvider;
    renderer.flush();
    t.after(() => {
      renderer.unmount();
      assert.equal(listeners.get(SocketEventType.INSTANCE_SETTINGS_CHANGED).size, 0);
    });

    assert.deepEqual(calls, [["platform", platform], ["connect"]]);
    assert.equal(settingsRefreshes, 1);
    assert.equal(userRefreshes, 1, "connecting catches up on the account, as after an offline start");
    for (const listener of listeners.get(SocketEventType.INSTANCE_SETTINGS_CHANGED) ?? []) listener();
    assert.equal(settingsRefreshes, 2);
    assert.deepEqual(reports, [{ idleMs: 0, foreground: true }]);
    appState.currentState = "background";
    changeState("background");
    assert.deepEqual(reports.at(-1), { idleMs: 0, foreground: false });
    const count = reports.length;
    t.mock.timers.tick(60_000);
    assert.equal(reports.length, count);
    appState.currentState = "active";
    changeState("active");
    assert.deepEqual(reports.at(-1), { idleMs: 0, foreground: true });
    t.mock.timers.tick(30_000);
    assert.equal(reports.length, count + 2);
  });
}

test("a session that ran out is renewed from the sign-in, and only an ended sign-in signs out", (t) => {
  const listeners = new Map();
  const calls = [];
  const socketManager = {
    isConnected: false,
    setMobilePlatform() {},
    ensureConnected() {},
    disconnect() {},
    emit() {},
    on(event, callback) {
      const handlers = listeners.get(event) ?? new Set();
      handlers.add(callback);
      listeners.set(event, handlers);
      return () => handlers.delete(callback);
    },
  };
  const session = {
    token: "ran-out",
    instanceUrl: "https://example.test",
    logout: async () => calls.push(["logout"]),
    renewSession: async (refused) => calls.push(["renew", refused]),
    refreshInstance: async () => {},
    refreshUser: async () => calls.push(["refreshUser"]),
  };
  let SocketProvider;
  const renderer = createHookRenderer(() => SocketProvider({ children: null }));
  const modules = {
    react: {
      ...renderer.react,
      createContext: () => ({ Provider: "Provider" }),
      useMemo: (factory, deps) => renderer.react.useCallback(factory, deps)(),
    },
    "react-native": {
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
      Platform: { OS: "android" },
    },
    "@refract-chat/sdk": { socketManager, SocketEventType },
    "./SessionContext": { useSession: () => session },
  };
  const exports = {};
  evaluate((name) => modules[name], exports);
  SocketProvider = exports.SocketProvider;
  renderer.flush();
  // the provider's activity timer would keep a failed run alive
  t.after(() => renderer.unmount());
  const fire = (event, ...args) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };

  // the handshake, or a socket already up, turning down a token that only ran out
  fire("connect_error", new Error("unauthorized"));
  fire(SocketEventType.SESSION_REVOKED, { reason: "session_expired_or_revoked" });
  assert.deepEqual(calls, [
    ["renew", "ran-out"],
    ["renew", "ran-out"],
  ]);
  // an instance that is only struggling says nothing about the session
  fire("connect_error", new Error("service_unavailable"));
  fire("connect_error", new Error("xhr poll error"));
  assert.equal(calls.length, 2);
  // signed out from another device, or the password changed: the sign-in itself is over
  fire(SocketEventType.SESSION_REVOKED, { reason: "session_revoked" });
  fire(SocketEventType.SESSION_REVOKED, { reason: "credentials_changed" });
  fire(SocketEventType.SESSION_REVOKED);
  assert.deepEqual(calls.slice(2), [["logout"], ["logout"], ["logout"]]);
});
