import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const sourceUrl = new URL("../src/lib/clipboard.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, {
  filename: sourceUrl.pathname,
});

function clipboard({ native = {}, fileSystem = {} } = {}) {
  const modules = { "expo-clipboard": native, "expo-file-system": fileSystem };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports;
}

test("paste replaces only the selection and keeps multiline and Unicode text intact", () => {
  const { insertClipboardText } = clipboard();
  assert.deepEqual(insertClipboardText("hello old friend", { start: 6, end: 9 }, "👋\nnew"), {
    text: "hello 👋\nnew friend",
    selection: { start: 12, end: 12 },
  });
});

test("paste clamps a stale selection after the draft becomes shorter", () => {
  const { insertClipboardText } = clipboard();
  assert.deepEqual(insertClipboardText("short", { start: 20, end: 30 }, "!"), {
    text: "short!",
    selection: { start: 6, end: 6 },
  });
});

test("a clipboard image is preferred over its text representation", async () => {
  const { readClipboard } = clipboard({
    native: {
      getImageAsync: async () => ({ data: "data:image/png;base64,aW1hZ2U=" }),
      getStringAsync: async () => "image URL",
    },
  });
  assert.deepEqual(await readClipboard(true), { type: "image", data: "data:image/png;base64,aW1hZ2U=" });
});

test("text-only composers never request clipboard image bytes", async (t) => {
  const readImage = t.mock.fn();
  const { readClipboard } = clipboard({
    native: { getImageAsync: readImage, getStringAsync: async () => "copied text" },
  });
  assert.deepEqual(await readClipboard(false), { type: "text", text: "copied text" });
  assert.equal(readImage.mock.callCount(), 0);
});

test("text remains pasteable if the clipboard provider cannot supply an image", async () => {
  const { readClipboard } = clipboard({
    native: {
      getImageAsync: async () => {
        throw new Error("Unsupported image provider");
      },
      getStringAsync: async () => "fallback",
    },
  });
  assert.deepEqual(await readClipboard(true), { type: "text", text: "fallback" });
});

test("clipboard image bytes and MIME type are handed to the attachment cache correctly", () => {
  let written;
  class Directory {
    constructor(...parts) {
      this.uri = parts.join("/");
    }
    create() {}
  }
  class File {
    constructor(directory, name) {
      this.uri = `${directory.uri}/${name}`;
    }
    // Expo 58's write() finishes later; the file must hold its bytes when it's returned
    async write(data, options) {
      await null;
      written = { data, options };
    }
    writeSync(data, options) {
      written = { data, options };
    }
  }
  const { clipboardImageFile } = clipboard({ fileSystem: { Directory, File, Paths: { cache: "file:///cache" } } });
  for (const [mime, extension] of [
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
  ]) {
    const file = clipboardImageFile(`data:${mime};base64,aW1hZ2U=`);
    assert.ok(file.uri.startsWith("file:///cache/attachments/"));
    assert.ok(file.name.endsWith(`.${extension}`));
    assert.equal(file.mimeType, mime);
    assert.equal(file.isImage, true);
    assert.deepEqual(written, { data: "aW1hZ2U=", options: { encoding: "base64" } });
  }
  assert.throws(() => clipboardImageFile("file:///not-a-clipboard-image.png"), /couldn't be read/);
});
