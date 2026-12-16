import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { patchExpoVideo } = require("../scripts/patch-expo-video.cjs");
const withVideoCallAudio = require("../plugins/withVideoCallAudio.js");
const { compileModsAsync } = require("expo/config-plugins");
const { createFingerprintFromSourcesAsync } = require("@expo/fingerprint/build/hash/Hash.js");
const { normalizeOptionsAsync } = require("@expo/fingerprint/build/Options.js");
const mobileRoot = fileURLToPath(new URL("../", import.meta.url));
const guard =
  "    // Refract: a LiveKit call owns the recording session, including while video is paused.\n" +
  "    if audioSession.category == .playAndRecord\n" +
  "      && !videoPlayers.allObjects.contains(where: { $0.isPlaying && $0.audioMixingMode != .mixWithOthers }) {\n" +
  "      return\n" +
  "    }";
const installedSource = readFileSync(require.resolve("expo-video/ios/VideoManager.swift"), "utf8");
// The installed module may already have been prepared by postinstall.
const originalSource = installedSource.replace(`\n\n${guard}`, "");

function fixture(t, source = originalSource) {
  const root = mkdtempSync(path.join(tmpdir(), "refract-video-patch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const videoRoot = path.join(root, "node_modules", "expo-video");
  mkdirSync(path.join(videoRoot, "ios"), { recursive: true });
  writeFileSync(path.join(videoRoot, "package.json"), JSON.stringify({ name: "expo-video", version: "58.0.14" }));
  const manager = path.join(videoRoot, "ios", "VideoManager.swift");
  writeFileSync(manager, source);
  return { root, manager };
}

function copyPreparationScripts(root) {
  mkdirSync(path.join(root, "scripts"));
  for (const filename of ["patch-expo-video.cjs", "check-fingerprint.mjs"]) {
    copyFileSync(path.join(mobileRoot, "scripts", filename), path.join(root, "scripts", filename));
  }
}

async function videoFingerprint(root) {
  const options = await normalizeOptionsAsync(root, { platforms: ["ios"], silent: true });
  return createFingerprintFromSourcesAsync(
    [{ type: "dir", filePath: "node_modules/expo-video/ios", reasons: ["expoAutolinkingIos"] }],
    root,
    options,
  );
}

test("dependency installation prepares the video audio guard before any build or OTA command", (t) => {
  const { root, manager } = fixture(t);
  copyPreparationScripts(root);
  const { scripts } = JSON.parse(readFileSync(path.join(mobileRoot, "package.json"), "utf8"));
  assert.equal(scripts.postinstall, "node scripts/patch-expo-video.cjs");
  const result = spawnSync(process.execPath, [scripts.postinstall.slice("node ".length)], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const patched = readFileSync(manager, "utf8");
  assert.ok(patched.includes(guard));
  assert.equal(patched.replace(`\n\n${guard}`, ""), originalSource, "only the recording-session guard is added");
  assert.ok(patched.indexOf(guard) < patched.indexOf("try audioSession.setCategory"));
});

test("preparing and then compiling the iOS plugin leaves Expo's native fingerprint unchanged", async (t) => {
  const { root, manager } = fixture(t);
  assert.equal(patchExpoVideo(root), true);
  const prepared = readFileSync(manager);
  const before = await videoFingerprint(root);
  assert.ok(before.sources[0].hash, "the native source must actually be hashed");

  assert.equal(patchExpoVideo(root), false);
  await compileModsAsync(withVideoCallAudio({ name: "VideoPatchTest", slug: "video-patch-test" }), {
    projectRoot: root,
    platforms: ["ios"],
  });

  assert.deepEqual(readFileSync(manager), prepared, "prebuild must not rewrite the prepared Swift file");
  assert.deepEqual(await videoFingerprint(root), before);
});

test("the native fingerprint continues detecting genuine expo-video Swift changes", async (t) => {
  const { root, manager } = fixture(t);
  patchExpoVideo(root);
  const before = await videoFingerprint(root);
  const source = readFileSync(manager, "utf8");
  assert.ok(source.includes("audioSession.setActive(true)"));
  writeFileSync(manager, source.replace("audioSession.setActive(true)", "audioSession.setActive(false)"));
  const after = await videoFingerprint(root);
  assert.notEqual(after.sources[0].hash, before.sources[0].hash);
  assert.notEqual(after.hash, before.hash, "native compatibility changes must still invalidate the runtime hash");
});

test("an unsupported upstream video manager fails without changing its contents", (t) => {
  const source = "// Upstream changed the audio API.\nclass VideoManager {}\n";
  const { root, manager } = fixture(t, source);
  assert.throws(() => patchExpoVideo(root), /review the call audio compatibility patch/);
  assert.equal(readFileSync(manager, "utf8"), source);
});

test("the fingerprint preflight prepares native sources before launching the runtime resolver", (t) => {
  const { root, manager } = fixture(t);
  copyPreparationScripts(root);
  writeFileSync(path.join(root, "app.config.js"), "module.exports = {};\n");
  writeFileSync(path.join(root, "eas.json"), JSON.stringify({ build: { production: {} } }));
  const updatesRoot = path.join(root, "node_modules", "expo-updates");
  mkdirSync(path.join(updatesRoot, "bin"), { recursive: true });
  writeFileSync(path.join(updatesRoot, "package.json"), JSON.stringify({ name: "expo-updates", version: "58.0.22" }));
  writeFileSync(
    path.join(updatesRoot, "bin", "cli.js"),
    `const assert = require("node:assert/strict");
const fs = require("node:fs");
assert.deepEqual(process.argv.slice(2), ["runtimeversion:resolve", "--platform", "ios"]);
assert.ok(fs.readFileSync("node_modules/expo-video/ios/VideoManager.swift", "utf8").includes(${JSON.stringify(guard)}), "video audio patch must exist when the resolver starts");
console.log(JSON.stringify({
  runtimeVersion: "prepared-native-runtime",
  fingerprintSources: ["expoConfig", "expoConfigPlugins", "expoConfigExternalFile"].map(reason => ({ hash: "included", reasons: [reason] }))
}));
`,
  );
  const result = spawnSync(process.execPath, ["scripts/check-fingerprint.mjs", "ios", "production"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Fingerprint check passed \(ios\/production\): prepared-native-runtime/);
  assert.ok(readFileSync(manager, "utf8").includes(guard));
});

test("expo-video is compiled from its patched source, not linked from Expo's precompiled framework", () => {
  const { expo } = JSON.parse(readFileSync(path.join(mobileRoot, "package.json"), "utf8"));
  assert.ok(
    expo?.autolinking?.ios?.buildFromSource?.includes("expo-video"),
    "a precompiled ExpoVideo framework ignores the call audio guard added to VideoManager.swift",
  );
});
