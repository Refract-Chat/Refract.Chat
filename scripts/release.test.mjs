import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const releaseScript = fileURLToPath(new URL("./release.sh", import.meta.url));
const desktopScript = fileURLToPath(new URL("../electron/scripts/release.sh", import.meta.url));
const mobileUpdates = [
  { platform: "android", runtimeVersion: "android-fingerprint" },
  { platform: "ios", runtimeVersion: "ios-fingerprint" },
];

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), "refract-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// the scripts run with only what CI would give them, and none of the test runner's own environment
function run(script, args, { cwd, env = {} }) {
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CONFIG_NOSYSTEM: "1" };
  return spawnSync("sh", [script, ...args], { cwd, env: { ...base, ...env }, encoding: "utf8" });
}

function succeeded(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

// A repository with an origin: main and develop at their own commits, and the given release tags on main.
function repository(t, tags = ["v1.9.10", "v1.9.11"]) {
  const root = temporary(t);
  const git = (...args) => succeeded(spawnSync("git", args, { cwd: join(root, "work"), encoding: "utf8" })).stdout.trim();
  succeeded(spawnSync("git", ["init", "--quiet", "--bare", "origin.git"], { cwd: root }));
  succeeded(spawnSync("git", ["clone", "--quiet", "origin.git", "work"], { cwd: root }));
  git("config", "user.email", "ci@example.test");
  git("config", "user.name", "ci");
  git("checkout", "--quiet", "-b", "main");
  git("commit", "--quiet", "--allow-empty", "-m", "release");
  for (const tag of tags) git("tag", tag);
  const main = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "-b", "develop");
  git("commit", "--quiet", "--allow-empty", "-m", "work");
  const develop = git("rev-parse", "HEAD");
  git("push", "--quiet", "origin", "main", "develop", "--tags");
  const meta = (env) => {
    const result = run(releaseScript, ["meta", "release.env"], { cwd: join(root, "work"), env });
    if (result.status !== 0) return { result };
    const values = Object.fromEntries(
      readFileSync(join(root, "work", "release.env"), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split(/=(.*)/s).slice(0, 2)),
    );
    return { result, values };
  };
  return { root, git, main, develop, meta };
}

test("a release tag on main is the stable release, after the tag before it", (t) => {
  const r = repository(t);
  const { result, values } = r.meta({ SOURCE_TAG: "v1.9.11", SOURCE_COMMIT: r.main });
  succeeded(result);
  assert.deepEqual(values, {
    RELEASE_KIND: "stable",
    RELEASE_VERSION: "1.9.11",
    RELEASE_CHANNEL: "latest",
    RELEASE_CHANNEL_NAME: "Stable",
    RELEASE_TAG: "v1.9.11",
    RELEASE_COMMIT: r.main,
    RELEASE_PREVIOUS: "v1.9.10",
    DOCKER_TAGS: "1.9,latest",
    REFRACT_VERSION: "1.9.11",
    REFRACT_GIT_BRANCH: "",
    REFRACT_GIT_COMMIT: r.main.slice(0, 8),
  });
});

for (const [label, tags, tag, commit, message] of [
  ["not a release version", ["v1.9.11", "v1.10"], "v1.10", "main", /not a release version/],
  ["not on main", ["v1.9.11"], "v1.9.12", "develop", /not on main/],
  ["older than the newest release", ["v1.9.11", "v1.9.12"], "v1.9.11", "main", /older than release 1\.9\.12/],
  ["a version tagged twice", ["v1.9.11", "1.9.11"], "v1.9.11", "main", /already tagged/],
]) {
  test(`a tag that is ${label} is refused`, (t) => {
    const r = repository(t, tags);
    if (commit === "develop") {
      r.git("tag", tag, r.develop);
      r.git("push", "--quiet", "origin", tag);
    }
    const { result } = r.meta({ SOURCE_TAG: tag, SOURCE_COMMIT: r[commit] });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  });
}

test("a version released from main is the stable release, tagged by CI, after the newest release", (t) => {
  const r = repository(t);
  for (const version of ["v1.10.0", "1.10.0"]) {
    const { result, values } = r.meta({ SOURCE_VERSION: version, SOURCE_COMMIT: r.main });
    succeeded(result);
    assert.equal(values.RELEASE_KIND, "stable");
    assert.equal(values.RELEASE_VERSION, "1.10.0");
    assert.equal(values.RELEASE_CHANNEL, "latest");
    assert.equal(values.RELEASE_TAG, "v1.10.0");
    assert.equal(values.RELEASE_PREVIOUS, "v1.9.11");
    assert.equal(values.DOCKER_TAGS, "1.10,latest");
  }
});

