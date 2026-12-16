import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";

const source = new URL("../src/lib/currentLocation.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports, setTimeout, clearTimeout) { ${outputText}\n})`, {
  filename: source.pathname,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
const coords = { latitude: -31.9523, longitude: 115.8613 };

function app({
  native = true,
  enabled = true,
  permission = { granted: true, canAskAgain: true },
  fix = async () => ({ coords }),
} = {}) {
  const calls = [];
  const timers = new Map();
  let timerId = 0;
  const location = {
    Accuracy: { Balanced: 3 },
    hasServicesEnabledAsync: async () => {
      calls.push("services");
      return enabled;
    },
    requestForegroundPermissionsAsync: async () => {
      calls.push("foreground");
      return permission;
    },
    getCurrentPositionAsync: async (options) => {
      calls.push(["position", options]);
      return fix();
    },
  };
  const modules = {
    expo: {
      requireOptionalNativeModule: (name) => {
        calls.push(["native", name]);
        return native ? {} : null;
      },
    },
    "expo-location": location,
    "@refract-chat/sdk": sdk,
  };
  const exports = {};
  evaluate(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    (callback, delay) => {
      timers.set(++timerId, { callback, delay });
      return timerId;
    },
    (id) => timers.delete(id),
  );
  return { ...exports, calls, timers };
}

test("current location does nothing until called, then asks only for foreground access and obtains one balanced fix", async () => {
  const client = app();
  assert.deepEqual(client.calls, []);
  assert.deepEqual(await client.currentLocation(() => true), coords);
  assert.deepEqual(client.calls, [["native", "ExpoLocation"], "services", "foreground", ["position", { accuracy: 3 }]]);
  assert.equal(client.timers.size, 0);
});

test("missing native support preserves the manual picker with an actionable error", async () => {
  const client = app({ native: false });
  await assert.rejects(
    client.currentLocation(() => true),
    /latest app version.*manually/,
  );
  assert.deepEqual(client.calls, [["native", "ExpoLocation"]]);
});

test("disabled services and denied permission do not request a position", async () => {
  const disabled = app({ enabled: false });
  await assert.rejects(
    disabled.currentLocation(() => true),
    /Location Services.*manually/,
  );
  assert.deepEqual(disabled.calls, [["native", "ExpoLocation"], "services"]);
  const denied = app({ permission: { granted: false, canAskAgain: false } });
  await assert.rejects(
    denied.currentLocation(() => true),
    (error) => {
      assert.equal(error.canOpenSettings, true);
      assert.match(error.message, /wasn't allowed.*coordinates/);
      return true;
    },
  );
  assert.equal(
    denied.calls.some((call) => Array.isArray(call) && call[0] === "position"),
    false,
  );
});

test("a location request times out and clears its timer without accepting a late fix", async () => {
  let resolve;
  const client = app({
    fix: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const request = client.currentLocation(() => true);
  const rejected = assert.rejects(request, /taking too long.*manually/);
  await tick();
  const [timer] = client.timers.values();
  assert.equal(timer.delay, client.CURRENT_LOCATION_TIMEOUT_MS);
  assert.equal(timer.delay, 20_000);
  timer.callback();
  await rejected;
  assert.equal(client.timers.size, 0);
  resolve({ coords });
  await tick();
});

test("closing during permission or position awaits discards the request", async () => {
  let current = true;
  let resolvePermission;
  const permission = new Promise((resolve) => {
    resolvePermission = resolve;
  });
  const permissionClient = app({ permission });
  const first = permissionClient.currentLocation(() => current);
  await tick();
  current = false;
  resolvePermission({ granted: true, canAskAgain: true });
  assert.equal(await first, null);
  assert.equal(
    permissionClient.calls.some((call) => Array.isArray(call) && call[0] === "position"),
    false,
  );

  current = true;
  let resolveFix;
  const fixClient = app({
    fix: () =>
      new Promise((resolve) => {
        resolveFix = resolve;
      }),
  });
  const second = fixClient.currentLocation(() => current);
  await tick();
  current = false;
  resolveFix({ coords });
  assert.equal(await second, null);
  assert.equal(fixClient.timers.size, 0);
});

test("native errors and unsupported coordinates remain recoverable manual-selection errors", async () => {
  const failure = app({
    fix: async () => {
      throw new Error("native location internals");
    },
  });
  await assert.rejects(
    failure.currentLocation(() => true),
    /Couldn't find your location.*manually/,
  );
  const invalid = app({ fix: async () => ({ coords: { latitude: NaN, longitude: 200 } }) });
  await assert.rejects(
    invalid.currentLocation(() => true),
    /couldn't be shown.*manually/,
  );
});
