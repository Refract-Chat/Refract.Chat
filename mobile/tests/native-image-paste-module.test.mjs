import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../modules/native-image-paste/index.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`);

function loadModule(platform, native) {
  const requests = [];
  const exports = {};
  const modules = {
    "react-native": { Platform: { OS: platform } },
    expo: {
      requireOptionalNativeModule: (name) => {
        requests.push(name);
        return native;
      },
    },
  };
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected dependency ${name}`);
    return modules[name];
  }, exports);
  return { exports, requests };
}

test("existing iOS native builds without the paste module retain the clipboard fallback", async () => {
  const { exports, requests } = loadModule("ios", null);
  assert.deepEqual(requests, ["RefractNativeImagePaste"]);
  assert.equal(exports.hasNativeImagePaste, false);
  await exports.bindNativeImagePaste(12);
  await exports.unbindNativeImagePaste(12);
  assert.equal(
    exports.addNativeImagePasteListener(() => assert.fail()),
    undefined,
  );
});

test("Android does not request or register the iOS paste module", async () => {
  const { exports, requests } = loadModule("android", {});
  assert.deepEqual(requests, []);
  assert.equal(exports.hasNativeImagePaste, false);
  await exports.bindNativeImagePaste(12);
  await exports.unbindNativeImagePaste(12);
});

test("binding, delivery, and unbinding preserve the input tag and native listener lifecycle", async () => {
  const calls = [];
  let receive;
  const native = {
    bind: async (tag) => calls.push(["bind", tag]),
    unbind: async (tag) => calls.push(["unbind", tag]),
    addListener: (name, listener) => {
      receive = listener;
      calls.push(["listen", name]);
      return { remove: () => calls.push(["remove"]) };
    },
  };
  const { exports } = loadModule("ios", native);
  assert.equal(exports.hasNativeImagePaste, true);
  const events = [];
  const listener = exports.addNativeImagePasteListener((event) => events.push(event));
  await exports.bindNativeImagePaste(15);
  const event = {
    reactTag: 15,
    files: [{ uri: "file:///cache/attachments/pasted/image.png", name: "image.png", mimeType: "image/png" }],
  };
  receive(event);
  await exports.unbindNativeImagePaste(15);
  listener.remove();
  assert.deepEqual(events, [event]);
  assert.deepEqual(calls, [["listen", "onPaste"], ["bind", 15], ["unbind", 15], ["remove"]]);
});

test("native binding errors remain observable so the composer can retain its paste fallback", async () => {
  const { exports } = loadModule("ios", {
    bind: async () => {
      throw new Error("input not mounted");
    },
  });
  await assert.rejects(exports.bindNativeImagePaste(12), /not mounted/);
});
