# Desktop app

How the desktop app's features work. Building and running it is in the [electron README](https://github.com/Refract-Chat/Refract.Chat/blob/main/electron/README.md), and signing, updates and channels in [Desktop releases](../develop/desktop-releases.md). Source files named here are in `electron/src/main/` and other files in `electron/`, unless the path says otherwise.

Most of these features live in the main process and the preload: a change to them needs the desktop app rebuilt and restarted, not only the web frontend. The page checks what the running build offers through `electronAPI.has…()` before using it, so a newer page in an older desktop build leaves out what the build lacks.

## Nix package

The root flake builds the client for `x86_64-linux`, including the SDK and frontend; no backend or development server is needed. Enable Nix's `nix-command` and `flakes` features, then from the repository root:

```sh
nix run .
nix build . # result/bin/refract-chat
nix flake check
```

For a flake-based NixOS configuration, add `inputs.refract-chat.url = "github:Refract-Chat/Refract.Chat";` to its flake and include the package in a module that receives `inputs`:

```nix
{ inputs, pkgs, ... }:
{
  environment.systemPackages = [
    inputs.refract-chat.packages.${pkgs.stdenv.hostPlatform.system}.default
  ];
}
```

Pass `inputs` to modules through `specialArgs = { inherit inputs; };`. The package uses Electron 45 from the pinned nixpkgs. Nix manages updates; the app's automatic updater is disabled.

**Caching:** the flake uses the machine's configured binary caches, including the default `cache.nixos.org`; it adds no cache keys or substituters. Electron is a packaged runtime, not a local Chromium build. Each package's Yarn downloads have a separate, fixed-output cache keyed by its lockfile. SDK and frontend builds are separate derivations with scoped sources, so unrelated backend or documentation changes do not rebuild the client. Without a shared cache for Refract.Chat itself, its first build is local; later builds reuse unchanged store outputs until garbage-collected.

Run `nix flake update nixpkgs` to update the toolchain lock. After changing a Yarn lockfile, set the corresponding `sdkCache`, `frontendCache` or `electronCache` hash in `nix/package.nix` to `lib.fakeHash`, build, and replace it with the reported `got: sha256-…` value. The frontend's relative SDK dependency is normalised only inside the Nix build; the repository manifests stay unchanged.

**Wayland:** screen sharing needs PipeWire and a running `xdg-desktop-portal` with the backend for the desktop/compositor. The package includes and patches the existing venmic and hotkey native binaries. Global hotkeys use an X11 hook, so they are not guaranteed outside XWayland applications; focused-window bindings still work.

## Where the page loads from

A packaged or built app serves the frontend's build from its own scheme, `refract://app/index.html` (`appOrigin.ts`, served by `main.ts`), rather than from `file://`, which has no origin an activity's frame could answer. `refract://app` is a secure context, is never shown in a frame, and frames in it never navigate to `refract:`, `file:` or another local scheme. The backend allows it alongside `CORS_ORIGIN_VALUE` for the API and Socket.IO. Development loads the Vite dev server.

## Signing in with a provider

Provider sign-in (Google and the other OAuth methods) opens in the system browser, so the user's existing browser session can be used, and the login window waits for the browser to report back through the server. It needs no protocol handler. See the login handoff in [sessions](sessions.md).

## Updates

Installed apps update themselves with `electron-updater` from this repository's GitHub releases (`build.publish` in `package.json`); stable is the latest release, never a prerelease. They check at start and every four hours, download in the background, and install on quit or from "Restart to update" (title bar, tray, and Settings → Desktop App). The page follows it over the `update:*` IPC channels, wrapped by `frontend/src/hooks/useAppUpdate.ts`.

- Only the NSIS install (Windows) and the AppImage (Linux) update; the portable exe, unpacked builds and dev runs don't. `REFRACT_DISABLE_AUTO_UPDATE=1` turns it off for an install managed some other way.
- **Settings → Desktop App → Enable Build Selection** switches channel and checks straight away. It offers stable and each channel with a prerelease, from GitHub's list of releases (`RELEASES_URL` in `autoUpdate.ts`). The choice is kept in `desktop-settings.json` (`buildSelection`, `updateChannel`); until it's made, an install follows its own build's channel. Moving to another channel may install an older version, allowed only until a build of the chosen channel runs (`updaterOptions` in `autoUpdate.ts`).

## Window, tray and startup

- **Tray menu** (`trayMenu.ts`): the running version, live unread and mention counts, show or hide the window, **Window** (Always on top, Full screen, Reset zoom) and update progress.
- **Close To Tray** (Settings → Desktop App, off by default): closing the window hides it instead of quitting. The tray icon, the dock icon on macOS or launching the app again brings it back (the app holds a single-instance lock). **Quit**, **Restart to update** and a system shutdown still quit.
- **Open On Startup** starts the app in the background at sign-in (`launchAtLogin.ts`). A portable Windows build or an AppImage is registered by the file the user has, not the temporary copy it runs from.
- **Turn Off GPU Compositing** fixes video that stays black on some Linux graphics drivers, at the cost of more CPU; it needs a restart.
- **Pop-out windows** (`popOut.ts`): a call's camera, screen share or activity in a small window of its own that can stay on top. The page opens it and draws into it; only a window the page named in advance may open.

These settings belong to this computer, not the account: the main process keeps them in `desktop-settings.json` in the app's user data folder (`desktopSettings.ts`), so they apply before the page loads and never sync.

