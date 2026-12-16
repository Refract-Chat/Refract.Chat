# Refract.Chat desktop app

The Electron desktop app: a shell around the web app (`../frontend`) that adds what a browser can't, such as sharing an app's sound, global hotkeys, tray badges and local control. The page reaches native features only through the preload bridge, `src/preload/preload.js`, typed in `frontend/src/electron.d.ts`. A packaged app serves the web app's build from its own origin, `refract://app`.

The source is in `src/`, by process: `main/` (the main process, from `main.ts`), `preload/`, `utility/` (the sound-capture processes) and `shared/` (identifiers the frontend uses too). `assets/` holds the icons and `native/` the sound modules.

## Setup

On NixOS, the repository's root flake builds a standalone client: see [Nix package](../website/src/docs/internals/desktop.md#nix-package) for installation, caching and Wayland requirements.

Build the SDK and install the frontend first (see [Getting started](../website/src/docs/develop/getting-started.md)), then:

```sh
yarn install
yarn --cwd ../frontend start   # the web app's dev server, in another terminal
yarn start                     # build the main process and preload, then open Electron against it
```

## Commands

| Command                                          | What it does                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `yarn start`                                     | Builds, then runs against the Vite dev server                                               |
| `yarn build`                                     | Compiles `src/` to `dist/` and generates the sandboxed `dist/preload/preload.cjs`           |
| `yarn package`                                   | Builds the web app and packages it for this platform into `release/` (an AppImage on Linux) |
| `yarn build:linux`, `build:win`, `build:all`     | A Linux AppImage; a Windows NSIS installer and portable `.exe`; both                        |
| `yarn test:app`                                  | Packages, then runs the AppImage                                                            |
| `yarn test`                                      | `src/security.test.ts`: the shell's security boundaries                                     |
| `yarn check:ts`, `yarn ready`                    | Type check; format, type check and test                                                     |
| `yarn build:app-audio`, `yarn build:linux-audio` | Rebuild or fetch the native sound modules (below)                                           |
| `yarn test:screen-colors`                        | Windows HDR capture check, on an HDR display                                                |

A local build is unsigned and versioned `1.0.0`, and runs from anywhere: `./release/Refract.Chat-*.AppImage`. CI signs and publishes release builds ([Desktop releases](../website/src/docs/develop/desktop-releases.md)).

## Things to know

- **The main process, the preload and the native modules aren't the web app.** A change to any of them needs the desktop app rebuilt and restarted; reloading the page isn't enough.
- `src/shared/desktopProtocol.ts` defines desktop IPC channels and app-audio identifiers shared with the frontend.
  The build injects the preload's identifiers into a standalone file because sandboxed preloads cannot import local modules.
  Use `yarn build` when changing these identifiers or the preload so development and packaged apps use the same bridge.
- Keep the positive `package.json` entry in `win.files`. With only negative patterns, electron-builder adds an implicit `**/*` matcher on Windows. Building to a custom output directory can then package earlier executables from `release/` inside the new app archive.

### Native modules

**Windows app sound.** The native capture module is pinned to `process-audio-capture@1.0.14`.
`native/source/process_list.cpp` extends its app discovery with Windows window
enumeration and resolves helper processes to their app's process root. Capture
itself uses the upstream implementation. The binary and the extension's source
hash are recorded in `native/win32-x64/manifest.json`.

After changing the extension, rebuild on 64-bit Windows with the Visual Studio
C++ build tools and Python installed:

```bash
yarn build:app-audio --list-only
yarn test
```

`--list-only` validates the listing without capturing sound. Omit it to also
capture a short sample from each offered app. Commit the rebuilt native module
and manifest with source changes; Windows packages built on Linux use that
committed module.

**Linux sound.** The module is the prebuilt N-API binary published as `@vencord/venmic@7.2.3`
(MPL-2.0), pinned by archive hash, with its hash and source link in
`native/linux-x64/manifest.json`. To fetch it again, or to check it lists apps
on this machine:

```bash
yarn build:linux-audio           # fetch, then check
yarn build:linux-audio --check   # check only
```

**Hotkeys** use `uiohook-napi`, rebuilt with the app.

## Docs

- [Desktop app](../website/src/docs/internals/desktop.md): how its features work
- [Desktop releases](../website/src/docs/develop/desktop-releases.md): signing, update feeds and build channels
- [Local control protocol](../website/src/docs/extend/local-control.md): the contract with the Stream Deck plugin
