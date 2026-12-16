import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGifs } from "@refract-chat/sdk";

import { appendDraftGifs, gifProviders } from "../src/lib/gifDraft.ts";
import { previewText, splitContent } from "../src/lib/messageContent.ts";

const klipy = { token: "<gif:klipy/hello.webp:320x200>" };
const gifgooder = { token: "<gif:gifgooder@gifs.example.test/wave.webp:200x160>" };

test("GIF search stays hidden when the instance disables it or has no configured source", () => {
  for (const settings of [
    undefined,
    null,
    { enabled: false, provider: "klipy", providers: ["klipy", "gifgooder"] },
    { enabled: true, provider: null },
    { enabled: true, provider: "klipy", providers: [] },
  ]) {
    assert.deepEqual(gifProviders(settings), []);
  }
});

test("legacy instance configuration offers its single GIF source", () => {
  assert.deepEqual(gifProviders({ enabled: true, provider: "klipy" }), ["klipy"]);
  assert.deepEqual(gifProviders({ enabled: true, provider: "gifgooder" }), ["gifgooder"]);
});

test("the picker keeps the instance's provider order and ignores duplicate or unknown sources", () => {
  assert.deepEqual(
    gifProviders({ enabled: true, provider: "klipy", providers: ["gifgooder", "other", "klipy", "gifgooder"] }),
    ["gifgooder", "klipy"],
  );
  assert.deepEqual(gifProviders({ enabled: true, provider: "other" }), []);
});

test("a GIF-only draft becomes a message both clients can parse and preview", () => {
  const content = appendDraftGifs("", [klipy]);
  assert.equal(content, klipy.token);
  assert.equal(parseGifs(content)[0].provider, "klipy");
  assert.deepEqual(splitContent(content).parts, []);
  assert.equal(
    previewText(content, () => "someone"),
    "GIF",
  );
});

test("selected GIFs keep their order after Unicode text and mentions", () => {
  const draft = "Hi 👋 <@user:12>";
  const content = appendDraftGifs(draft, [gifgooder, klipy, gifgooder]);
  assert.equal(content.slice(0, draft.length), draft);
  assert.deepEqual(
    parseGifs(content).map((gif) => gif.provider),
    ["gifgooder", "klipy", "gifgooder"],
  );
  assert.equal(
    previewText(content, () => "Sam"),
    "Hi 👋 Sam GIF GIF GIF",
  );
});

test("adding GIFs preserves typed whitespace without an extra separator", () => {
  for (const draft of ["look ", "look\n", "look\t", "   "]) {
    assert.equal(appendDraftGifs(draft, [klipy]), draft + klipy.token);
  }
  assert.equal(appendDraftGifs("look", [klipy]), `look ${klipy.token}`);
});

test("sending without newly picked GIFs leaves existing text and GIF positions untouched", () => {
  const draft = `before ${klipy.token} after\n`;
  assert.equal(appendDraftGifs(draft, []), draft);
  const edited = appendDraftGifs(draft, [gifgooder]);
  assert.equal(edited, draft + gifgooder.token);
  assert.deepEqual(
    parseGifs(edited).map((gif) => gif.provider),
    ["klipy", "gifgooder"],
  );
});
