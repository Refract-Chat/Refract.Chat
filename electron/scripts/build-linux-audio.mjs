/**
 * Fetches the native module that shares sound on Linux (venmic, the PipeWire
 * patch bay Vesktop uses) into native/linux-x64, where the app loads it in
 * development and the Linux build packs it. The module is published with a
 * prebuilt N-API binary, so nothing is compiled; the result is committed, as
 * the Windows module is.
 *
 * Run on 64-bit Linux, with PipeWire running for the check:
 *
 *   yarn build:linux-audio            fetch it, then check it
 *   yarn build:linux-audio --check    only check the one already fetched
 *
 * The check loads the module in Node and lists the apps the share picker
 * would offer (named and filtered by the app's own code, which `yarn build`
 * compiles first).
 *
 * The package is pinned by version and by the hash of its published archive.
 * manifest.json records the binary's SHA-256 and where its source is (venmic is
 * MPL-2.0, which asks for that); the electron tests check the hash.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PACKAGE = "@vencord/venmic";
const VERSION = "7.2.3";
const INTEGRITY = "sha512-57ei2g+mSJidLf8B2SSYPbHBsh5SS/Y08IWqkJ2+uWaj66qnWLPQjtJ2TslczgZqbVwE1JvYxCNTR1zVJGLW9A==";
const SOURCE = `https://github.com/Vencord/venmic/tree/v${VERSION}`;
const PREBUILT = "prebuilds/venmic-addon-linux-x64/node-napi-v7.node";
const ADDON_FILE = "venmic.node";

const electronDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(electronDir, "native", "linux-x64");
const require = createRequire(import.meta.url);

const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" });
const sha = (algorithm, file, encoding) => createHash(algorithm).update(readFileSync(file)).digest(encoding);

function fetchModule() {
  const work = mkdtempSync(path.join(os.tmpdir(), "refract-linux-audio-"));
  try {
    // the published archive, refused unless it is the one pinned
    run("npm", ["pack", `${PACKAGE}@${VERSION}`, "--silent"], work);
    const archive = readdirSync(work).find((name) => name.endsWith(".tgz"));
    if (!archive) throw new Error("npm pack did not produce an archive");
    const integrity = `sha512-${sha("sha512", path.join(work, archive), "base64")}`;
    if (integrity !== INTEGRITY) throw new Error(`${archive} is not the pinned ${PACKAGE}@${VERSION} (${integrity})`);
    run("tar", ["-xzf", archive, `package/${PREBUILT}`, "package/LICENSE"], work);

    mkdirSync(outDir, { recursive: true });
    const built = path.join(outDir, ADDON_FILE);
    copyFileSync(path.join(work, "package", PREBUILT), built);
    copyFileSync(path.join(work, "package", "LICENSE"), path.join(outDir, "LICENSE.venmic.txt"));
    const manifest = {
      package: PACKAGE,
      version: VERSION,
      integrity: INTEGRITY,
      source: SOURCE,
      license: "MPL-2.0",
      arch: "x64",
      file: ADDON_FILE,
      sha256: sha("sha256", built, "hex"),
    };
    writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`\nfetched ${path.relative(electronDir, built)} (sha256 ${manifest.sha256})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Load the module the way the app does, and list the apps the share picker would offer. */
async function check() {
  const { checkedApps, pipewireApps } = await import(
    pathToFileURL(path.join(electronDir, "dist", "main", "appAudio.js")).href
  );
  const { PatchBay } = require(path.join(outDir, ADDON_FILE));
  if (!PatchBay.hasPipeWire()) {
    console.log("\nPipeWire is not running here, so the app would offer no sound");
    return;
  }
  const apps = checkedApps(pipewireApps(new PatchBay().list()), new Set([process.pid]));
  if (!apps.length) {
    console.log("\nPipeWire is running, but no app is playing sound: play something and run the check again");
    return;
  }
  console.log(`\nthe share picker would offer ${apps.length} app(s):`);
  for (const app of apps) console.log(`  ${app.name} (pid ${app.pid})`);
}

if (process.platform !== "linux" || process.arch !== "x64") {
  console.error("the Linux audio module is fetched on 64-bit Linux");
  process.exit(1);
}
try {
  if (!process.argv.includes("--check")) fetchModule();
  await check();
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
// the module's PipeWire thread would otherwise keep Node running
process.exit(0);