## Hotkeys and push to talk

**Settings → Typing & Input → Hotkeys** binds a key, a combination or a spare mouse button to each call control: mute, deafen, camera, start and end stream, and disconnect, as well as push to talk and push to mute. None is set by default. They work from anywhere on the computer, not only while the app is in front.

A web page only sees keys while it has focus, so the main process listens to the operating system through `uiohook-napi`, and only while something is bound (`pushToTalk.ts`, `hotkeys.ts`). It tells the page only that the held key went down or up (`ptt:state`), or which control a hotkey asked for (`hotkeys:pressed`); no key ever leaves the main process. While the window has the keyboard the page handles the press itself, so it never runs twice.

The page sets its bindings with `setPushToTalkBinding` and `setHotkeys`, accepted only from the trusted application frame, and is told which controls are being listened for. The settings tab uses that to say what works only while the window is focused: everything, where the system refuses the hook (macOS until the app is allowed under Privacy & Security → Accessibility), or a control bound to a key the hook cannot watch, such as a media key.

## Badges, flashing and notifications

The page sends the unread and mention counts (`setBadgeCounts`), and asks for attention when a message notification or incoming call arrives in the background (`flashWindow`). Only the two numbers cross; `attention.ts` draws every badge itself.

| Platform | Badge                                                         | Flash                   |
| -------- | ------------------------------------------------------------- | ----------------------- |
| Windows  | Taskbar overlay with the mention count (up to "9+"), or a dot | Flashes the button      |
| macOS    | Dock badge with the mention count, or "•"                     | Bounces the dock icon   |
| Linux    | The mention count, where the launcher supports it (Unity)     | Marks the window urgent |
| Tray     | A dot in the icon's corner, counts in the tooltip             | Seven blinks            |

They follow **Enable Unread Message Badge** and **Flash For Notifications** (Settings → Notifications); muted people and channels raise neither.

Clicking a notification restores and focuses the window (`focusWindow`), then opens its conversation. On Windows the main process shows notifications itself (`desktopNotifications.ts`): Electron drops a page's `Notification` once its toast moves to the notification centre, and Windows sends a later click only to a notification the app still holds. It holds at most 50, until each is clicked, dismissed, replaced or closed. Other platforms use the page's own `Notification`.

## Sharing sound

**Windows:** with **Share system audio** on, the picker defaults to **Automatic (follow shared source)**: a window shares its owning app's sound, matched by window handle and process, and a whole screen shares system audio. The **Sound** menu also offers **No sound**, **Whole system** and **Running apps**. A browser shares its whole process tree, tabs included. The capture is a native module, `process-audio-capture` with an extension of Refract's.

**Linux (PipeWire):** the picker offers **Whole system** and the apps playing sound. `electron/src/utility/linuxAudioWorker.ts` runs [venmic](https://github.com/Vencord/venmic) in a utility process, linking the chosen streams into a virtual microphone, `vencord-screen-share`, which the page opens for the share's sound. **Whole system** leaves out this app's own processes, so the call never hears itself. Apps are listed only while they have sound open, and windows aren't matched to apps, so a window's **Automatic** sound is none. On Wayland the system's portal picks the source.

How to rebuild both native modules is in the electron README. Screen sharing on an HDR display is in [Windows HDR screen sharing](features/hdr-screen-sharing.md).

## Local control

**Settings → Desktop App → Stream Deck Control** (off by default) lets other programs on the same computer do what the call bar does (mute, deafen, camera, streams, the soundboard, disconnect), join a voice channel, hold push to talk or push to mute, switch the input mode and open the newest unread conversation, and see who is in the call and who is talking. It was made for the RefractDeck Stream Deck plugin; the contract is the [local control protocol](../extend/local-control.md).

While it is on, the main process listens for WebSockets on `127.0.0.1` at a port the system picks, and writes the port, a token made for this start and its process id to `local-control.json` in the app's profile folder (`%APPDATA%\@refract-chat\electron` on Windows, `~/.config/@refract-chat/electron` on Linux). Being able to read the file is the authorisation. Switching it off or quitting closes every client with `1001` and removes the file.

- **No browser can use it.** A request with an `Origin` header is refused before the upgrade. A client must present the token within five seconds; it is compared in constant time and never logged.
- **Limits:** eight clients at once, 64 KiB a message, and a ping every 15 seconds.
- **The main process owns the socket** (`localControl.ts`, `localControlHost.ts`). It checks each command before the page hears of it, answers what it can itself (`unknown_action`, `invalid_request`, `not_ready`, `timeout` after five seconds), and rebuilds everything the page reports, clipped to the protocol's limits, before a client sees it.
- **The page does the work** with the app's own controls (`LocalControlBridge`, `LocalControlRunner`), and reports only what the protocol names: two unread counts, never a message; the voice channels and sounds; and the people in this user's own call, each with an id, name, picture shape and picture. Pictures are made in the page (`lib/avatarStill.ts`): the avatar's still, drawn at 96 pixels and cut to its shape, as a PNG `data:` URL. The main process fetches nothing, and a client is never sent a link.
- **Holds are kept per connection** by the main process, so a client that disconnects with a key down lets go of it.
- **Off means off:** the page reports nothing, makes no pictures and doesn't load that code.

To check a build against the protocol, switch the setting on and run the plugin's `node tools/check-refract.mjs`, signed out, signed in, and in a call.
