/**
 * Builds the native module that captures one app's sound on Windows
 * (process-audio-capture) into native/win32-x64, where the app loads it in
 * development and the Windows build packs it. The Windows installer is made on
 * Linux, which cannot compile it, so the result is committed.
 *
 * Run on 64-bit Windows, with the Visual Studio C++ build tools ("Desktop
 * development with C++") and Python:
 *
 *   yarn build:app-audio            build it, then check it
 *   yarn build:app-audio --check    only check the one already built
 *   yarn build:app-audio --list-only  build and list without capturing sound
 *
 * The check loads the module in Node, lists the apps the share picker would
 * offer (named and filtered by the app's own code, which `yarn build` compiles
 * first), and captures a moment of each one's sound.
 *
 * The package is pinned by version and by the hash of its published archive,
 * with one checked-in extension to list silent apps and their process roots.
 * The capture implementation stays as published. manifest.json records the
 * extension's hash and the module's SHA-256; the electron tests check both,
 * so changing the source requires rebuilding the committed module.
 */
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PACKAGE = "process-audio-capture";
const VERSION = "1.0.14";
const INTEGRITY = "sha512-dh6p0HPgUbwf/akoBONnYrxaWYlWeB59Ui78GGfGmlZtM5ixaCtNmyp+LKcjsw3JGHT0XDipOHOCjK6B8RbrgA==";
const NODE_ADDON_API = "7.1.1";
const NODE_GYP = "13.0.2";
const ADDON_FILE = "process-audio-capture.node";
const CHECK_SECONDS = 1;
const LIST_EXTENSION = "source/process_list.cpp";
const LIST_EXTENSION_ID = "running-apps-with-windows-v2";

const electronDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(electronDir, "native", "win32-x64");
const require = createRequire(import.meta.url);

const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" });

/**
 * npm is a .cmd script on Windows, which only a shell can run. Every argument
 * given to it here is a constant of this file without spaces, and paths are
 * given as the working directory rather than as arguments.
 */
const npm = (args, cwd) => execSync(["npm", ...args].join(" "), { cwd, stdio: "inherit" });

const sha = (algorithm, file, encoding) => createHash(algorithm).update(readFileSync(file)).digest(encoding);

/** Canonical line endings keep the source hash the same on Windows and Linux checkouts. */
const extensionSource = () =>
  readFileSync(path.join(electronDir, "native", LIST_EXTENSION), "utf8").replace(/\r\n/g, "\n");

function extendAppListing(source) {
  const extendOnce = (file, target, replacement) => {
    const original = readFileSync(file, "utf8");
    if (original.split(target).length !== 2) throw new Error(`The pinned native interface has changed: ${file}`);
    writeFileSync(file, original.replace(target, replacement));
  };
  extendOnce(
    path.join(source, "include", "process_manager.h"),
    "  uint32_t pid;",
    "  uint32_t pid;\n  std::vector<std::string> windowIds;",
  );
  extendOnce(
    path.join(source, "src", "audio_capture_addon.cc"),
    '      process.Set("pid", Napi::Number::New(env, p.pid));',
    [
      '      process.Set("pid", Napi::Number::New(env, p.pid));',
      "      Napi::Array windows = Napi::Array::New(env, p.windowIds.size());",
      "      for (size_t j = 0; j < p.windowIds.size(); j++) {",
      "        windows.Set(j, Napi::String::New(env, p.windowIds[j]));",
      "      }",
      '      process.Set("windowIds", windows);',
    ].join("\n"),
  );
  const managerFile = path.join(source, "src", "win", "process_manager.cpp");
  const manager = readFileSync(managerFile, "utf8");
  const signature = "std::vector<ProcessInfo> GetProcessList() {";
  if (manager.split(signature).length !== 2) throw new Error("The pinned app listing implementation has changed");
  const extension = extensionSource();
  writeFileSync(path.join(source, "src", "win", "process_list.cpp"), extension);
  writeFileSync(
    managerFile,
    `${manager.replace(signature, "std::vector<ProcessInfo> GetAudioSessionProcessList() {")}\n#include "process_list.cpp"\n`,
  );
  return {
    id: LIST_EXTENSION_ID,
    file: LIST_EXTENSION,
    sha256: createHash("sha256").update(extension).digest("hex"),
  };
}

/**
 * Stop before downloading anything if the Visual Studio C++ tools that
 * node-gyp compiles with are missing, and say how to get them. They are found
 * the way node-gyp finds them: through the Visual Studio Installer's vswhere,
 * or already set up in a Developer Command Prompt.
 */
