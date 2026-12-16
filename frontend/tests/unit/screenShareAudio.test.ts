import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScreenSharePickRequest } from "../../src/electron";
import { defaultShareAudio, shareAudioAnswer } from "../../src/lib/screenShare.ts";

const request: ScreenSharePickRequest = {
  requestId: 1,
  audio: true,
  sources: [
    { id: "screen:1:0", kind: "screen", name: "Screen", thumbnail: "", icon: null, audioAppId: null },
    { id: "window:25:0", kind: "window", name: "Window", thumbnail: "", icon: null, audioAppId: "app:1" },
    { id: "window:26:0", kind: "window", name: "Other", thumbnail: "", icon: null, audioAppId: null },
    { id: "window:27:0", kind: "window", name: "Stale", thumbnail: "", icon: null, audioAppId: "app:2" },
  ],
  apps: [{ id: "app:1", name: "Browser", icon: null }],
};

test("automatic sound follows the exact selected source and only an offered app", () => {
  assert.equal(defaultShareAudio(request), "auto");
  assert.equal(shareAudioAnswer("auto", request, "screen:1:0"), true);
  assert.equal(shareAudioAnswer("auto", request, "window:25:0"), "app:1");
  for (const id of ["window:26:0", "window:27:0", "window:1:0", null, undefined]) {
    assert.equal(shareAudioAnswer("auto", request, id), false);
  }
});

test("disabled audio stays off and explicit choices override automatic matching", () => {
  const silent = { ...request, audio: false, apps: [] };
  assert.equal(defaultShareAudio(silent), "none");
  assert.equal(shareAudioAnswer("auto", silent, "window:25:0"), false);
  assert.equal(shareAudioAnswer("auto", silent, "screen:1:0"), false);
  assert.equal(shareAudioAnswer("none", request, "window:25:0"), false);
  assert.equal(shareAudioAnswer("system", request, "window:25:0"), true);
  assert.equal(shareAudioAnswer("app:1", request, "screen:1:0"), "app:1");
});

test("older desktop builds preserve their available audio options", () => {
  const legacy: ScreenSharePickRequest = {
    requestId: 2,
    audio: true,
    sources: [{ id: "window:25:0", kind: "window", name: "Window", thumbnail: "", icon: null }],
  };
  assert.equal(defaultShareAudio(legacy), "system");
  assert.equal(shareAudioAnswer("system", legacy, "window:25:0"), true);
  assert.equal(shareAudioAnswer("app:1", legacy, "window:25:0"), false);
});