for (const [label, version, commit, message] of [
  ["not a release version", "v1.10", "main", /not a release version/],
  ["not on main", "v1.9.12", "develop", /not on main/],
  ["older than the newest release", "v1.9.9", "main", /older than release 1\.9\.11/],
  ["already released", "1.9.11", "main", /already tagged/],
]) {
  test(`a version to release that is ${label} is refused`, (t) => {
    const r = repository(t);
    const { result } = r.meta({ SOURCE_VERSION: version, SOURCE_COMMIT: r[commit] });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  });
}

test("a develop build is the next patch's prerelease, numbered by the build, and ignores prerelease tags", (t) => {
  const r = repository(t, ["v1.9.10", "v1.9.11", "v1.9.12-develop.1400"]);
  const { result, values } = r.meta({ SOURCE_BRANCH: "develop", SOURCE_COMMIT: r.develop, BUILD_NUMBER: "1413" });
  succeeded(result);
  assert.equal(values.RELEASE_KIND, "develop");
  assert.equal(values.RELEASE_VERSION, "1.9.12-develop.1413");
  assert.equal(values.RELEASE_CHANNEL, "develop");
  assert.equal(values.RELEASE_TAG, "v1.9.12-develop.1413");
  assert.equal(values.RELEASE_PREVIOUS, "");
  assert.equal(values.DOCKER_TAGS, "develop");
  assert.equal(values.REFRACT_GIT_BRANCH, "develop");
});

for (const [label, env, tags, message] of [
  ["another branch", { SOURCE_BRANCH: "feature", BUILD_NUMBER: "1" }, undefined, /Only develop/],
  ["no build number", { SOURCE_BRANCH: "develop", BUILD_NUMBER: "" }, undefined, /BUILD_NUMBER/],
  ["no release tag yet", { SOURCE_BRANCH: "develop", BUILD_NUMBER: "1" }, [], /No release tag/],
]) {
  test(`a develop build with ${label} is refused`, (t) => {
    const r = repository(t, tags);
    const { result } = r.meta({ ...env, SOURCE_COMMIT: r.develop });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  });
}

test("a develop build is current only while develop is still at its commit; a release always is", (t) => {
  const r = repository(t);
  const current = (env) => succeeded(run(releaseScript, ["current"], { cwd: join(r.root, "work"), env })).stdout.trim();
  assert.equal(current({ RELEASE_CHANNEL: "develop", RELEASE_COMMIT: r.develop }), "true");
  r.git("commit", "--quiet", "--allow-empty", "-m", "newer");
  r.git("push", "--quiet", "origin", "develop");
  assert.equal(current({ RELEASE_CHANNEL: "develop", RELEASE_COMMIT: r.develop }), "false");
  assert.equal(current({ RELEASE_CHANNEL: "latest", RELEASE_COMMIT: r.main }), "true");
});

// A desktop build's release/ folder, collected into a release's files with the manifest beside them.
function desktopRelease(t, channel, version) {
  const root = temporary(t);
  const desktop = join(root, "electron");
  const assets = join(root, "assets");
  mkdirSync(join(desktop, "release"), { recursive: true });
  for (const name of [
    `Refract.Chat-${version}.AppImage`,
    `Refract.Chat-${version}.AppImage.p7s`,
    `Refract.Chat-Setup-${version}.exe`,
    `Refract.Chat-Setup-${version}.exe.blockmap`,
    `Refract.Chat-Portable-${version}.exe`,
    "builder-debug.yml",
  ]) {
    writeFileSync(join(desktop, "release", name), "artifact");
  }
  // electron-builder writes latest.yml for GitHub whatever the version
  for (const name of ["latest.yml", "latest-linux.yml"]) {
    writeFileSync(join(desktop, "release", name), `version: ${version}\n`);
  }
  // the APK is downloaded into the release's files before the desktop's are collected
  mkdirSync(assets);
  writeFileSync(join(assets, `Refract.Chat-${version}.apk`), "artifact");
  const updates = join(root, "eas-update.json");
  writeFileSync(updates, JSON.stringify(mobileUpdates));
  const env = {
    RELEASE_CHANNEL: channel,
    RELEASE_CHANNEL_NAME: channel === "latest" ? "Stable" : "develop",
    RELEASE_VERSION: version,
    RELEASE_COMMIT: "abc12345def",
    RELEASE_DOWNLOAD_URL: `https://github.com/o/r/releases/download/v${version}`,
  };
  return {
    desktop,
    assets,
    updates,
    env,
    collect: () => run(desktopScript, ["assets", assets], { cwd: desktop, env }),
    manifest: () => run(releaseScript, ["manifest", updates, assets], { cwd: root, env }),
    files: () => (existsSync(assets) ? readdirSync(assets).sort() : []),
  };
}

