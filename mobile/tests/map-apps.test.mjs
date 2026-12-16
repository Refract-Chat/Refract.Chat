import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const source = new URL("../src/lib/mapApps.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });
const location = {
  marker: { latitude: -31.9523, longitude: 115.8613 },
  center: { latitude: -30, longitude: 116 },
  url: "https://www.openstreetmap.org/?mlat=-31.9523&mlon=115.8613#map=14/-30/116",
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

function app({ platform = "ios", native = null, installed = [], failOpen = false, failQuery = false } = {}) {
  const opened = [];
  const web = [];
  const queried = [];
  let sheet;
  const modules = {
    expo: { requireOptionalNativeModule: () => native },
    "react-native": {
      Platform: { OS: platform },
      Linking: {
        canOpenURL: async (url) => {
          queried.push(url);
          if (failQuery) throw new Error("Scheme not declared");
          return installed.includes(url.split(":")[0]);
        },
        openURL: async (url) => {
          if (failOpen) throw new Error("No handler");
          opened.push(url);
        },
      },
      ActionSheetIOS: {
        showActionSheetWithOptions: (options, select) => {
          sheet = { ...options, select };
        },
      },
    },
    "./links": {
      openExternalUrl: async (url) => {
        web.push(url);
      },
    },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return {
    ...exports,
    opened,
    web,
    queried,
    get sheet() {
      return sheet;
    },
  };
}

test("iOS lists installed supported map apps and opens the marker rather than the viewport center", async () => {
  for (const [name, scheme, expected] of [
    ["Apple Maps", "maps", "maps://?ll=-31.9523,115.8613&q=Shared%20location"],
    ["Google Maps", "comgooglemaps", "comgooglemaps://?q=-31.9523,115.8613"],
    ["Waze", "waze", "waze://?ll=-31.9523,115.8613&z=16"],
  ]) {
    const client = app({ installed: [scheme] });
    assert.equal(client.queried.length, 0, "apps are queried only on tap");
    const opening = client.openLocationInMaps(location);
    await tick();
    assert.deepEqual(client.sheet.options, [name, "OpenStreetMap (web)", "Cancel"]);
    assert.equal(client.sheet.cancelButtonIndex, 2);
    assert.deepEqual(client.opened, []);
    client.sheet.select(0);
    await opening;
    assert.deepEqual(client.opened, [expected]);
    assert.deepEqual(client.web, []);
  }
});

test("cancelling iOS selection opens nothing", async () => {
  const client = app({ installed: ["maps", "comgooglemaps", "waze"] });
  const opening = client.openLocationInMaps(location);
  await tick();
  client.sheet.select(client.sheet.cancelButtonIndex);
  await opening;
  assert.deepEqual(client.opened, []);
  assert.deepEqual(client.web, []);
});

test("missing iOS apps or unavailable scheme queries retain the web map option", async () => {
  for (const failQuery of [false, true]) {
    const client = app({ failQuery });
    const opening = client.openLocationInMaps(location);
    await tick();
    assert.deepEqual(client.sheet.options, ["OpenStreetMap (web)", "Cancel"]);
    client.sheet.select(0);
    await opening;
    assert.deepEqual(client.web, [location.url]);
  }
});

test("an app removed after discovery reports its launch failure", async () => {
  const client = app({ installed: ["maps"], failOpen: true });
  const opening = client.openLocationInMaps(location);
  const rejected = assert.rejects(opening, /No handler/);
  await tick();
  client.sheet.select(0);
  await rejected;
});

test("Android uses the native installed-app chooser with the shared marker", async () => {
  const calls = [];
  const client = app({
    platform: "android",
    native: {
      open: async (...args) => {
        calls.push(args);
        return true;
      },
    },
  });
  await client.openLocationInMaps(location);
  assert.deepEqual(calls, [[location.marker.latitude, location.marker.longitude]]);
  assert.deepEqual(client.opened, []);
  assert.deepEqual(client.queried, []);
  assert.deepEqual(client.web, []);
});

test("Android with no installed map app falls back to the shared web map", async () => {
  const client = app({ platform: "android", native: { open: async () => false } });
  await client.openLocationInMaps(location);
  assert.deepEqual(client.web, [location.url]);
});

test("older Android builds use geo links and fall back to the web if no app handles them", async () => {
  const client = app({ platform: "android" });
  await client.openLocationInMaps(location);
  assert.deepEqual(client.opened, ["geo:0,0?q=-31.9523,115.8613"]);
  const missing = app({ platform: "android", failOpen: true });
  await missing.openLocationInMaps(location);
  assert.deepEqual(missing.web, [location.url]);
});

test("invalid coordinates never reach a map application", async () => {
  for (const marker of [
    { latitude: NaN, longitude: 0 },
    { latitude: 0, longitude: Infinity },
    { latitude: 91, longitude: 0 },
    { latitude: 0, longitude: -181 },
  ]) {
    const client = app();
    await assert.rejects(client.openLocationInMaps({ ...location, marker }), /Invalid map coordinates/);
    assert.deepEqual(client.queried, []);
    assert.deepEqual(client.opened, []);
  }
});
