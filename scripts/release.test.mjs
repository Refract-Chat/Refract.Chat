import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const releaseScript = fileURLToPath(new URL("./release.sh", import.meta.url));
const desktopScript = fileURLToPath(new URL("../electron/scripts/release.sh", import.meta.url));
const installerScript = fileURLToPath(new URL("../electron/scripts/install-linux.sh", import.meta.url));
const mobileUpdates = [
  { platform: "android", runtimeVersion: "android-fingerprint" },
  { platform: "ios", runtimeVersion: "ios-fingerprint" },
];

// Run the real shell/jq publishers against a temporary bucket. Only network tools
// are replaced, so advertised downloads must be files the desktop publisher uploads.
function fixture(t, channel = "latest", version = "1.9.11") {
  const root = mkdtempSync(join(tmpdir(), "refract-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const bucket = join(root, "bucket");
  const desktop = join(root, "electron");
  for (const dir of [bin, bucket, join(desktop, "release"), join(desktop, "scripts")]) {
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(installerScript, join(desktop, "scripts/install-linux.sh"));
  for (const name of ["curl", "aws"]) {
    writeFileSync(
      join(bin, name),
      `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const tool = path.basename(process.argv[1]);
fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify({ tool, args }) + "\\n");
if (tool === "curl") {
  fs.writeFileSync(args[args.indexOf("--output") + 1], process.env.MOCK_RESPONSE);
  process.stdout.write(process.env.MOCK_STATUS);
} else {
  if (process.env.MOCK_UPLOAD_ERROR === "1") process.exit(1);
  fs.copyFileSync(args[2], path.join(process.env.MOCK_BUCKET, path.basename(args[3])));
}
`,
      { mode: 0o755 },
    );
  }
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    RELEASE_CHANNEL: channel,
    RELEASE_CHANNEL_NAME: channel === "latest" ? "Stable" : "develop",
    RELEASE_VERSION: version,
    INSTALL_URL: "https://install.example.test/",
    CI_COMMIT_SHORT_SHA: "abc12345",
    APP_S3_BUCKET_NAME: "install-test",
    AWS_DEFAULT_REGION: "test-region",
    AWS_ACCESS_KEY_ID: "test-key",
    AWS_SECRET_ACCESS_KEY: "test-secret",
    MOCK_LOG: join(root, "commands.jsonl"),
    MOCK_BUCKET: bucket,
    MOCK_STATUS: "404",
    MOCK_RESPONSE: "Not found",
  };
  // The mock CLI processes are not children of Node's test runner.
  delete env.NODE_TEST_CONTEXT;
  const updates = join(root, "eas-update.json");
  writeFileSync(updates, JSON.stringify(mobileUpdates));
  const run = (script, args, cwd = root) => spawnSync("sh", [script, ...args], { cwd, env, encoding: "utf8" });
  return {
    env,
    bucket,
    desktop,
    updates,
    catalog: () => run(releaseScript, ["catalog", updates]),
    publishDesktop: () => run(desktopScript, ["publish"], desktop),
    readCatalog: () => JSON.parse(readFileSync(join(bucket, "channels.json"), "utf8")),
    commands: () =>
      existsSync(env.MOCK_LOG)
        ? readFileSync(env.MOCK_LOG, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [],
    buildDesktop: () => {
      for (const name of [
        `Refract.Chat-${version}.AppImage`,
        `Refract.Chat-${version}.AppImage.p7s`,
        `Refract.Chat-Setup-${version}.exe`,
        `Refract.Chat-Setup-${version}.exe.blockmap`,
        `Refract.Chat-Portable-${version}.exe`,
      ]) {
        writeFileSync(join(desktop, "release", name), "artifact");
      }
      for (const name of [`${channel}.yml`, `${channel}-linux.yml`]) {
        writeFileSync(join(desktop, "release", name), `version: ${version}\n`);
      }
    },
  };
}

function succeeded(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

for (const [channel, version] of [
  ["latest", "1.9.11"],
  ["develop", "1.9.12-develop.413"],
]) {
  test(`${channel}: catalog URLs describe uploaded assets and mobile runtimes`, (t) => {
    const f = fixture(t, channel, version);
    f.buildDesktop();
    succeeded(f.publishDesktop());
    assert.equal(
      existsSync(join(f.bucket, "channels.json")),
      false,
      "desktop must leave the catalog to its sole writer",
    );
    succeeded(f.catalog());
    const { channels } = f.readCatalog();
    assert.equal(channels.length, 1);
    const entry = channels[0];
    assert.equal(entry.id, channel);
    assert.equal(entry.name, channel === "latest" ? "Stable" : "develop");
    assert.equal(entry.version, version);
    assert.equal(entry.commit, "abc12345");
    assert.ok(Number.isFinite(Date.parse(entry.publishedAt)));
    assert.deepEqual(Object.keys(entry.platforms).sort(), ["android", "ios", "linux", "windows"]);
    for (const platform of ["windows", "linux"]) {
      const details = entry.platforms[platform];
      assert.equal(details.updateMethod, "electron-updater");
      assert.equal(
        details.feedUrl,
        `https://install.example.test/${channel}${platform === "linux" ? "-linux" : ""}.yml`,
      );
      const urls = [
        details.feedUrl,
        ...details.downloads.flatMap((item) => [item.url, item.signatureUrl].filter(Boolean)),
      ];
      for (const url of urls) {
        assert.equal(new URL(url).origin, "https://install.example.test");
        assert.ok(existsSync(join(f.bucket, basename(new URL(url).pathname))), `Not uploaded: ${url}`);
      }
    }
    assert.deepEqual(
      entry.platforms.windows.downloads.map((item) => item.kind),
      channel === "latest" ? ["installer", "portable"] : ["installer"],
    );
    for (const platform of ["android", "ios"]) {
      assert.deepEqual(entry.platforms[platform], { updateMethod: "expo", runtimeVersion: `${platform}-fingerprint` });
    }
    const upload = f.commands().at(-1);
    assert.equal(upload.tool, "aws");
    assert.ok(upload.args.includes("s3://install-test/channels.json"));
    assert.ok(upload.args.includes("application/json"));
    assert.ok(upload.args.includes("no-cache, max-age=0"));
  });
}

test("publishing preserves the other channel and upgrades legacy desktop entries", (t) => {
  const f = fixture(t, "develop", "1.9.12-develop.413");
  const stable = { id: "latest", name: "Stable", version: "1.9.11", commit: "older" };
  f.env.MOCK_STATUS = "200";
  f.env.MOCK_RESPONSE = JSON.stringify({
    channels: [{ id: "develop", version: "old" }, { id: "main", version: "obsolete" }, stable],
  });
  succeeded(f.catalog());
  const first = f.readCatalog();
  assert.equal(first.channels.length, 2, "only latest and develop remain in the catalog");
  assert.deepEqual(first.channels[0], stable);
  assert.equal(first.channels[1].version, "1.9.12-develop.413");
  assert.ok(first.channels[1].platforms.android);
  f.env.MOCK_RESPONSE = JSON.stringify(first);
  f.env.RELEASE_CHANNEL = "latest";
  f.env.RELEASE_CHANNEL_NAME = "Stable";
  f.env.RELEASE_VERSION = "1.9.12";
  succeeded(f.catalog());
  const second = f.readCatalog();
  assert.deepEqual(second.channels[1], first.channels[1]);
  assert.equal(second.channels[0].version, "1.9.12");
  assert.ok(second.channels[0].platforms.windows);
});

test("a private-listing bucket's missing catalog (403) can bootstrap", (t) => {
  const f = fixture(t);
  f.env.MOCK_STATUS = "403";
  succeeded(f.catalog());
  assert.equal(f.readCatalog().channels[0].id, "latest");
});

for (const [label, status, response] of [
  ["HTTP failure", "500", "Service unavailable"],
  ["malformed JSON", "200", "broken"],
  ["missing channel array", "200", "{}"],
]) {
  test(`${label} must not overwrite the catalog`, (t) => {
    const f = fixture(t);
    f.env.MOCK_STATUS = status;
    f.env.MOCK_RESPONSE = response;
    assert.notEqual(f.catalog().status, 0);
    assert.equal(
      f.commands().some((command) => command.tool === "aws"),
      false,
    );
  });
}

for (const updates of [
  [],
  [mobileUpdates[0]],
  [mobileUpdates[0], mobileUpdates[0]],
  [{ platform: "android", runtimeVersion: "" }, mobileUpdates[1]],
]) {
  test(`incomplete EAS metadata must not advertise a release: ${JSON.stringify(updates)}`, (t) => {
    const f = fixture(t);
    writeFileSync(f.updates, JSON.stringify(updates));
    assert.notEqual(f.catalog().status, 0);
    assert.deepEqual(f.commands(), []);
  });
}

test("a failed upload fails the catalog job", (t) => {
  const f = fixture(t);
  f.env.MOCK_UPLOAD_ERROR = "1";
  assert.notEqual(f.catalog().status, 0);
  assert.equal(existsSync(join(f.bucket, "channels.json")), false);
});

test("mismatched desktop versions fail before uploading any files", (t) => {
  const f = fixture(t);
  f.buildDesktop();
  writeFileSync(join(f.desktop, "release/latest.yml"), "version: 1.9.10\n");
  assert.notEqual(f.publishDesktop().status, 0);
  assert.deepEqual(f.commands(), []);
});