for (const [channel, version] of [
  ["latest", "1.9.11"],
  ["develop", "1.9.12-develop.1413"],
]) {
  test(`${channel}: the manifest names only the release's own files, and the mobile runtimes`, (t) => {
    const d = desktopRelease(t, channel, version);
    succeeded(d.collect());
    assert.ok(!d.files().includes("builder-debug.yml"));
    assert.equal(
      d.files().some((name) => name.includes("Portable")),
      channel === "latest",
    );
    assert.equal(d.files().includes("install-linux.sh"), channel === "latest");
    assert.ok(d.files().includes(`${channel}.yml`) && d.files().includes(`${channel}-linux.yml`));
    assert.equal(d.files().includes("latest.yml"), channel === "latest");
    succeeded(d.manifest());
    const entry = JSON.parse(readFileSync(join(d.assets, "release.json"), "utf8"));
    assert.equal(entry.id, channel);
    assert.equal(entry.name, channel === "latest" ? "Stable" : "develop");
    assert.equal(entry.version, version);
    assert.equal(entry.commit, "abc12345");
    assert.ok(Number.isFinite(Date.parse(entry.publishedAt)));
    for (const platform of ["windows", "linux"]) {
      const details = entry.platforms[platform];
      assert.equal(details.updateMethod, "electron-updater");
      for (const url of [details.feedUrl, ...details.downloads.flatMap((item) => [item.url, item.signatureUrl])]) {
        if (!url) continue;
        assert.ok(url.startsWith(`${d.env.RELEASE_DOWNLOAD_URL}/`), url);
        assert.ok(d.files().includes(basename(new URL(url).pathname)), `Not a release file: ${url}`);
      }
    }
    assert.deepEqual(
      entry.platforms.windows.downloads.map((item) => item.kind),
      channel === "latest" ? ["installer", "portable"] : ["installer"],
    );
    assert.deepEqual(entry.platforms.android, {
      updateMethod: "expo",
      runtimeVersion: "android-fingerprint",
      downloads: [{ kind: "apk", url: `${d.env.RELEASE_DOWNLOAD_URL}/Refract.Chat-${version}.apk` }],
    });
    assert.deepEqual(entry.platforms.ios, { updateMethod: "expo", runtimeVersion: "ios-fingerprint" });
  });
}

for (const updates of [
  [],
  [mobileUpdates[0]],
  [mobileUpdates[0], mobileUpdates[0]],
  [{ platform: "android", runtimeVersion: "" }, mobileUpdates[1]],
]) {
  test(`incomplete EAS metadata must not make a manifest: ${JSON.stringify(updates)}`, (t) => {
    const d = desktopRelease(t, "latest", "1.9.11");
    succeeded(d.collect());
    writeFileSync(d.updates, JSON.stringify(updates));
    assert.notEqual(d.manifest().status, 0);
    assert.ok(!d.files().includes("release.json"));
  });
}

for (const missing of ["Refract.Chat-Portable-1.9.11.exe", "Refract.Chat-1.9.11.apk"]) {
  test(`a manifest is refused without ${missing}`, (t) => {
    const d = desktopRelease(t, "latest", "1.9.11");
    succeeded(d.collect());
    rmSync(join(d.assets, missing));
    assert.notEqual(d.manifest().status, 0);
    assert.ok(!d.files().includes("release.json"));
  });
}

test("mismatched desktop versions are refused before collecting anything", (t) => {
  const d = desktopRelease(t, "latest", "1.9.11");
  writeFileSync(join(d.desktop, "release/latest.yml"), "version: 1.9.10\n");
  assert.notEqual(d.collect().status, 0);
  assert.deepEqual(d.files(), ["Refract.Chat-1.9.11.apk"]);
});

test("an unsigned AppImage is refused", (t) => {
  const d = desktopRelease(t, "latest", "1.9.11");
  rmSync(join(d.desktop, "release/Refract.Chat-1.9.11.AppImage.p7s"));
  assert.notEqual(d.collect().status, 0);
  assert.deepEqual(d.files(), ["Refract.Chat-1.9.11.apk"]);
});