function checkBuildTools() {
  const programFiles = process.env["ProgramFiles(x86)"];
  if (process.env.VCINSTALLDIR || !programFiles) return;
  const vswhere = path.join(programFiles, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  let found = "";
  try {
    found = execFileSync(
      vswhere,
      [
        "-nologo",
        "-latest",
        "-products",
        "*",
        "-requires",
        "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
        "-property",
        "installationPath",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    // no Visual Studio Installer, so no Visual Studio
  }
  if (found) return;
  throw new Error(
    [
      "The Visual Studio C++ build tools are not installed, and they are what compiles the module.",
      "Install them (a few GB; Windows asks for administrator approval), then run this again. From a terminal:",
      "",
      '  winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"',
      "",
      'or download "Build Tools for Visual Studio 2022" from https://visualstudio.microsoft.com/downloads/',
      'and pick the "Desktop development with C++" workload.',
    ].join("\n"),
  );
}

function build() {
  checkBuildTools();
  const electronVersion = require(path.join(electronDir, "node_modules", "electron", "package.json")).version;
  const work = mkdtempSync(path.join(os.tmpdir(), "refract-app-audio-"));
  try {
    // the published archive, refused unless it is the one pinned
    npm(["pack", `${PACKAGE}@${VERSION}`, "--silent"], work);
    const archive = readdirSync(work).find((name) => name.endsWith(".tgz"));
    if (!archive) throw new Error("npm pack did not produce an archive");
    const integrity = `sha512-${sha("sha512", path.join(work, archive), "base64")}`;
    if (integrity !== INTEGRITY) throw new Error(`${archive} is not the pinned ${PACKAGE}@${VERSION} (${integrity})`);
    run("tar", ["-xzf", archive], work);
    const source = path.join(work, "package");
    const appListing = extendAppListing(source);

    // what it builds with, and nothing else: its own package.json would bring
    // its development tools, and no install script runs
    writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "app-audio-build", private: true }));
    npm(
      [
        "install",
        "--ignore-scripts",
        "--no-save",
        "--no-package-lock",
        "--no-audit",
        "--no-fund",
        `node-addon-api@${NODE_ADDON_API}`,
        `node-gyp@${NODE_GYP}`,
      ],
      source,
    );
    run(
      process.execPath,
      [
        path.join(source, "node_modules", "node-gyp", "bin", "node-gyp.js"),
        "rebuild",
        "--release",
        "--arch=x64",
        `--target=${electronVersion}`,
        "--dist-url=https://electronjs.org/headers",
      ],
      source,
    );

    mkdirSync(outDir, { recursive: true });
    const built = path.join(outDir, ADDON_FILE);
    copyFileSync(path.join(source, "build", "Release", ADDON_FILE), built);
    // both are MIT licensed, and the module carries code from each
    copyFileSync(path.join(source, "LICENSE"), path.join(outDir, `LICENSE.${PACKAGE}.txt`));
    copyFileSync(
      path.join(source, "node_modules", "node-addon-api", "LICENSE.md"),
      path.join(outDir, "LICENSE.node-addon-api.txt"),
    );
    const manifest = {
      package: PACKAGE,
      version: VERSION,
      integrity: INTEGRITY,
      nodeAddonApi: NODE_ADDON_API,
      nodeGyp: NODE_GYP,
      electron: electronVersion,
      arch: "x64",
      file: ADDON_FILE,
      sha256: sha("sha256", built, "hex"),
      appListing,
    };
    writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`\nbuilt ${path.relative(electronDir, built)} (sha256 ${manifest.sha256})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Load the module the way the app does, list the apps the share picker would
 * offer, and optionally capture a moment of each in turn. The list comes first: after a
 * capture the module cannot list again in the same process (AppAudioHost in appAudio.ts).
 */
async function check() {
  const { checkedApps, listedApps } = await import(
    pathToFileURL(path.join(electronDir, "dist", "main", "appAudio.js")).href
  );
  const { AudioCaptureAddon } = require(path.join(outDir, ADDON_FILE));
  const capture = new AudioCaptureAddon();
  const processes = capture.getProcessList();
  if (processes.some((process) => !Array.isArray(process.windowIds))) {
    throw new Error("The native module does not expose window identities; rebuild it before sharing app audio");
  }
  const apps = checkedApps(listedApps(processes), new Set([process.pid]));
  if (!apps.length) {
    console.log("\nno running apps could be listed: open an app window and run the check again");
    return;
  }
  if (process.argv.includes("--list-only")) {
    console.log(`\nthe share picker would offer ${apps.length} running app(s); no sound was captured`);
    return;
  }
  console.log(`\nthe share picker would offer ${apps.length} app(s); a moment of each:`);
  for (const app of apps) {
    let blocks = 0;
    let peak = 0;
    let format = "";
    const started = capture.startCapture(app.pid, ({ buffer, channels, sampleRate }) => {
      blocks++;
      format = `${channels} channel(s) at ${sampleRate} Hz`;
      for (const sample of buffer) peak = Math.max(peak, Math.abs(sample));
    });
    if (!started) {
      console.log(`  ${app.name}: could not be captured`);
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_SECONDS * 1000));
    capture.stopCapture();
    const heard = peak > 0 ? `peak ${peak.toFixed(3)}` : "silent (was it playing?)";
    console.log(`  ${app.name}: ${blocks} block(s), ${format || "no sound"}, ${heard}`);
  }
}

if (process.platform !== "win32" || process.arch !== "x64") {
  console.error("the app audio module is built on 64-bit Windows");
  process.exit(1);
}
try {
  if (!process.argv.includes("--check")) build();
  await check();
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
