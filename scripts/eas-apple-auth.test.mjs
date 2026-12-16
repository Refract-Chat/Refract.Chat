import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const preload = fileURLToPath(new URL("./eas-apple-auth.cjs", import.meta.url));

function fixture(t, { packageName = "eas-cli", tokenMethod = "refresh", configurable = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "refract eas-auth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "node_modules", "eas-cli");
  const dependency = join(cli, "node_modules", "@expo", "apple-utils");
  const decoy = join(root, "node_modules", "@expo", "apple-utils");
  for (const directory of [join(cli, "bin"), dependency, decoy]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(cli, "package.json"), JSON.stringify({ name: packageName }));
  // A different apple-utils on the working directory's search path must not
  // be patched in place of the dependency actually loaded by the EAS CLI.
  writeFileSync(join(decoy, "index.js"), 'throw new Error("Wrong apple-utils dependency");');
  writeFileSync(
    join(dependency, "index.js"),
    `class Token {
      static sign() {}
      constructor(options) { this.options = options; this.expiration = Date.now() + this.getDurationMilliseconds(); }
      getToken() {}
      ${tokenMethod}() { this.expiration = Date.now() + this.getDurationMilliseconds(); }
      hasExpired() { return this.expiration < Date.now(); }
      getDurationMilliseconds() { return (this.options.duration ?? 1200) * 1000; }
    }
    Object.defineProperty(exports, "Token", { get: () => Token, enumerable: true, configurable: ${configurable} });`,
  );
  const entry = join(cli, "bin", "run");
  writeFileSync(
    entry,
    `const { Token } = require("@expo/apple-utils");
    let now = 100000;
    Date.now = () => now;
    const results = [undefined, 1200, 300, 900].map(duration => {
      const options = { duration, key: "fixture-private-key", keyId: "fixture-id", issuerId: "fixture-issuer" };
      const token = new Token(options);
      const expiry = token.expiration - now;
      now += 1000;
      token.refresh();
      return {
        requested: duration ?? null,
        duration: token.options.duration,
        expiry,
        refreshedExpiry: token.expiration - now,
        unchanged: options.duration === duration,
        credentialsPreserved: ["key", "keyId", "issuerId"].every(key => token.options[key] === options[key]),
      };
    });
    console.log(JSON.stringify({ args: process.argv.slice(2), results }));`,
  );
  return (args = []) =>
    spawnSync(process.execPath, ["--require", preload, entry, ...args], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    });
}

test("preloads the CLI's dependency and keeps JWT lifetime and refresh expiry aligned", (t) => {
  const result = fixture(t)();
  assert.equal(result.status, 0, result.stderr);
  const { results } = JSON.parse(result.stdout);
  assert.deepEqual(
    results.map(({ requested, duration, expiry, refreshedExpiry }) => [requested, duration, expiry, refreshedExpiry]),
    [
      [null, 900, 900000, 900000],
      [1200, 900, 900000, 900000],
      [300, 300, 300000, 300000],
      [900, 900, 900000, 900000],
    ],
  );
  assert.ok(results.every(({ unchanged, credentialsPreserved }) => unchanged && credentialsPreserved));
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-private-key|fixture-id|fixture-issuer/);
});

test("leaves EAS command arguments unchanged", (t) => {
  const args = [
    "build",
    "-p",
    "ios",
    "--profile",
    "production",
    "--auto-submit",
    "--non-interactive",
    "--no-wait",
    "--message",
    "1.17.0 release",
  ];
  const result = fixture(t)(args);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).args, args);
});

for (const [name, options] of [
  ["another executable", { packageName: "another-cli" }],
  ["a changed token interface", { tokenMethod: "renew" }],
  ["an export that cannot be replaced", { configurable: false }],
]) {
  test(`fails before running EAS for ${name}`, (t) => {
    const result = fixture(t, options)();
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Could not apply the Apple token lifetime fix/);
    assert.doesNotMatch(result.stderr, /fixture-private-key|fixture-id|fixture-issuer/);
  });
}
