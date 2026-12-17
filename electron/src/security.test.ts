import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { trayMenu, type TrayMenuState, type TrayMenuActions } from "./main/trayMenu.js";

test("tray menu follows window availability, activity and update lifecycle", () => {
  const calls: string[] = [];
  const actions: TrayMenuActions = {
    open: () => calls.push("open"),
    hide: () => calls.push("hide"),
    alwaysOnTop: () => {},
    fullScreen: () => {},
    resetZoom: () => {},
    checkUpdates: () => calls.push("check"),
    installUpdate: () => calls.push("install"),
    quit: () => calls.push("quit"),
  };
  const state: TrayMenuState = {
    version: "1.0.0",
    counts: { unread: 4, mentions: 1 },
    hasWindow: false,
    visible: false,
    alwaysOnTop: false,
    fullScreen: false,
    update: { state: "unsupported" },
  };
  let menu = trayMenu(state, actions);
  assert.equal(menu[1].label, "4 unread · 1 mention");
  assert.equal(menu.find((item) => item.label === "Hide to tray")?.enabled, false);
  assert.equal(menu.find((item) => item.label === "Window")?.enabled, false);
  assert.equal(menu.find((item) => item.label === "Automatic updates unavailable")?.enabled, false);
  for (const update of [{ state: "checking" }, { state: "downloading", version: "2.0.0", percent: 42.8 }] as const) {
    menu = trayMenu({ ...state, update }, actions);
    assert.equal(menu[7].enabled, false);
    assert.equal(menu[7].click, undefined);
  }
  menu = trayMenu(
    {
      ...state,
      hasWindow: true,
      visible: true,
      counts: { unread: 0, mentions: 0 },
      update: { state: "ready", version: "2.0.0" },
    },
    actions,
  );
  assert.equal(menu[1].label, "All caught up");
  assert.equal(menu[4].enabled, true);
  assert.equal(menu[7].click, actions.installUpdate);
  menu = trayMenu({ ...state, update: { state: "error", message: "offline" } }, actions);
  assert.equal(menu[7].label, "Retry update check");
  assert.equal(menu[7].click, actions.checkUpdates);
  assert.equal(menu[9].click, actions.quit);
});
import path from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { inflateSync } from "node:zlib";
import WebSocket, { type ClientOptions } from "ws";
import {
  APP_ENTRY_URL,
  APP_RESPONSE_HEADERS,
  APP_SCHEME_PRIVILEGES,
  appFilePath,
  externalWebUrl,
  frameMayLoad,
  isTrustedRendererUrl,
} from "./main/appOrigin.js";
import { APP_AUDIO_PORT_MESSAGE, DATE_FORMAT_ARG, DESKTOP_IPC } from "./shared/desktopProtocol.js";
import {
  dateFormatArgument,
  posixTimeLocale,
  readSystemDateFormat,
  registryValue,
  windowsHourCycle,
} from "./main/systemDateFormat.js";
import { hookKeyName, hookMouseButton, hookTarget, pageHearsKeys, PushToTalkTracker } from "./main/pushToTalk.js";
import {
  controlPopOut,
  isAllowedPopOut,
  isPopOutAction,
  POP_OUT_ALLOWANCE_MS,
  popOutMayNavigate,
  popOutMenu,
  popOutWindowOptions,
  PopOutAllowance,
  setStayOnTop,
} from "./main/popOut.js";
import { hookModifiers, hotkeyTargets, HotkeyTracker, MAX_HOTKEYS, modifierMask } from "./main/hotkeys.js";
import {
  SHARE_ASKED_MS,
  ScreenPickRequests,
  ShareAllowance,
  configureScreenCapture,
  sourceKind,
  systemAudioDevice,
  type OfferedAudio,
} from "./main/screenPicker.js";
import {
  APP_CHOICE_TTL_MS,
  AppAudioChoice,
  checkedApps,
  iconDataUrl,
  listedApps,
  MAX_APP_NAME_LENGTH,
  MAX_APPS,
  MAX_ICON_BYTES,
  offerApps,
  pipewireApps,
  sourceAudioApp,
} from "./main/appAudio.js";

import {
  autoUpdateTarget,
  canCheckForUpdate,
  canSwitchChannel,
  effectiveChannel,
  nextUpdateStatus,
  parseReleaseList,
  RELEASES_URL,
  STABLE_CHANNEL,
  updaterOptions,
  versionChannel,
  type AppUpdateStatus,
} from "./main/autoUpdate.js";

import { DesktopNotifications, parseNotificationRequest, type ShownNotification } from "./main/desktopNotifications.js";
import { focusWindow, OPAQUE_WINDOW_BACKGROUND, setWindowGlass, windowGlassMaterial } from "./main/window.js";
import {
  DEFAULT_DESKTOP_SETTINGS,
  DesktopSettingsStore,
  parseDesktopSettings,
  shouldHideOnClose,
} from "./main/desktopSettings.js";
import {
  AUTOSTART_ARG,
  desktopExecArgument,
  LaunchAtLogin,
  launchAtLoginExecutable,
  linuxAutostartEnabled,
  linuxAutostartEntry,
  linuxAutostartFile,
} from "./main/launchAtLogin.js";
import {
  badgeDescription,
  badgeLabel,
  drawBadge,
  drawTrayBadge,
  parseBadgeCounts,
  TRAY_BLINKS,
  TrayBlinker,
} from "./main/attention.js";

import {
  allowedHolds,
  checkChannels,
  checkHello,
  checkPageResult,
  checkPeople,
  checkSounds,
  checkState,
  createToken,
  discoveryFileContents,
  discoveryFilePath,
  holdKind,
  HoldTracker,
  LOCAL_CONTROL_VERSION,
  MAX_CHANNELS_PER_SERVER,
  MAX_CLIENTS,
  MAX_EMOJI_LENGTH,
  MAX_MESSAGE_BYTES,
  MAX_AVATAR_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PEOPLE,
  MAX_PERSON_ID_LENGTH,
  MAX_RESULT_MESSAGE_LENGTH,
  MAX_SERVERS,
  MAX_SOUNDS_PER_SERVER,
  ownsDiscoveryFile,
  parseCommand,
  readyMessage,
  refusePress,
  resultMessage,
  SIGNED_OUT_STATE,
  TOKEN_PATTERN,
  tokenMatches,
} from "./main/localControl.js";
import { LocalControlHost } from "./main/localControlHost.js";

const NO_AUDIO: OfferedAudio = { system: false, appIds: [] };

test("renderer trust checks the dev server's parsed origin in development", () => {
  assert.equal(isTrustedRendererUrl("http://localhost:3001/channel/1", true), true);
  for (const url of [
    "http://localhost:3001.evil.test",
    "http://localhost:3002",
    "http://localhost:3001@evil.test",
    "http://user@localhost:3001",
    "data:text/html,test",
  ]) {
    assert.equal(isTrustedRendererUrl(url, true), false);
  }
});

test("external links allow only HTTP(S) without embedded credentials", () => {
  assert.equal(externalWebUrl("https://example.test/page"), "https://example.test/page");
  for (const url of [
    "file:///secret",
    "javascript:alert(1)",
    "data:text/html,test",
    "https://user:pass@example.test",
    "not a URL",
  ])
    assert.equal(externalWebUrl(url), null);
});

test("development renderer trust rejects inherited-origin pages and lookalike origins", () => {
  for (const url of [
    "blob:http://localhost:3001/a-document",
    "filesystem:http://localhost:3001/temporary/index.html",
    "https://localhost:3001/channel/1",
    "http://127.0.0.1:3001/channel/1",
    "http://localhost.evil.test:3001/channel/1",
    "http://localhost:3001.evil.test/channel/1",
    "http://localhost:3001@evil.test/channel/1",
    "http://user:password@localhost:3001/channel/1",
    "about:blank",
    "not a URL",
    pathToFileURL(path.resolve("frontend/dist/index.html")).href,
    APP_ENTRY_URL,
  ]) {
    assert.equal(isTrustedRendererUrl(url, true), false, url);
  }
  assert.equal(isTrustedRendererUrl("http://LOCALHOST:3001/channel/1?query=hello#message-7", true), true);
});

test("packaged trust is only the entry page on refract://app, never a file or the network", () => {
  assert.equal(isTrustedRendererUrl(`${APP_ENTRY_URL}#/channel/1`, false), true);
  assert.equal(isTrustedRendererUrl(`${APP_ENTRY_URL}?mode=chat#/channel/1`, false), true);
  for (const url of [
    "refract://app/",
    "refract://app/other.html",
    "refract://app/assets/index.js",
    "refract://app/%69ndex.html",
    "refract://app:1/index.html",
    "refract://evil/index.html",
    "refract://app.evil.test/index.html",
    "refract://user@app/index.html",
    "refract:/index.html",
    "https://app/index.html",
    "blob:refract://app/a-document",
    "http://localhost:3001",
    "https://example.test/index.html",
    "about:blank",
    "file:///%",
    "data:text/html,<html></html>",
    pathToFileURL(path.resolve("frontend/dist/index.html")).href,
  ]) {
    assert.equal(isTrustedRendererUrl(url, false), false, url);
  }
});

test("the app's scheme serves only files inside the frontend's build, and never into a frame", () => {
  const root = path.resolve("frontend/dist");
  assert.equal(appFilePath(APP_ENTRY_URL, root), path.join(root, "index.html"));
  assert.equal(appFilePath("refract://app/", root), path.join(root, "index.html"));
  assert.equal(appFilePath("refract://app/assets/index-abc.js?v=1#x", root), path.join(root, "assets", "index-abc.js"));
  assert.equal(appFilePath("refract://app/brand/a%20b.png", root), path.join(root, "brand", "a b.png"));
  // the URL parser already resolves dot segments, encoded or not, within the build
  assert.equal(appFilePath("refract://app/%2e%2e/main.js", root), path.join(root, "main.js"));
  for (const url of [
    "refract://app/assets%2f..%2f..%2fmain.js",
    "refract://app/..%5cmain.js",
    "refract://app/%00index.html",
    "refract://app/%E0%A4%A",
    ...(process.platform === "win32" ? ["refract://app/C:%2fWindows%2fwin.ini"] : []),
    "refract://other/index.html",
    "refract://user:password@app/index.html",
    "file:///etc/passwd",
    "not a URL",
  ]) {
    assert.equal(appFilePath(url, root), null, url);
  }

  // an activity in a frame of the app's could otherwise frame the app, signed in
  assert.equal(APP_RESPONSE_HEADERS["X-Frame-Options"], "DENY");
  assert.equal(APP_RESPONSE_HEADERS["Content-Security-Policy"], "frame-ancestors 'none'");
  // a secure context (the microphone, notifications) with a real origin
  assert.equal(APP_SCHEME_PRIVILEGES.standard, true);
  assert.equal(APP_SCHEME_PRIVILEGES.secure, true);
});

test("a frame in the page goes to web pages and what they make, never the app or a local file", () => {
  for (const url of [
    "https://celzor.github.io/refract-tack-toe/",
    "http://localhost:5173/",
    "about:blank",
    "about:srcdoc",
    "data:text/html,<p>a page's own frame</p>",
    "blob:https://celzor.github.io/0a1b2c",
  ]) {
    assert.equal(frameMayLoad(url), true, url);
  }
  for (const url of [
    APP_ENTRY_URL,
    "blob:refract://app/0a1b2c",
    "blob:file:///0a1b2c",
    "file:///C:/Windows/win.ini",
    "javascript:alert(1)",
    "chrome://settings",
    "devtools://devtools/bundled/inspector.html",
    "not a URL",
  ]) {
    assert.equal(frameMayLoad(url), false, url);
  }
});

test("external URL normalization retains safe links without accepting executable or credentialed schemes", () => {
  assert.equal(externalWebUrl("HTTPS://EXAMPLE.TEST:443/a%20b?x=1#part"), "https://example.test/a%20b?x=1#part");
  assert.equal(externalWebUrl("http://example.test:8080/chat"), "http://example.test:8080/chat");
  for (const url of [
    "blob:https://example.test/record",
    "mailto:someone@example.test",
    "ftp://example.test/file",
    "//example.test/path",
    "/relative/path",
    "https://%75ser@example.test/",
    "https://:password@example.test/",
    "http://[invalid-ipv6]/",
    " javascript:alert(1)",
  ]) {
    assert.equal(externalWebUrl(url), null, url);
  }
});

test("preload exposes only narrow window controls without exposing IPC or Node access", async () => {
  // Exercise the same standalone artifact both development and packaged windows load.
  const source = await readFile(new URL("./preload/preload.cjs", import.meta.url), "utf8");
  const sent: unknown[][] = [];
  const invoked: unknown[][] = [];
  const listeners = new Map<string, (event: unknown, value: unknown) => void>();
  let exposedName: string | undefined;
  let exposed: Record<string, any> | undefined;
  const posted: unknown[][] = [];
  runInNewContext(source, {
    window: { postMessage: (...args: unknown[]) => posted.push(args) },
    require(name: string) {
      assert.equal(name, "electron");
      return {
        contextBridge: {
          exposeInMainWorld(name: string, api: Record<string, any>) {
            exposedName = name;
            exposed = api;
          },
        },
        ipcRenderer: {
          send: (...args: unknown[]) => sent.push(args),
          invoke: async (...args: unknown[]) => invoked.push(args),
          on: (channel: string, listener: any) => listeners.set(channel, listener),
          removeListener: (channel: string, listener: any) => {
            if (listeners.get(channel) === listener) listeners.delete(channel);
          },
        },
      };
    },
    process: { platform: "test-platform" },
  });
  assert.equal(exposedName, "electronAPI");
  assert.ok(exposed);
  assert.deepEqual(Object.keys(exposed).sort(), [
    "allowPopOut",
    "answerLocalControl",
    "checkForUpdates",
    "chooseScreenShareSource",
    "closeWindow",
    "controlPopOut",
    "dateFormat",
    "flashWindow",
    "focusWindow",
    "getCloseToTray",
    "getDisableGpuCompositing",
    "getLaunchAtLogin",
    "getLocalControl",
    "getSystemIdleSeconds",
    "getUpdateChannels",
    "getUpdateStatus",
    "installUpdate",
    "isElectron",
    "localControlReports",
    "maximizeWindow",
    "minimizeWindow",
    "onAppAudioEnded",
    "onHotkey",
    "onLocalControl",
    "onLocalControlCommand",
    "onLocalControlHolds",
    "onPushToTalk",
    "onScreenSharePick",
    "onUpdateStatus",
    "pasteClipboard",
    "platform",
    "reportLocalControl",
    "setBadgeCounts",
    "setCloseToTray",
    "setDisableGpuCompositing",
    "setHotkeys",
    "setLaunchAtLogin",
    "setLocalControl",
    "setPushToTalkBinding",
    "setUpdateChannel",
    "setWindowGlass",
    "setWindowTitle",
    "startAppAudio",
    "stopAppAudio",
  ]);
  assert.equal(exposed.platform, "test-platform");
  // started without the system's date format: the page formats as a browser would
  assert.equal(exposed.dateFormat, null);
  assert.equal(exposed.isElectron, true);
  exposed.focusWindow("ignored");
  exposed.minimizeWindow();
  exposed.maximizeWindow();
  exposed.closeWindow();
  exposed.setWindowTitle("A chat title");
  assert.deepEqual(sent, [
    ["window:focus"],
    ["window:minimize"],
    ["window:maximize"],
    ["window:close"],
    ["window:set-title", "A chat title"],
  ]);

  // push to talk: the binding goes to the main process; presses come back as a
  // plain boolean, never the IPC event, and the subscription can be undone
  exposed.setPushToTalkBinding({ kind: "key", code: "KeyV" });
  assert.deepEqual(invoked, [["ptt:set-binding", { kind: "key", code: "KeyV" }]]);
  const presses: unknown[] = [];
  const stop = exposed.onPushToTalk((...args: unknown[]) => presses.push(args));
  listeners.get("ptt:state")!({ sender: "ipc internals" }, true);
  listeners.get("ptt:state")!({ sender: "ipc internals" }, "yes");
  assert.deepEqual(presses, [[true], [false]]);
  stop();
  assert.equal(listeners.has("ptt:state"), false);
  assert.equal(typeof exposed.onPushToTalk("not a function"), "function");

  // hotkeys: what is bound goes to the main process as a list, and only the
  // name of the control asked for comes back
  const bound = [{ action: "toggleMute", binding: { kind: "key", code: "KeyM", ctrl: true } }];
  exposed.setHotkeys(bound);
  exposed.setHotkeys("toggleMute");
  assert.equal(
    JSON.stringify(invoked.slice(1)),
    JSON.stringify([
      ["hotkeys:set", bound],
      ["hotkeys:set", []],
    ]),
  );
  const asked: unknown[] = [];
  const stopHotkeys = exposed.onHotkey((...args: unknown[]) => asked.push(args));
  listeners.get("hotkeys:pressed")!({ sender: "ipc internals" }, "toggleMute");
  assert.deepEqual(asked, [["toggleMute"]]);
  stopHotkeys();
  assert.equal(listeners.has("hotkeys:pressed"), false);

  // screen share: the answer is reduced to the three fields the main process checks
  exposed.chooseScreenShareSource(3, "window:12:0", "true");
  // built inside the preload's own context, so compared by value
  assert.equal(
    JSON.stringify(sent[sent.length - 1]),
    JSON.stringify(["screen-share:chosen", { requestId: 3, sourceId: "window:12:0", audio: false }]),
  );
  // an offered app is answered by its id, and nothing else passes as one
  exposed.chooseScreenShareSource(3, "window:12:0", "app:2");
  assert.equal(
    JSON.stringify(sent[sent.length - 1][1]),
    JSON.stringify({ requestId: 3, sourceId: "window:12:0", audio: "app:2" }),
  );
  exposed.chooseScreenShareSource(3, "window:12:0", "app:2; rm");
  assert.equal(
    JSON.stringify(sent[sent.length - 1][1]),
    JSON.stringify({ requestId: 3, sourceId: "window:12:0", audio: false }),
  );
  const requests: unknown[] = [];
  exposed.onScreenSharePick((request: unknown) => requests.push(request));
  listeners.get("screen-share:choose")!({ sender: "ipc internals" }, { requestId: 3, sources: [], audio: false });
  assert.deepEqual(requests, [{ requestId: 3, sources: [], audio: false }]);

  // one app's sound: start and stop carry nothing from the page, the ending is
  // heard without the IPC event, and the sound's port is posted only to the
  // page's own window, under the one message type the page listens for
  exposed.startAppAudio("app:1", 1234);
  assert.deepEqual(invoked[invoked.length - 1], ["app-audio:start"]);
  exposed.stopAppAudio(1234);
  assert.deepEqual(sent[sent.length - 1], ["app-audio:stop"]);
  const endings: unknown[][] = [];
  exposed.onAppAudioEnded((...args: unknown[]) => endings.push(args));
  listeners.get("app-audio:ended")!({ sender: "ipc internals" }, "anything");
  assert.deepEqual(endings, [[undefined]]);
  const port = { name: "port" };
  listeners.get(DESKTOP_IPC.appAudioPort)!({ ports: [port], sender: "ipc internals" }, undefined);
  listeners.get(DESKTOP_IPC.appAudioPort)!({ ports: [], sender: "ipc internals" }, undefined);
  assert.equal(posted.length, 1);
  assert.equal(JSON.stringify(posted[0].slice(0, 2)), JSON.stringify([{ type: APP_AUDIO_PORT_MESSAGE }, "*"]));
  // the list is built in the preload's own context, so its one entry is compared
  const transferred = posted[0][2] as unknown[];
  assert.equal(transferred.length, 1);
  assert.equal(transferred[0], port);

  // updates: nothing from the page is passed on, and the status is heard without the IPC event
  exposed.getUpdateStatus("anything");
  assert.deepEqual(invoked[invoked.length - 1], ["update:get-status"]);
  exposed.checkForUpdates("anything");
  assert.deepEqual(invoked[invoked.length - 1], ["update:check"]);
  exposed.installUpdate("anything");
  assert.deepEqual(sent[sent.length - 1], ["update:install"]);
  const statuses: unknown[][] = [];
  const stopUpdates = exposed.onUpdateStatus((...args: unknown[]) => statuses.push(args));
  const state = { appVersion: "1.2.0", status: { state: "ready", version: "1.3.0" } };
  listeners.get("update:status")!({ sender: "ipc internals" }, state);
  assert.deepEqual(statuses, [[state]]);
  stopUpdates();
  assert.equal(listeners.has("update:status"), false);

  // build selection: listing carries nothing from the page, and a choice is reduced to a boolean and a string
  exposed.getUpdateChannels("anything");
  assert.deepEqual(invoked[invoked.length - 1], ["update:get-channels"]);
  exposed.setUpdateChannel(true, "develop");
  exposed.setUpdateChannel("yes", { id: "develop" });
  assert.equal(
    JSON.stringify(invoked.slice(-2)),
    JSON.stringify([
      ["update:set-channel", { buildSelection: true, channel: "develop" }],
      ["update:set-channel", { buildSelection: false, channel: "" }],
    ]),
  );

  // badges: only two whole, non-negative counts cross; flashing carries nothing
  exposed.setBadgeCounts(12, 3);
  exposed.setBadgeCounts(-4, "7");
  exposed.setBadgeCounts(2.5, Infinity);
  exposed.flashWindow({ times: 1000 });
  assert.equal(
    JSON.stringify(sent.slice(-4)),
    JSON.stringify([
      ["attention:badge", { unread: 12, mentions: 3 }],
      ["attention:badge", { unread: 0, mentions: 0 }],
      ["attention:badge", { unread: 0, mentions: 0 }],
      ["attention:flash"],
    ]),
  );

  // close to tray: reading carries nothing from the page, and only true turns it on
  exposed.getCloseToTray("ignored");
  assert.deepEqual(invoked[invoked.length - 1], ["window:get-close-to-tray"]);
  exposed.setCloseToTray(true);
  exposed.setCloseToTray("yes");
  exposed.setCloseToTray({ closeToTray: true });
  assert.deepEqual(sent.slice(-3), [
    ["window:set-close-to-tray", true],
    ["window:set-close-to-tray", false],
    ["window:set-close-to-tray", false],
  ]);

  // starting at sign-in: the same, through invoke so the page hears what the system kept
  exposed.getLaunchAtLogin("ignored");
  assert.deepEqual(invoked[invoked.length - 1], ["startup:get-launch-at-login"]);
  exposed.setLaunchAtLogin(true);
  exposed.setLaunchAtLogin("yes");
  assert.deepEqual(invoked.slice(-2), [
    ["startup:set-launch-at-login", true],
    ["startup:set-launch-at-login", false],
  ]);

  exposed.setWindowGlass(true);
  exposed.setWindowGlass(false);
  exposed.setWindowGlass("true");
  assert.deepEqual(invoked.slice(-3), [
    ["window:set-glass", true],
    ["window:set-glass", false],
    ["window:set-glass", false],
  ]);

  // local control: the setting crosses as a boolean, a report as one of the four the protocol has,
  // an answer as its checked fields, and what comes back never carries the IPC event
  exposed.getLocalControl("ignored");
  assert.deepEqual(invoked[invoked.length - 1], ["local-control:get"]);
  exposed.setLocalControl(true);
  exposed.setLocalControl("yes");
  assert.deepEqual(invoked.slice(-2), [
    ["local-control:set", true],
    ["local-control:set", false],
  ]);
  const beforeReports = sent.length;
  exposed.reportLocalControl("state", { signedIn: true });
  exposed.reportLocalControl("channels", []);
  exposed.reportLocalControl("sounds", []);
  exposed.reportLocalControl("people", []);
  exposed.reportLocalControl("token", "anything");
  exposed.reportLocalControl({ kind: "state" }, {});
  exposed.reportLocalControl(["people"], []);
  assert.equal(
    JSON.stringify(sent.slice(beforeReports)),
    JSON.stringify([
      ["local-control:report", { kind: "state", value: { signedIn: true } }],
      ["local-control:report", { kind: "channels", value: [] }],
      ["local-control:report", { kind: "sounds", value: [] }],
      ["local-control:report", { kind: "people", value: [] }],
    ]),
  );
  // a page can tell this build takes the people, which an older one would drop; changing its copy changes nothing
  assert.equal(JSON.stringify(exposed.localControlReports), JSON.stringify(["state", "channels", "sounds", "people"]));
  exposed.localControlReports.push("token");
  exposed.reportLocalControl("token", "anything");
  assert.equal(sent.length, beforeReports + 4);
  exposed.answerLocalControl(4, { ok: true, token: "secret" });
  exposed.answerLocalControl(5, { ok: "true", error: "not_in_call", message: 7 });
  exposed.answerLocalControl(6, null);
  assert.equal(
    JSON.stringify(sent.slice(-3)),
    JSON.stringify([
      ["local-control:result", { requestId: 4, ok: true, error: null, message: null }],
      ["local-control:result", { requestId: 5, ok: false, error: "not_in_call", message: null }],
      ["local-control:result", { requestId: 6, ok: false, error: null, message: null }],
    ]),
  );
  const switched: unknown[] = [];
  const stopSwitched = exposed.onLocalControl((...args: unknown[]) => switched.push(args));
  listeners.get("local-control:enabled")!({ sender: "ipc internals" }, true);
  listeners.get("local-control:enabled")!({ sender: "ipc internals" }, "yes");
  assert.deepEqual(switched, [[true], [false]]);
  stopSwitched();
  assert.equal(listeners.has("local-control:enabled"), false);
  const handed: unknown[] = [];
  exposed.onLocalControlCommand((...args: unknown[]) => handed.push(args));
  listeners.get("local-control:command")!(
    { sender: "ipc internals" },
    { requestId: 9, command: { action: "setMute", value: true }, token: "never sent, and not passed on if it were" },
  );
  assert.equal(
    JSON.stringify(handed),
    JSON.stringify([[{ requestId: 9, command: { action: "setMute", value: true } }]]),
  );
  const holding: unknown[] = [];
  exposed.onLocalControlHolds((...args: unknown[]) => holding.push(args));
  listeners.get("local-control:holds")!({ sender: "ipc internals" }, { talk: true, mute: "yes", token: "x" });
  listeners.get("local-control:holds")!({ sender: "ipc internals" }, null);
  assert.equal(
    JSON.stringify(holding),
    JSON.stringify([[{ talk: true, mute: false }], [{ talk: false, mute: false }]]),
  );

  // the composer's paste: only whether it is plain text crosses, and returns nothing
  assert.equal(exposed.pasteClipboard(true), undefined);
  exposed.pasteClipboard(false);
  exposed.pasteClipboard("true");
  exposed.pasteClipboard({ plainText: true });
  assert.deepEqual(sent.slice(-4), [
    ["edit:paste", true],
    ["edit:paste", false],
    ["edit:paste", false],
    ["edit:paste", false],
  ]);

  // a pop-out: only the name the page will open it under crosses, as a string
  exposed.allowPopOut("refract-popout-abcdefghijklmnop");
  exposed.allowPopOut({ name: "refract-popout-abcdefghijklmnop" });
  assert.deepEqual(invoked.slice(-2), [
    ["window:allow-pop-out", "refract-popout-abcdefghijklmnop"],
    ["window:allow-pop-out", ""],
  ]);
  // and its title bar's buttons: the same name, and what to do, as two strings
  exposed.controlPopOut("refract-popout-abcdefghijklmnop", "minimize");
  exposed.controlPopOut({ name: "refract-popout-abcdefghijklmnop" }, ["maximize"]);
  assert.equal(
    JSON.stringify(sent.slice(-2)),
    JSON.stringify([
      ["window:control-pop-out", { name: "refract-popout-abcdefghijklmnop", action: "minimize" }],
      ["window:control-pop-out", { name: "", action: "" }],
    ]),
  );
});

test("a pop-out opens only blank, under a name the page asked for just before, once", () => {
  const name = "refract-popout-0123456789abcdef";
  const allowance = new PopOutAllowance();
  // never asked for: refused, as is any other name or address
  assert.equal(isAllowedPopOut({ url: "about:blank", frameName: name }, allowance, 1_000), false);
  for (const bad of ["", "refract-popout-short", "refract-popout-ABCDEFGHIJKLMNOP", "_blank", 42, null]) {
    assert.equal(allowance.allow(bad, 1_000), false, String(bad));
  }
  assert.equal(allowance.allow(name, 1_000), true);
  assert.equal(isAllowedPopOut({ url: "https://example.com/", frameName: name }, allowance, 1_100), false);
  // the wrong address used the allowance up: the page asks again for each window
  assert.equal(isAllowedPopOut({ url: "about:blank", frameName: name }, allowance, 1_200), false);
  assert.equal(allowance.allow(name, 2_000), true);
  assert.equal(isAllowedPopOut({ url: "about:blank", frameName: name }, allowance, 2_100), true);
  assert.equal(isAllowedPopOut({ url: "about:blank", frameName: name }, allowance, 2_200), false);
  // an allowance not used soon lapses
  assert.equal(allowance.allow(name, 3_000), true);
  assert.equal(
    isAllowedPopOut({ url: "about:blank", frameName: name }, allowance, 3_001 + POP_OUT_ALLOWANCE_MS),
    false,
  );
  // and only so many wait at once
  const many = new PopOutAllowance();
  const names = Array.from({ length: 9 }, (_, index) => `refract-popout-${String(index).padStart(16, "0")}`);
  assert.deepEqual(
    names.map((each) => many.allow(each, 0)),
    [true, true, true, true, true, true, true, true, false],
  );
  assert.equal(many.allow(names[8], POP_OUT_ALLOWANCE_MS + 1), true);
});

test("a pop-out stays blank while its frames go where the app's may, and its menu keeps it on top", () => {
  assert.equal(popOutMayNavigate(true, "about:blank", frameMayLoad), true);
  for (const url of ["https://example.com/", APP_ENTRY_URL, "file:///C:/Windows/win.ini"]) {
    assert.equal(popOutMayNavigate(true, url, frameMayLoad), false, url);
  }
  assert.equal(popOutMayNavigate(false, "https://activity.example/", frameMayLoad), true);
  assert.equal(popOutMayNavigate(false, APP_ENTRY_URL, frameMayLoad), false);
  assert.equal(popOutMayNavigate(false, "file:///C:/Windows/win.ini", frameMayLoad), false);

  const calls: unknown[][] = [];
  const window = {
    isDestroyed: () => false,
    setAlwaysOnTop: (...args: unknown[]) => calls.push(["top", ...args]),
    setVisibleOnAllWorkspaces: (...args: unknown[]) => calls.push(["spaces", ...args]),
  } as unknown as Parameters<typeof setStayOnTop>[0];
  setStayOnTop(window, true, "win32");
  setStayOnTop(window, true, "darwin");
  setStayOnTop(window, false, "darwin");
  assert.deepEqual(calls, [
    ["top", true, "screen-saver"],
    ["top", true, "screen-saver"],
    ["spaces", true, { visibleOnFullScreen: true }],
    ["top", false, "screen-saver"],
    ["spaces", false, { visibleOnFullScreen: true }],
  ]);
  setStayOnTop({ ...window, isDestroyed: () => true } as typeof window, true, "darwin");
  assert.equal(calls.length, 5);

  const chosen: unknown[] = [];
  const menu = popOutMenu({ onTop: false, setOnTop: (on) => chosen.push(on), close: () => chosen.push("close") });
  assert.deepEqual(
    menu.map((item) => item.label ?? item.type),
    ["Stay on Top", "separator", "Close"],
  );
  assert.equal(menu[0].checked, false);
  (menu[0].click as () => void)();
  (menu[2].click as () => void)();
  assert.deepEqual(chosen, [true, "close"]);
  const onTop = popOutMenu({ onTop: true, setOnTop: (on) => chosen.push(on), close: () => {} });
  assert.equal(onTop[0].checked, true);
  (onTop[0].click as () => void)();
  assert.equal(chosen[chosen.length - 1], false);
  // in a text field, editing comes first
  const editing = popOutMenu({
    onTop: false,
    setOnTop: () => {},
    close: () => {},
    edit: { canCut: false, canCopy: true, canPaste: true, canSelectAll: true },
  });
  assert.deepEqual(
    editing.map((item) => item.role ?? item.label ?? item.type),
    ["cut", "copy", "paste", "selectAll", "separator", "Stay on Top", "separator", "Close"],
  );
  assert.equal(editing[0].enabled, false);

  const options = popOutWindowOptions("icon.png", false);
  // no frame of the system's: the page draws the title bar, as it does in the app's own window
  assert.equal(options.frame, false);
  assert.equal(options.useContentSize, true);
  assert.equal(options.parent, undefined);
  assert.equal(options.webPreferences?.devTools, false);
  assert.equal(options.webPreferences?.preload, undefined);
});

test("a pop-out's title bar can only minimize it, or maximize it and put it back", () => {
  for (const action of ["minimize", "maximize"]) assert.equal(isPopOutAction(action), true, action);
  for (const action of ["close", "destroy", "setAlwaysOnTop", "", 1, null, undefined, ["minimize"]]) {
    assert.equal(isPopOutAction(action), false, String(action));
  }
  const calls: string[] = [];
  let maximized = false;
  const window = {
    isDestroyed: () => false,
    minimize: () => calls.push("minimize"),
    isMaximized: () => maximized,
    maximize: () => {
      maximized = true;
      calls.push("maximize");
    },
    unmaximize: () => {
      maximized = false;
      calls.push("unmaximize");
    },
  } as unknown as Parameters<typeof controlPopOut>[0];
  controlPopOut(window, "minimize");
  controlPopOut(window, "maximize");
  controlPopOut(window, "maximize");
  assert.deepEqual(calls, ["minimize", "maximize", "unmaximize"]);
  // a window already closed is left alone
  controlPopOut({ ...window, isDestroyed: () => true } as typeof window, "minimize");
  assert.equal(calls.length, 3);
});

test("native glass is supported only on macOS and Windows 11 22H2 or later", () => {
  assert.equal(windowGlassMaterial("darwin", "24.0.0"), "vibrancy");
  assert.equal(windowGlassMaterial("win32", "10.0.22621"), "acrylic");
  assert.equal(windowGlassMaterial("win32", "10.0.26100"), "acrylic");
  for (const release of ["10.0.19045", "10.0.22000", "6.3.9600", "unknown", "10.0"]) {
    assert.equal(windowGlassMaterial("win32", release), null, release);
  }
  assert.equal(windowGlassMaterial("linux", "6.15.0"), null);
});

test("switching native glass off removes the material and restores an opaque background", () => {
  for (const material of ["acrylic", "vibrancy", null] as const) {
    const calls: unknown[][] = [];
    const window = {
      isDestroyed: () => false,
      setBackgroundMaterial: (value: string) => calls.push(["material", value]),
      setVibrancy: (value: string | null) => calls.push(["vibrancy", value]),
      setBackgroundColor: (value: string) => calls.push(["color", value]),
    };
    assert.equal(setWindowGlass(window, true, material), material !== null);
    if (material) {
      assert.deepEqual(calls, [
        material === "acrylic" ? ["material", "acrylic"] : ["vibrancy", "under-window"],
        ["color", "#00000000"],
      ]);
    } else {
      assert.deepEqual(calls, [["color", OPAQUE_WINDOW_BACKGROUND]]);
    }
    calls.length = 0;
    assert.equal(setWindowGlass(window, false, material), false);
    assert.deepEqual(calls, [
      ...(material ? [material === "acrylic" ? ["material", "none"] : ["vibrancy", null]] : []),
      ["color", OPAQUE_WINDOW_BACKGROUND],
    ]);
  }
});

test("unavailable native materials fall back to opaque and destroyed windows are ignored", () => {
  const colors: string[] = [];
  const window = {
    isDestroyed: () => false,
    setBackgroundMaterial: () => {
      throw new Error("not available");
    },
    setVibrancy: () => {
      throw new Error("not available");
    },
    setBackgroundColor: (value: string) => colors.push(value),
  };
  assert.equal(setWindowGlass(window, true, "acrylic"), false);
  assert.equal(setWindowGlass(window, true, "vibrancy"), false);
  assert.deepEqual(colors, [OPAQUE_WINDOW_BACKGROUND, OPAQUE_WINDOW_BACKGROUND]);
  colors.length = 0;
  assert.equal(setWindowGlass(null, true, "acrylic"), false);
  assert.equal(setWindowGlass({ ...window, isDestroyed: () => true }, true, "acrylic"), false);
  assert.deepEqual(colors, []);
});

test("close to tray is off unless saved on, and quitting or a missing tray always closes", () => {
  assert.deepEqual(DEFAULT_DESKTOP_SETTINGS, {
    closeToTray: false,
    disableGpuCompositing: false,
    localControl: false,
    buildSelection: null,
    updateChannel: null,
  });
  for (const text of [
    null,
    "",
    "not json",
    "null",
    "[]",
    '"closeToTray"',
    '{"closeToTray":"true"}',
    '{"closeToTray":1}',
  ]) {
    assert.deepEqual(parseDesktopSettings(text), DEFAULT_DESKTOP_SETTINGS, String(text));
  }
  assert.deepEqual(parseDesktopSettings('{"closeToTray":true,"other":1}'), {
    ...DEFAULT_DESKTOP_SETTINGS,
    closeToTray: true,
  });

  assert.equal(shouldHideOnClose({ closeToTray: true, quitting: false, hasTray: true }), true);
  assert.equal(shouldHideOnClose({ closeToTray: false, quitting: false, hasTray: true }), false);
  assert.equal(shouldHideOnClose({ closeToTray: true, quitting: true, hasTray: true }), false);
  assert.equal(shouldHideOnClose({ closeToTray: true, quitting: false, hasTray: false }), false);
});

test("turning off GPU compositing is off unless saved on, and only a boolean counts", () => {
  for (const text of [null, "{}", '{"disableGpuCompositing":"true"}', '{"disableGpuCompositing":1}']) {
    assert.equal(parseDesktopSettings(text).disableGpuCompositing, false, String(text));
  }
  assert.equal(parseDesktopSettings('{"disableGpuCompositing":true}').disableGpuCompositing, true);
  assert.equal(
    parseDesktopSettings('{"disableGpuCompositing":true,"closeToTray":false}').closeToTray,
    false,
    "the other settings are read as before",
  );
});

test("starting at sign-in points the system at the file the user has, never a development run", () => {
  const execPath = "/tmp/.mount_abc/refract-chat";
  assert.equal(launchAtLoginExecutable(execPath, {}), execPath);
  assert.equal(
    launchAtLoginExecutable(execPath, { APPIMAGE: "/home/a/.refract/Refract.Chat.AppImage" }),
    "/home/a/.refract/Refract.Chat.AppImage",
  );
  assert.equal(
    launchAtLoginExecutable("C:\\Temp\\x\\Refract.Chat.exe", {
      PORTABLE_EXECUTABLE_FILE: "D:\\Apps\\Refract.Chat.exe",
    }),
    "D:\\Apps\\Refract.Chat.exe",
  );
  assert.equal(linuxAutostartFile({}, "/home/a"), path.join("/home/a", ".config", "autostart", "refract-chat.desktop"));
  assert.equal(
    linuxAutostartFile({ XDG_CONFIG_HOME: "/cfg" }, "/home/a"),
    path.join("/cfg", "autostart", "refract-chat.desktop"),
  );

  // quoted for the Exec line, then escaped as a value; a newline could add keys of its own
  assert.equal(desktopExecArgument("/home/a/Refract.Chat.AppImage"), '"/home/a/Refract.Chat.AppImage"');
  assert.equal(desktopExecArgument('/home/a b/$x"`%'), '"/home/a b/\\\\$x\\\\"\\\\`%%"');
  assert.equal(desktopExecArgument("/a\nExec=evil"), null);
  assert.equal(linuxAutostartEntry("/a\nExec=evil"), null);
  assert.match(linuxAutostartEntry("/home/a/app")!, /^Exec="\/home\/a\/app" --autostart$/m);

  assert.equal(linuxAutostartEnabled(null), false);
  assert.equal(linuxAutostartEnabled(linuxAutostartEntry("/home/a/app")), true);
  assert.equal(linuxAutostartEnabled("[Desktop Entry]\nHidden=true\n"), false);
  assert.equal(linuxAutostartEnabled("[Desktop Entry]\nX-GNOME-Autostart-enabled=false\n"), false);

  // Windows asks for the entry it registered, with the same path and argument
  const calls: unknown[][] = [];
  let registered = false;
  const app = {
    getLoginItemSettings: (options?: unknown) => {
      calls.push(["get", options]);
      return { openAtLogin: registered, executableWillLaunchAtLogin: registered } as any;
    },
    setLoginItemSettings: (settings: any) => {
      calls.push(["set", settings]);
      registered = settings.openAtLogin;
    },
  };
  const options = { platform: "win32" as const, app, executable: "D:\\Apps\\Refract.Chat.exe", autostartFile: "" };
  const development = new LaunchAtLogin({ ...options, packaged: false });
  assert.equal(development.enabled, null);
  assert.equal(development.setEnabled(true), null);
  assert.deepEqual(calls, []);

  const windows = new LaunchAtLogin({ ...options, packaged: true });
  assert.equal(windows.enabled, false);
  assert.equal(windows.setEnabled(true), true);
  assert.deepEqual(calls[1], [
    "set",
    { openAtLogin: true, enabled: true, path: "D:\\Apps\\Refract.Chat.exe", args: [AUTOSTART_ARG] },
  ]);
  assert.deepEqual(calls[2], ["get", { path: "D:\\Apps\\Refract.Chat.exe", args: [AUTOSTART_ARG] }]);
});

test("on Linux, starting at sign-in is an autostart entry written and removed whole", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "refract-autostart-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "autostart", "refract-chat.desktop");
  const unused = { getLoginItemSettings: () => assert.fail(), setLoginItemSettings: () => assert.fail() } as any;
  const linux = new LaunchAtLogin({
    platform: "linux",
    packaged: true,
    app: unused,
    executable: "/home/a/.refract/Refract.Chat.AppImage",
    autostartFile: file,
  });

  assert.equal(linux.enabled, false);
  assert.equal(linux.setEnabled(true), true);
  assert.equal(await readFile(file, "utf8"), linuxAutostartEntry("/home/a/.refract/Refract.Chat.AppImage"));
  assert.deepEqual(await readdir(path.dirname(file)), ["refract-chat.desktop"]);
  assert.equal(linux.setEnabled(false), false);
  assert.deepEqual(await readdir(path.dirname(file)), []);
  // turning off what is already off is not an error
  assert.equal(linux.setEnabled(false), false);
});

test("the close to tray setting is saved to its file and read back by the next start", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "refract-desktop-settings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "desktop-settings.json");

  const first = new DesktopSettingsStore(file);
  assert.equal(first.closeToTray, false);
  first.setCloseToTray(true);
  assert.equal(first.closeToTray, true);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { ...DEFAULT_DESKTOP_SETTINGS, closeToTray: true });
  assert.equal(new DesktopSettingsStore(file).closeToTray, true);

  first.setCloseToTray(false);
  assert.equal(new DesktopSettingsStore(file).closeToTray, false);
  // only the settings file is left: the temporary one it was written through is renamed away
  assert.deepEqual(await readdir(directory), ["desktop-settings.json"]);
});

test("the choice of update channel is saved beside close to tray and read back", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "refract-desktop-settings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "desktop-settings.json");

  const first = new DesktopSettingsStore(file);
  assert.deepEqual(first.channelChoice, { buildSelection: null, updateChannel: null });
  first.setChannelChoice({ buildSelection: true, updateChannel: "develop" });
  const second = new DesktopSettingsStore(file);
  assert.deepEqual(second.channelChoice, { buildSelection: true, updateChannel: "develop" });
  assert.equal(second.closeToTray, false);
  second.setChannelChoice({ buildSelection: false, updateChannel: null });
  assert.deepEqual(new DesktopSettingsStore(file).channelChoice, { buildSelection: false, updateChannel: null });

  for (const text of [
    '{"buildSelection":"true"}',
    '{"buildSelection":1}',
    '{"updateChannel":"Develop"}',
    '{"updateChannel":"../latest"}',
    '{"updateChannel":7}',
    // settings of builds that could load the page from its file are dropped
    '{"legacyFileOrigin":true,"lastRendererOrigin":"file"}',
  ]) {
    assert.deepEqual(parseDesktopSettings(text), DEFAULT_DESKTOP_SETTINGS, text);
  }
});

test("notification activation restores a minimized window before focusing the app and its contents", () => {
  const calls: string[] = [];
  focusWindow({
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
    webContents: { focus: () => calls.push("contents.focus") },
  });
  assert.deepEqual(calls, ["restore", "show", "focus", "contents.focus"]);
});

test("notification activation shows hidden windows and preserves visible and maximized windows", () => {
  for (const initialState of ["hidden", "visible", "maximized"]) {
    let visible = initialState !== "hidden";
    let maximized = initialState === "maximized";
    let focused = false;
    let contentsFocused = false;
    focusWindow({
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: () => {
        maximized = false;
      },
      show: () => {
        visible = true;
      },
      focus: () => {
        focused = true;
      },
      webContents: {
        focus: () => {
          contentsFocused = true;
        },
      },
    });
    assert.equal(visible, true, initialState);
    assert.equal(focused, true, initialState);
    assert.equal(contentsFocused, true, initialState);
    assert.equal(maximized, initialState === "maximized", initialState);
  }
});

test("notification activation ignores missing or destroyed windows", () => {
  focusWindow(null);
  const unexpected = () => assert.fail("destroyed window must not be accessed");
  focusWindow({
    isDestroyed: () => true,
    isMinimized: unexpected,
    restore: unexpected,
    show: unexpected,
    focus: unexpected,
    get webContents() {
      return unexpected();
    },
  });
});

test("on Windows the preload passes notifications to the main process, and hears back only an id", async () => {
  const source = await readFile(new URL("./preload/preload.cjs", import.meta.url), "utf8");
  const sent: unknown[][] = [];
  const listeners = new Map<string, (event: unknown, value: unknown) => void>();
  let exposed: Record<string, any> = {};
  runInNewContext(source, {
    window: { postMessage: () => {} },
    require: () => ({
      contextBridge: { exposeInMainWorld: (_name: string, api: Record<string, any>) => (exposed = api) },
      ipcRenderer: {
        send: (...args: unknown[]) => sent.push(args),
        invoke: async () => {},
        on: (channel: string, listener: any) => listeners.set(channel, listener),
        removeListener: (channel: string) => listeners.delete(channel),
      },
    }),
    process: { platform: "win32" },
  });
  for (const name of ["showNotification", "closeNotification", "onNotificationClick", "onNotificationClosed"]) {
    assert.equal(typeof exposed[name], "function", name);
  }
  exposed.showNotification({ id: "a1", title: "Maya", body: "hi", icon: 5, tag: "channel-1", extra: "dropped" });
  // built inside the preload's own context, so compared by value
  assert.equal(
    JSON.stringify(sent[0]),
    JSON.stringify([
      DESKTOP_IPC.showNotification,
      { id: "a1", title: "Maya", body: "hi", icon: null, tag: "channel-1", requireInteraction: false },
    ]),
  );
  exposed.closeNotification("a1");
  assert.deepEqual(sent[1], [DESKTOP_IPC.closeNotification, "a1"]);
  const clicks: unknown[][] = [];
  const stop = exposed.onNotificationClick((...args: unknown[]) => clicks.push(args));
  listeners.get(DESKTOP_IPC.notificationClicked)!({ sender: "ipc internals" }, "a1");
  assert.deepEqual(clicks, [["a1"]]);
  stop();
  assert.equal(listeners.has(DESKTOP_IPC.notificationClicked), false);
});

test("a notification request from the page is reduced to checked fields", () => {
  const icon = "data:image/png;base64,iVBORw0KGgo=";
  assert.deepEqual(parseNotificationRequest({ id: "0f3c-9a", title: "Maya", body: "hi", icon, tag: "channel-1" }), {
    id: "0f3c-9a",
    title: "Maya",
    body: "hi",
    icon,
    tag: "channel-1",
    requireInteraction: false,
  });
  const long = parseNotificationRequest({
    id: "a",
    title: "t".repeat(300),
    body: "b".repeat(2000),
    requireInteraction: true,
  })!;
  assert.equal(long.title.length, 256);
  assert.equal(long.body.length, 1024);
  assert.equal(long.requireInteraction, true);
  // only a PNG the page drew, and not an enormous one
  for (const other of [
    "https://example.test/a.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:image/png;base64," + "A".repeat(600_000),
  ]) {
    assert.equal(parseNotificationRequest({ id: "a", title: "t", icon: other })!.icon, null);
  }
  for (const bad of [
    null,
    "a",
    { title: "t" },
    { id: "a", title: "" },
    { id: "../x", title: "t" },
    { id: "a".repeat(65), title: "t" },
  ]) {
    assert.equal(parseNotificationRequest(bad), null, JSON.stringify(bad));
  }
});

test("a notification that timed out into the notification centre still reports its click", () => {
  type Fake = ShownNotification & { options: any; closed: boolean; emit(event: string, details?: unknown): void };
  const made: Fake[] = [];
  const events: string[] = [];
  const notifications = new DesktopNotifications(
    (options) => {
      const handlers = new Map<string, (details?: any) => void>();
      const fake: Fake = {
        options,
        closed: false,
        show() {},
        close() {
          fake.closed = true;
        },
        on(event: string, listener: (details?: any) => void) {
          handlers.set(event, listener);
          return fake;
        },
        emit: (event, details) => handlers.get(event)?.(details),
      };
      made.push(fake);
      return fake;
    },
    { clicked: (id) => events.push(`clicked ${id}`), closed: (id) => events.push(`closed ${id}`) },
    3,
  );
  const request = (id: string, tag: string | null = null) => parseNotificationRequest({ id, title: id, tag })!;

  notifications.show(request("a", "channel-1"));
  assert.equal(made[0].options.silent, true);
  assert.equal(made[0].options.timeoutType, "default");
  // the toast slides into the notification centre; Electron reports that as a close
  made[0].emit("close", { reason: "timedOut" });
  made[0].emit("click");
  assert.deepEqual(events, ["clicked a"]);
  assert.equal(notifications.size, 0);

  // dismissed by the user: the page hears it closed, and a late click is nothing
  notifications.show(request("b"));
  made[1].emit("close", { reason: "userCanceled" });
  made[1].emit("click");
  assert.deepEqual(events.slice(1), ["closed b"]);

  // the same tag replaces the earlier one; the page closing one is not echoed back
  notifications.show(request("c", "channel-2"));
  notifications.show(request("d", "channel-2"));
  assert.equal(made[2].closed, true);
  notifications.close("d");
  assert.equal(made[3].closed, true);
  made[2].emit("click");
  assert.deepEqual(events.slice(2), []);

  // calls stay up until answered or dismissed
  notifications.show({ ...request("call"), requireInteraction: true });
  assert.equal(made[4].options.timeoutType, "never");

  // past the limit the oldest go, and the page is told
  for (const id of ["e", "f", "g"]) notifications.show(request(id));
  assert.equal(notifications.size, 3);
  assert.deepEqual(events.slice(2), ["closed call"]);
  assert.equal(made[4].closed, true);
});

test("keyboard codes map onto the hook's key names", () => {
  assert.equal(hookKeyName("KeyV"), "V");
  assert.equal(hookKeyName("Digit7"), "7");
  assert.equal(hookKeyName("Numpad4"), "Numpad4");
  assert.equal(hookKeyName("F13"), "F13");
  assert.equal(hookKeyName("ControlLeft"), "Ctrl");
  assert.equal(hookKeyName("AltRight"), "AltRight");
  assert.equal(hookKeyName("Backquote"), "Backquote");
  for (const code of ["F25", "Key", "KeyAB", "Pause", "ContextMenu", "toString", "__proto__", ""]) {
    assert.equal(hookKeyName(code), null, code);
  }
});

test("mouse buttons map from the page's numbering to the hook's, never left or right", () => {
  assert.equal(hookMouseButton(1), 3); // middle
  assert.equal(hookMouseButton(3), 4); // back
  assert.equal(hookMouseButton(4), 5); // forward
  for (const button of [0, 2, -1, 1.5, 99, NaN]) assert.equal(hookMouseButton(button), null, String(button));
});

test("only a well-formed binding from the page is watched", () => {
  assert.deepEqual(hookTarget({ kind: "key", code: "KeyV", label: "V" }), { kind: "key", keyName: "V" });
  assert.deepEqual(hookTarget({ kind: "mouse", button: 3 }), { kind: "mouse", button: 4 });
  for (const value of [
    null,
    undefined,
    "KeyV",
    { kind: "key" },
    { kind: "key", code: 5 },
    { kind: "key", code: "Key".padEnd(40, "A") },
    { kind: "mouse", button: "3" },
    { kind: "mouse", button: 0 },
    { kind: "script", code: "KeyV" },
  ]) {
    assert.equal(hookTarget(value), null, JSON.stringify(value));
  }
});

test("presses count only while unfocused, releases always, and each change is sent once", () => {
  const sent: boolean[] = [];
  const tracker = new PushToTalkTracker((pressed) => sent.push(pressed));
  tracker.watch({ keycode: 47 });

  tracker.keyDown(47, true); // the page handles it while focused
  assert.deepEqual(sent, []);
  tracker.keyDown(47, false);
  tracker.keyDown(47, false); // held keys repeat
  tracker.keyDown(30, false); // another key
  assert.deepEqual(sent, [true]);
  tracker.keyUp(47);
  assert.deepEqual(sent, [true, false]);

  // pressed in the background, released after the window was focused
  tracker.keyDown(47, false);
  tracker.keyUp(47);
  assert.deepEqual(sent, [true, false, true, false]);

  // turning it off while held lets go
  tracker.keyDown(47, false);
  tracker.watch(null);
  assert.deepEqual(sent, [true, false, true, false, true, false]);
  tracker.keyDown(47, false);
  assert.equal(sent.length, 6);

  tracker.watch({ button: 4 });
  tracker.mouseDown(4, false);
  tracker.mouseDown(1, false);
  tracker.mouseUp(4);
  assert.deepEqual(sent.slice(6), [true, false]);
});

test("an activity's frame holding the keyboard counts as unfocused for push to talk", () => {
  const mainFrame = { parent: null };
  const activityFrame = { parent: mainFrame };
  assert.equal(pageHearsKeys(true, mainFrame), true);
  assert.equal(pageHearsKeys(true, null), true);
  assert.equal(pageHearsKeys(true, activityFrame), false);
  assert.equal(pageHearsKeys(false, mainFrame), false);

  // pressed in the activity: the hook's press reaches the page, and its release too
  const sent: boolean[] = [];
  const tracker = new PushToTalkTracker((pressed) => sent.push(pressed));
  tracker.watch({ keycode: 47 });
  tracker.keyDown(47, pageHearsKeys(true, activityFrame));
  tracker.keyUp(47);
  assert.deepEqual(sent, [true, false]);
});

test("a focused push-to-talk press still releases once after focus moves away", () => {
  for (const kind of ["key", "mouse"] as const) {
    const sent: boolean[] = [];
    let pagePressed = false;
    const tracker = new PushToTalkTracker((pressed) => {
      sent.push(pressed);
      pagePressed = pressed;
    });
    tracker.watch(kind === "key" ? { keycode: 47 } : { button: 4 });
    const down = () => (kind === "key" ? tracker.keyDown(47, true) : tracker.mouseDown(4, true));
    const up = () => (kind === "key" ? tracker.keyUp(47) : tracker.mouseUp(4));
    down();
    pagePressed = true; // The focused page receives the press through its DOM listener.
    assert.deepEqual(sent, []);
    up(); // Focus moved away: only the native hook receives this release.
    up();
    assert.equal(pagePressed, false);
    assert.deepEqual(sent, [false]);

    down();
    pagePressed = true;
    tracker.watch(null);
    up();
    assert.equal(pagePressed, false);
    assert.deepEqual(sent, [false, false]);
  }
});

test("hotkeys from the page are checked before the hook watches them", () => {
  assert.equal(modifierMask({}), 0);
  assert.equal(modifierMask({ ctrl: true, shift: true }), 5);
  // only true counts as held, whatever else the page sends
  assert.equal(modifierMask({ ctrl: "yes", alt: 1, meta: true }), 8);
  assert.equal(hookModifiers({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }), 3);

  assert.deepEqual(
    hotkeyTargets([
      {
        action: "toggleMute",
        binding: { kind: "key", code: "KeyM", ctrl: true, shift: true, label: "Ctrl + Shift + M" },
      },
      { action: "leaveCall", binding: { kind: "mouse", button: 3, alt: true } },
      { action: "toggleDeafen", binding: { kind: "key", code: "F9" } },
    ]),
    [
      { action: "toggleMute", modifiers: 5, kind: "key", keyName: "M" },
      { action: "leaveCall", modifiers: 2, kind: "mouse", button: 4 },
      { action: "toggleDeafen", modifiers: 0, kind: "key", keyName: "F9" },
    ],
  );
  // Enter, Tab and Backspace are a hotkey's to take with something held, though never push to talk's
  assert.deepEqual(hotkeyTargets([{ action: "leaveCall", binding: { kind: "key", code: "Enter", ctrl: true } }]), [
    { action: "leaveCall", modifiers: 1, kind: "key", keyName: "Enter" },
  ]);
  assert.equal(hookTarget({ kind: "key", code: "Enter" }), null);
  // a control bound twice keeps its last binding
  assert.deepEqual(
    hotkeyTargets([
      { action: "toggleMute", binding: { kind: "key", code: "KeyM" } },
      { action: "toggleMute", binding: { kind: "key", code: "KeyN" } },
    ]),
    [{ action: "toggleMute", modifiers: 0, kind: "key", keyName: "N" }],
  );
  for (const value of [
    null,
    "toggleMute",
    { action: "toggleMute", binding: { kind: "key", code: "KeyM" } },
    [null, "toggleMute", {}],
    [{ action: "toggle mute", binding: { kind: "key", code: "KeyM" } }],
    [{ action: "__proto__", binding: { kind: "key", code: "KeyM" } }],
    [{ action: "toggleMute" }],
    [{ action: "toggleMute", binding: { kind: "key", code: "toString" } }],
    // a key the hook cannot watch is left to the page, which hears it while focused
    [{ action: "toggleMute", binding: { kind: "key", code: "Pause" } }],
    [{ action: "toggleMute", binding: { kind: "key", code: "Key".padEnd(40, "A") } }],
    // a modifier is held with a key, and the two clicking buttons stay for clicking
    [{ action: "toggleMute", binding: { kind: "key", code: "ControlLeft" } }],
    [{ action: "toggleMute", binding: { kind: "mouse", button: 0, ctrl: true } }],
    [{ action: "toggleMute", binding: { kind: "mouse", button: 2 } }],
    [{ action: "toggleMute", binding: { kind: "script", code: "KeyM" } }],
  ]) {
    assert.deepEqual(hotkeyTargets(value), [], JSON.stringify(value));
  }
  const many = Array.from({ length: MAX_HOTKEYS + 5 }, (_, index) => ({
    action: `control${String.fromCharCode(65 + index)}`,
    binding: { kind: "key", code: "F9" },
  }));
  assert.equal(hotkeyTargets(many).length, MAX_HOTKEYS);
});

test("a hotkey runs its control once per press, with exactly its modifiers, while the page is not listening", () => {
  const sent: string[] = [];
  const tracker = new HotkeyTracker((action) => sent.push(action));
  assert.equal(tracker.active, false);
  tracker.watch([
    { action: "toggleMute", modifiers: 5, keycode: 50 },
    { action: "toggleDeafen", modifiers: 0, keycode: 67 },
    { action: "leaveCall", modifiers: 0, button: 4 },
  ]);
  assert.equal(tracker.active, true);
  assert.deepEqual(tracker.actions, ["toggleMute", "toggleDeafen", "leaveCall"]);

  tracker.keyDown(50, 5, true); // the page runs it while it has the keyboard
  tracker.keyDown(50, 5, false); // still held as focus moves away: not a new press
  assert.deepEqual(sent, []);
  tracker.keyUp(50);

  tracker.keyDown(50, 5, false);
  tracker.keyDown(50, 5, false); // held keys repeat
  assert.deepEqual(sent, ["toggleMute"]);
  tracker.keyUp(50);

  // the same key with other modifiers, or none, is someone typing
  tracker.keyDown(50, 1, false);
  tracker.keyUp(50);
  tracker.keyDown(50, 0, false);
  tracker.keyUp(50);
  tracker.keyDown(50, 7, false);
  tracker.keyUp(50);
  tracker.keyDown(30, 5, false); // another key altogether
  tracker.keyUp(30);
  assert.deepEqual(sent, ["toggleMute"]);

  tracker.keyDown(67, 0, false);
  tracker.keyUp(67);
  tracker.mouseDown(4, 0, true);
  tracker.mouseDown(4, 0, false);
  tracker.mouseDown(4, 4, false);
  tracker.mouseDown(1, 0, false);
  assert.deepEqual(sent, ["toggleMute", "toggleDeafen", "leaveCall"]);

  // unbound, nothing is watched, and the hook is no longer needed for it
  tracker.watch([]);
  assert.equal(tracker.active, false);
  assert.deepEqual(tracker.actions, []);
  tracker.keyDown(50, 5, false);
  tracker.mouseDown(4, 0, false);
  assert.equal(sent.length, 3);
});

test("sources are told apart by their id", () => {
  assert.equal(sourceKind("screen:0:0"), "screen");
  assert.equal(sourceKind("window:1234:0"), "window");
});

test("an answer must name a source offered in the open request", async () => {
  const picks = new ScreenPickRequests();
  const { requestId, result } = picks.begin(["screen:0:0", "window:7:0"], { system: true, appIds: [] });

  for (const answer of [
    null,
    "window:7:0",
    { requestId: requestId + 1, sourceId: "window:7:0" },
    { requestId, sourceId: "window:8:0" },
    { requestId, sourceId: 7 },
    { requestId: String(requestId), sourceId: "window:7:0" },
  ]) {
    assert.equal(picks.answer(answer), false, JSON.stringify(answer));
  }

  assert.equal(picks.answer({ requestId, sourceId: "window:7:0", audio: true }), true);
  assert.deepEqual(await result, { sourceId: "window:7:0", audio: { kind: "system" } });
  // answered once only
  assert.equal(picks.answer({ requestId, sourceId: "screen:0:0" }), false);
});

test("audio is only shared when it was offered and chosen", async () => {
  const picks = new ScreenPickRequests();
  const offered = picks.begin(["screen:0:0"], { system: true, appIds: [] });
  picks.answer({ requestId: offered.requestId, sourceId: "screen:0:0", audio: "yes" });
  assert.deepEqual(await offered.result, { sourceId: "screen:0:0", audio: { kind: "none" } });

  const notOffered = picks.begin(["screen:0:0"], NO_AUDIO);
  picks.answer({ requestId: notOffered.requestId, sourceId: "screen:0:0", audio: true });
  assert.deepEqual(await notOffered.result, { sourceId: "screen:0:0", audio: { kind: "none" } });
});

test("Windows screen capture opts into WGC without replacing launcher features", () => {
  const switches = new Map([["enable-features", "ExistingFeature:mode/value,OtherFeature<Trial"]]);
  const commandLine = {
    getSwitchValue: (name: string) => switches.get(name) ?? "",
    appendSwitch: (name: string, value: string) => {
      switches.set(name, value);
    },
  };
  configureScreenCapture("win32", commandLine);
  assert.equal(switches.get("enable-features"), "ExistingFeature:mode/value,OtherFeature<Trial,AllowWgcScreenCapturer");
  configureScreenCapture("win32", commandLine);
  assert.equal(switches.get("enable-features"), "ExistingFeature:mode/value,OtherFeature<Trial,AllowWgcScreenCapturer");
  assert.equal(switches.size, 1); // no global color-profile or GPU override
});

test("capture preserves explicit WGC overrides and leaves other platforms alone", () => {
  for (const platform of ["darwin", "linux", "freebsd"]) {
    configureScreenCapture(platform, {
      getSwitchValue: () => {
        throw new Error("must not read Windows features");
      },
      appendSwitch: () => {
        throw new Error("must not change Windows features");
      },
    });
  }
  for (const name of ["enable-features", "disable-features"]) {
    for (const feature of [
      "AllowWgcScreenCapturer",
      "AllowWgcScreenCapturer<Trial",
      "AllowWgcScreenCapturer:mode/value",
    ]) {
      configureScreenCapture("win32", {
        getSwitchValue: (key) => (key === name ? `OtherFeature, ${feature} ` : ""),
        appendSwitch: () => {
          throw new Error("must preserve the explicit override");
        },
      });
    }
  }
  const changes: string[][] = [];
  configureScreenCapture("win32", {
    getSwitchValue: () => "",
    appendSwitch: (...args) => {
      changes.push(args);
    },
  });
  assert.deepEqual(changes, [["enable-features", "AllowWgcScreenCapturer"]]);
});

test("the whole system's sound leaves out this app's own, where Windows can", () => {
  for (const release of ["10.0.19041", "10.0.19045", "10.0.26200", "11.0.1"]) {
    assert.equal(systemAudioDevice(release), "loopbackWithoutChrome", release);
  }
  // before Windows 10 2004, or a release that can't be read: everything, the call included
  for (const release of ["10.0.18363", "6.3.9600", "10.0", ""]) {
    assert.equal(systemAudioDevice(release), "loopback", release);
  }
});

test("one app's sound is shared only when that app was offered in the same request", async () => {
  const picks = new ScreenPickRequests();
  const first = picks.begin(["window:7:0"], { system: true, appIds: ["app:1", "app:2"] });
  picks.answer({ requestId: first.requestId, sourceId: "window:7:0", audio: "app:2" });
  assert.deepEqual(await first.result, { sourceId: "window:7:0", audio: { kind: "app", appId: "app:2" } });

  // ids are the request's own: another request's, a process id or anything else is no sound
  for (const audio of ["app:3", "1234", 1234, { appId: "app:1" }, "system", "__proto__"]) {
    const next = picks.begin(["window:7:0"], { system: false, appIds: ["app:1"] });
    picks.answer({ requestId: next.requestId, sourceId: "window:7:0", audio });
    assert.deepEqual(await next.result, { sourceId: "window:7:0", audio: { kind: "none" } }, JSON.stringify(audio));
  }
});

test("cancelling, a newer request and silence all end a choice with nothing shared", async () => {
  const picks = new ScreenPickRequests();

  const cancelled = picks.begin(["screen:0:0"], NO_AUDIO);
  assert.equal(picks.answer({ requestId: cancelled.requestId, sourceId: null }), true);
  assert.equal(await cancelled.result, null);

  const replaced = picks.begin(["screen:0:0"], NO_AUDIO);
  const newer = picks.begin(["screen:0:0"], NO_AUDIO);
  assert.equal(await replaced.result, null);
  assert.equal(picks.answer({ requestId: replaced.requestId, sourceId: "screen:0:0" }), false);
  picks.cancel();
  assert.equal(await newer.result, null);

  const ignored = picks.begin(["screen:0:0"], NO_AUDIO, 10);
  assert.equal(await ignored.result, null);
});

test("a share asked for from outside the page lets one capture request through without a gesture, briefly", () => {
  let now = 1_000_000;
  const asked = new ShareAllowance(() => now);

  // nothing asked for: a capture request needs a gesture of its own
  assert.equal(asked.take(), false);

  // local control's setStream or the Start stream hotkey: the next request goes ahead, once
  asked.grant();
  now += SHARE_ASKED_MS - 1;
  assert.equal(asked.take(), true);
  assert.equal(asked.take(), false, "one request per share asked for");

  // a request that comes too late is on its own again
  asked.grant();
  now += SHARE_ASKED_MS;
  assert.equal(asked.take(), false);
  assert.equal(asked.take(), false);

  // asking again starts the wait afresh
  asked.grant();
  now += SHARE_ASKED_MS - 1;
  asked.grant();
  now += SHARE_ASKED_MS - 1;
  assert.equal(asked.take(), true);
  assert.equal(asked.take(), false);
});

test("apps reported by the capture process are checked before the page sees them", () => {
  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64")}`;
  const apps = checkedApps(
    [
      { pid: 40, name: "Spotify", icon: png },
      { pid: 41, name: "Game", icon: "data:text/html;base64,PHNjcmlwdD4=" },
      { pid: 42, name: "Browser", icon: "javascript:alert(1)" },
      { pid: 40, name: "Spotify again" },
      { pid: 7, name: "Refract.Chat" },
      { pid: 0, name: "System sounds" },
      { pid: -3, name: "negative" },
      { pid: 1.5, name: "fraction" },
      { pid: "43", name: "string pid" },
      { pid: 44, name: "   " },
      { pid: 45 },
      null,
      "app",
    ],
    new Set([7]),
  );
  assert.deepEqual(apps, [
    { pid: 42, name: "Browser", icon: null },
    { pid: 41, name: "Game", icon: null },
    { pid: 40, name: "Spotify", icon: png },
  ]);
  assert.deepEqual(checkedApps("not a list", new Set()), []);
});

test("app names are printable and short, and only so many apps are offered", () => {
  const bell = String.fromCharCode(7);
  const [named] = checkedApps([{ pid: 5, name: `  Music${bell}Player${String.fromCharCode(127)}  ` }], new Set());
  assert.equal(named.name, "MusicPlayer");
  const [long] = checkedApps([{ pid: 5, name: "x".repeat(500) }], new Set());
  assert.equal(long.name.length, MAX_APP_NAME_LENGTH);
  const many = Array.from({ length: MAX_APPS + 10 }, (_, index) => ({ pid: index + 1, name: `app ${index}` }));
  assert.equal(checkedApps(many, new Set()).length, MAX_APPS);
});

test("the capture process sends only small pictures of known kinds as icons", () => {
  const bytes = new Uint8Array([1, 2, 3]);
  assert.equal(iconDataUrl({ data: bytes, format: "png" }), "data:image/png;base64,AQID");
  assert.equal(iconDataUrl({ data: bytes, format: "JPG" }), "data:image/jpeg;base64,AQID");
  for (const icon of [
    undefined,
    { data: bytes, format: "svg" },
    { data: bytes, format: "toString" },
    { data: new Uint8Array(0), format: "png" },
    { data: new Uint8Array(MAX_ICON_BYTES + 1), format: "png" },
    { data: [1, 2, 3] as unknown as Uint8Array, format: "png" },
  ]) {
    assert.equal(iconDataUrl(icon), null, JSON.stringify(icon?.format));
  }
  // a view into a larger buffer is encoded from its own bytes only
  const view = new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5);
  assert.equal(iconDataUrl({ data: view, format: "png" }), "data:image/png;base64,AQID");
});

test("apps are named as a person would know them, and Windows' audio engine is left out", () => {
  // as the module reported them on a Windows 11 machine running SteelSeries Sonar
  const apps = listedApps([
    {
      pid: 30572,
      name: " ",
      description: "PID: 30572",
      path: "C:\\Program Files\\SteelSeries\\GG\\apps\\sonar\\SteelSeriesSonar.exe",
      icon: { data: new Uint8Array([1, 2, 3]), format: "png" },
    },
    {
      pid: 6720,
      name: "Google Chrome",
      description: "Google Chrome",
      path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    },
    {
      pid: 39992,
      name: "Microsoft® Windows® Operating System",
      description: "Windows Audio Device Graph Isolation ",
      path: "C:\\Windows\\System32\\audiodg.exe",
    },
    {
      pid: 5100,
      name: "Microsoft® Windows® Operating System",
      description: "Media Player",
      path: "C:\\Program Files\\WindowsApps\\Microsoft.ZuneMusic\\Microsoft.Media.Player.exe",
    },
    { pid: 5200, name: "", description: "PID: 5200" },
  ]);
  assert.deepEqual(apps, [
    { pid: 30572, name: "SteelSeriesSonar", icon: "data:image/png;base64,AQID" },
    { pid: 6720, name: "Google Chrome", icon: null },
    { pid: 5100, name: "Media Player", icon: null },
    // nothing to call it by: the main process leaves it out
    { pid: 5200, name: "", icon: null },
  ]);
  assert.deepEqual(
    checkedApps(apps, new Set()).map((app) => app.name),
    ["Google Chrome", "Media Player", "SteelSeriesSonar"],
  );
  // the path stays in the capture process
  assert.equal(JSON.stringify(apps).includes("Program Files"), false);
});

test("Linux apps are the processes playing to PipeWire, named as it knows them", () => {
  // as venmic listed them on a desktop playing Firefox, with a stream of this app's own
  const apps = pipewireApps([
    {
      "application.name": "Nightly",
      "application.process.binary": "firefox",
      "application.process.id": "4732",
      "media.class": "Stream/Output/Audio",
      "media.name": "A video - YouTube",
      "node.name": "Nightly",
    },
    // a second tab's stream of the same process is the same app
    {
      "application.name": "Nightly",
      "application.process.id": "4732",
      "media.class": "Stream/Output/Audio",
      "media.name": "Another tab",
    },
    { "application.process.binary": "mpv", "application.process.id": "900", "media.class": "Stream/Output/Audio" },
    { "application.name": "Recorder", "application.process.id": "901", "media.class": "Stream/Input/Audio" },
    { "application.name": "No process", "media.class": "Stream/Output/Audio" },
    { "application.name": "Bad process", "application.process.id": "-1" },
    { "application.name": "  ", "application.process.id": "902" },
  ]);
  assert.deepEqual(apps, [
    { pid: 4732, name: "Nightly", icon: null },
    { pid: 900, name: "mpv", icon: null },
    { pid: 902, name: "", icon: null },
  ]);
  // what the page sees: named apps other than this one's, and no tab titles
  assert.deepEqual(
    checkedApps(apps, new Set([900])).map((app) => app.name),
    ["Nightly"],
  );
  assert.equal(JSON.stringify(apps).includes("YouTube"), false);
});

test("the page is offered ids that stand for processes it never sees", () => {
  const { offered, pids } = offerApps([
    { pid: 1234, name: "Browser", icon: null },
    { pid: 5678, name: "Music", icon: "data:image/png;base64,AQID" },
  ]);
  assert.deepEqual(offered, [
    { id: "app:1", name: "Browser", icon: null },
    { id: "app:2", name: "Music", icon: "data:image/png;base64,AQID" },
  ]);
  assert.equal(JSON.stringify(offered).includes("1234"), false);
  assert.equal(pids.get("app:2"), 5678);
});

test("a sound picked for a share is started once, and only soon after", () => {
  const choice = new AppAudioChoice();
  const app = { kind: "app", pid: 1234 } as const;
  assert.equal(choice.take(), null);
  choice.choose(app, 1000);
  assert.deepEqual(choice.take(1000 + APP_CHOICE_TTL_MS), app);
  assert.equal(choice.take(1000), null);

  choice.choose(app, 1000);
  assert.equal(choice.take(1001 + APP_CHOICE_TTL_MS), null);

  choice.choose(app, 1000);
  choice.clear();
  assert.equal(choice.take(1000), null);

  // Linux's whole-system sound waits the same way
  choice.choose({ kind: "system" }, 1000);
  assert.deepEqual(choice.take(1000), { kind: "system" });
  assert.equal(choice.take(1000), null);
});

test("window audio matches native window owners, including multiple windows of one app", () => {
  const { offered, windowApps } = offerApps([
    { pid: 10, name: "Same window title", icon: null, windowIds: ["123", "124"] },
    { pid: 20, name: "Same window title", icon: null, windowIds: ["999"] },
  ]);
  assert.equal(sourceAudioApp("window:123:0", windowApps), "app:1");
  assert.equal(sourceAudioApp("window:124:0", windowApps), "app:1");
  assert.equal(sourceAudioApp("window:999:0", windowApps), "app:2");
  for (const id of ["window:10:0", "window:125:0", "screen:123:0", "window:123", "window:123:0extra"]) {
    assert.equal(sourceAudioApp(id, windowApps), null, id);
  }
  assert.equal(JSON.stringify(offered).includes("windowIds"), false);
});

test("invalid and ambiguous native window identities cannot select another app's audio", () => {
  const apps = checkedApps(
    [
      { pid: 10, name: "First", windowIds: ["123", "123", "0", 456, "-3", "__proto__", "124"] },
      { pid: 20, name: "Second", windowIds: ["123", "999"] },
    ],
    new Set(),
  );
  assert.deepEqual(apps[0].windowIds, ["123", "124"]);
  const { windowApps } = offerApps(apps);
  assert.equal(sourceAudioApp("window:123:0", windowApps), null);
  assert.equal(sourceAudioApp("window:124:0", windowApps), "app:1");
  assert.equal(sourceAudioApp("window:999:0", windowApps), "app:2");
});

test("the committed app audio module is the one its manifest describes", async (t) => {
  const dir = new URL("../native/win32-x64/", import.meta.url);
  let manifest: {
    file: string;
    sha256: string;
    package: string;
    appListing: { id: string; file: string; sha256: string };
  };
  try {
    manifest = JSON.parse(await readFile(new URL("manifest.json", dir), "utf8"));
  } catch {
    t.skip("not built yet: yarn build:app-audio on Windows");
    return;
  }
  assert.equal(manifest.package, "process-audio-capture");
  const built = await readFile(new URL(manifest.file, dir));
  assert.equal(createHash("sha256").update(built).digest("hex"), manifest.sha256);
  assert.equal(manifest.appListing.id, "running-apps-with-windows-v2");
  assert.equal(manifest.appListing.file, "source/process_list.cpp");
  const listing = await readFile(new URL(`../${manifest.appListing.file}`, dir), "utf8");
  assert.equal(createHash("sha256").update(listing.replace(/\r\n/g, "\n")).digest("hex"), manifest.appListing.sha256);
});

test("the committed Linux audio module is the one its manifest describes", async (t) => {
  const dir = new URL("../native/linux-x64/", import.meta.url);
  let manifest: { file: string; sha256: string; package: string; license: string; source: string };
  try {
    manifest = JSON.parse(await readFile(new URL("manifest.json", dir), "utf8"));
  } catch {
    t.skip("not fetched yet: yarn build:linux-audio on Linux");
    return;
  }
  assert.equal(manifest.package, "@vencord/venmic");
  assert.equal(manifest.license, "MPL-2.0");
  assert.match(manifest.source, /^https:\/\/github\.com\/Vencord\/venmic\//);
  const built = await readFile(new URL(manifest.file, dir));
  assert.equal(createHash("sha256").update(built).digest("hex"), manifest.sha256);
  await readFile(new URL("LICENSE.venmic.txt", dir));
});

test("only an installed NSIS app or a running AppImage updates itself", () => {
  assert.equal(autoUpdateTarget("win32", {}, true), "nsis");
  assert.equal(autoUpdateTarget("linux", { APPIMAGE: "/home/a/Refract.Chat.AppImage" }, true), "appimage");

  assert.equal(autoUpdateTarget("win32", {}, false), null);
  assert.equal(autoUpdateTarget("win32", { PORTABLE_EXECUTABLE_DIR: "C:\\Apps" }, true), null);
  assert.equal(autoUpdateTarget("linux", {}, true), null);
  assert.equal(autoUpdateTarget("darwin", {}, true), null);
  assert.equal(autoUpdateTarget("win32", { REFRACT_DISABLE_AUTO_UPDATE: "1" }, true), null);
});

test("updates come from this repository's GitHub releases", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(pkg.build.publish, [{ provider: "github", owner: "Refract-Chat", repo: "Refract.Chat" }]);
});

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** the alpha of a PNG's top-left pixel; a scanline filter never changes a row's first pixel on the first row */
function topLeftAlpha(png: Buffer): number {
  assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE), "not a PNG");
  const idat: Buffer[] = [];
  let bitDepth = 0;
  let colourType = 0;
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") [bitDepth, colourType] = [data[8], data[9]];
    if (type === "IDAT") idat.push(data);
    at += length + 12;
  }
  assert.deepEqual([bitDepth, colourType], [8, 6], "expected 8-bit RGBA");
  // the filter byte, then R, G, B, A
  return inflateSync(Buffer.concat(idat))[4];
}

/** every PNG inside an .ico (all of its frames are PNG) or an .icns */
function iconFrames(file: Buffer, ext: string): Buffer[] {
  const frames: Buffer[] = [];
  if (ext === ".ico") {
    for (let i = 0; i < file.readUInt16LE(4); i++) {
      const entry = 6 + i * 16;
      const size = file.readUInt32LE(entry + 8);
      const offset = file.readUInt32LE(entry + 12);
      frames.push(file.subarray(offset, offset + size));
    }
  } else if (ext === ".icns") {
    for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
      const data = file.subarray(at + 8, at + file.readUInt32BE(at + 4));
      if (data.subarray(0, 8).equals(PNG_SIGNATURE)) frames.push(data);
    }
  } else {
    frames.push(file);
  }
  return frames;
}

test("the app's icons have a transparent background", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const icons: string[] = [
    pkg.build.win.icon,
    pkg.build.mac.icon,
    pkg.build.linux.icon,
    // the window and tray icons main.ts loads at runtime
    ...pkg.build.extraResources.map((resource: { from: string }) => resource.from),
  ];
  assert.ok(icons.includes("assets/icon-512.png") && icons.includes("assets/grey-icon-512.png"));
  for (const icon of icons) {
    const frames = iconFrames(await readFile(new URL(`../${icon}`, import.meta.url)), path.extname(icon));
    assert.ok(frames.length > 0, `${icon} has no PNG frames`);
    for (const frame of frames) assert.equal(topLeftAlpha(frame), 0, `${icon} has an opaque background`);
  }
});

test("the Linux installer downloads the latest release of the repository the app updates from", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const { owner, repo } = pkg.build.publish[0];
  const script = await readFile(new URL("../scripts/install-linux.sh", import.meta.url), "utf8");
  const feedUrl = script.match(/^FEED_URL="\$\{REFRACT_UPDATE_URL:-(.+)\}"$/m)?.[1];
  assert.equal(feedUrl, `https://github.com/${owner}/${repo}/releases/latest/download`);
});

test("the channel list is read from the repository the app updates from", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const { owner, repo } = pkg.build.publish[0];
  assert.equal(RELEASES_URL, `https://api.github.com/repos/${owner}/${repo}/releases`);
});

test("a build's channel is its version's prerelease, and stable without one", () => {
  assert.equal(versionChannel("1.9.7"), STABLE_CHANNEL);
  assert.equal(versionChannel("1.9.8-develop.412"), "develop");
  assert.equal(versionChannel("1.9.8-main.7"), "main");
  assert.equal(versionChannel("1.3.0-beta"), "beta");
  // any branch builds to its slug, which may start with a digit
  assert.equal(versionChannel("1.9.8-celbugfix.12"), "celbugfix");
  assert.equal(versionChannel("1.9.8-2fa-login.12"), "2fa-login");
  // names that aren't a slug are left on stable
  assert.equal(versionChannel("1.4.1-CelUIFirstPass"), STABLE_CHANNEL);
  assert.equal(versionChannel(`1.9.8-${"a".repeat(64)}.1`), STABLE_CHANNEL);
  assert.equal(versionChannel("not a version"), STABLE_CHANNEL);
});

test("build selection follows the chosen channel, stable when off, and the build's own until set", () => {
  const develop = "1.9.8-develop.412";
  assert.equal(effectiveChannel({ buildSelection: null, updateChannel: null }, "1.9.7"), STABLE_CHANNEL);
  // a develop build installed by hand stays on develop until a choice is made
  assert.equal(effectiveChannel({ buildSelection: null, updateChannel: "main" }, develop), "develop");
  assert.equal(effectiveChannel({ buildSelection: false, updateChannel: "main" }, develop), STABLE_CHANNEL);
  assert.equal(effectiveChannel({ buildSelection: true, updateChannel: "main" }, "1.9.7"), "main");
  assert.equal(effectiveChannel({ buildSelection: true, updateChannel: null }, develop), "develop");
});

test("only a prerelease channel looks past the latest release; moving channel may go back a version", () => {
  assert.deepEqual(updaterOptions("1.9.7", STABLE_CHANNEL), {
    allowPrerelease: false,
    allowDowngrade: false,
    disableDifferentialDownload: false,
  });
  assert.deepEqual(updaterOptions("1.9.7", "develop"), {
    allowPrerelease: true,
    allowDowngrade: true,
    disableDifferentialDownload: true,
  });
  // develop's 1.9.8-develop.412 back to stable's 1.9.7
  assert.deepEqual(updaterOptions("1.9.8-develop.412", STABLE_CHANNEL), {
    allowPrerelease: false,
    allowDowngrade: true,
    disableDifferentialDownload: true,
  });
  // once a build of the chosen channel runs, it only moves forward
  assert.deepEqual(updaterOptions("1.9.8-develop.412", "develop"), {
    allowPrerelease: true,
    allowDowngrade: false,
    disableDifferentialDownload: true,
  });
  // set first, so electron-updater can't switch allowDowngrade back on after it
  assert.equal(Object.keys(updaterOptions("1.9.7", "develop"))[0], "allowPrerelease");
});

test("the release list offers each channel at its newest release, only well-formed ones, and stable first", () => {
  const stable = { id: STABLE_CHANNEL, name: "Stable", version: null, publishedAt: null };
  for (const value of [null, "releases", {}, [], [null, 3, "v1.9.7"]]) {
    assert.deepEqual(parseReleaseList(value), [stable], JSON.stringify(value));
  }
  assert.deepEqual(
    parseReleaseList([
      { tag_name: "v1.9.8-develop.412", prerelease: true, published_at: "2026-10-11T02:00:00Z" },
      { tag_name: "v1.9.8-develop.411", prerelease: true, published_at: "2026-10-10T02:00:00Z" },
      // a version and a prerelease flag that disagree
      { tag_name: "v1.9.8", prerelease: true },
      { tag_name: "v1.9.8-main.3", prerelease: false },
      { tag_name: "v1.9.8; rm -rf", prerelease: false },
      { tag_name: "v1.9.7", prerelease: false, published_at: "2026-10-01T00:00:00Z" },
      { tag_name: "v1.9.6", prerelease: false, published_at: "2026-09-01T00:00:00Z" },
      { tag_name: "1.9.8-celbugfix.3", prerelease: true, published_at: "yesterday" },
    ]),
    [
      { id: STABLE_CHANNEL, name: "Stable", version: "1.9.7", publishedAt: Date.parse("2026-10-01T00:00:00Z") },
      { id: "develop", name: "develop", version: "1.9.8-develop.412", publishedAt: Date.parse("2026-10-11T02:00:00Z") },
      { id: "celbugfix", name: "celbugfix", version: "1.9.8-celbugfix.3", publishedAt: null },
    ],
  );
});

test("a channel is switched only at rest, and switching sets aside an update waiting for restart", () => {
  for (const state of ["idle", "error", "ready"] as const) {
    const status = { state, checkedAt: null, version: "1.3.0", message: "x" } as AppUpdateStatus;
    assert.equal(canSwitchChannel(status), true, state);
  }
  assert.equal(canSwitchChannel({ state: "checking" }), false);
  assert.equal(canSwitchChannel({ state: "downloading", version: "1.3.0", percent: 4 }), false);
  assert.equal(canSwitchChannel({ state: "unsupported" }), false);

  const reset = nextUpdateStatus({ state: "ready", version: "1.3.0" }, { type: "channel-changed" });
  assert.deepEqual(reset, { state: "idle", checkedAt: null });
  assert.equal(canCheckForUpdate(reset!), true);
  assert.equal(nextUpdateStatus({ state: "unsupported" }, { type: "channel-changed" }), null);
});

test("an update is checked for, downloaded, and then waits for the restart", () => {
  let status: AppUpdateStatus = { state: "idle", checkedAt: null };
  const step = (event: Parameters<typeof nextUpdateStatus>[1]) => {
    const next = nextUpdateStatus(status, event);
    if (next) status = next;
    return next;
  };
  assert.equal(canCheckForUpdate(status), true);
  assert.deepEqual(step({ type: "checking" }), { state: "checking" });
  assert.equal(canCheckForUpdate(status), false);
  assert.deepEqual(step({ type: "available", version: "1.3.0" }), {
    state: "downloading",
    version: "1.3.0",
    percent: 0,
  });

  // whole percents only, each reported once, and a check mid-download changes nothing
  assert.deepEqual(step({ type: "progress", percent: 41.7 }), { state: "downloading", version: "1.3.0", percent: 41 });
  assert.equal(step({ type: "progress", percent: 41.9 }), null);
  assert.equal(step({ type: "checking" }), null);
  assert.equal(step({ type: "progress", percent: Number.NaN }), null);

  assert.deepEqual(step({ type: "downloaded", version: "1.3.0" }), { state: "ready", version: "1.3.0" });
  assert.equal(canCheckForUpdate(status), false);
  // Background status updates cannot discard an update waiting for restart.
  for (const event of [{ type: "checking" }, { type: "not-available", at: 1 }] as const) {
    assert.equal(step(event), null);
  }
});

test("an installation error names the downloaded update and allows recovery", () => {
  const ready: AppUpdateStatus = { state: "ready", version: "1.3.0" };
  const failed = nextUpdateStatus(ready, { type: "error", message: "The installer could not start" });
  assert.deepEqual(failed, {
    state: "error",
    version: "1.3.0",
    message: "The installer could not start",
  });
  assert.equal(canCheckForUpdate(failed!), true);
  const checking = nextUpdateStatus(failed!, { type: "checking" });
  assert.deepEqual(checking, { state: "checking" });
  const downloading = nextUpdateStatus(checking!, { type: "available", version: "1.3.0" });
  assert.deepEqual(nextUpdateStatus(downloading!, { type: "downloaded", version: "1.3.0" }), ready);
});

test("a failed check can be retried, and its message is kept short", () => {
  const failed = nextUpdateStatus({ state: "checking" }, { type: "error", message: "x".repeat(5000) });
  assert.equal(failed?.state, "error");
  assert.equal(failed?.state === "error" && failed.message.length, 300);
  assert.equal(canCheckForUpdate(failed!), true);
  assert.deepEqual(nextUpdateStatus({ state: "checking" }, { type: "error", message: "" }), {
    state: "error",
    message: "Update failed",
  });
  assert.deepEqual(nextUpdateStatus({ state: "checking" }, { type: "not-available", at: 5 }), {
    state: "idle",
    checkedAt: 5,
  });
  // an update that was found but refused (e.g. its signature) is named, so the page doesn't blame the connection
  const refused = nextUpdateStatus(
    { state: "downloading", version: "1.6.1", percent: 100 },
    { type: "error", message: "New version 1.6.1 is not signed by the application owner" },
  );
  assert.deepEqual(refused, {
    state: "error",
    message: "New version 1.6.1 is not signed by the application owner",
    version: "1.6.1",
  });
  assert.equal(canCheckForUpdate(refused!), true);
  // a build that can't update never leaves unsupported
  assert.equal(nextUpdateStatus({ state: "unsupported" }, { type: "checking" }), null);
  assert.equal(canCheckForUpdate({ state: "unsupported" }), false);
});

test("badge counts from the page are whole, bounded numbers, and a mention is always unread", () => {
  for (const value of [null, "3", 3, [], { unread: 1 }, { unread: -1, mentions: 0 }, { unread: 1.5, mentions: 0 }]) {
    assert.equal(parseBadgeCounts(value), null);
  }
  assert.deepEqual(parseBadgeCounts({ unread: 4, mentions: 1, extra: "ignored" }), { unread: 4, mentions: 1 });
  assert.deepEqual(parseBadgeCounts({ unread: 0, mentions: 2 }), { unread: 2, mentions: 2 });
  assert.deepEqual(parseBadgeCounts({ unread: 1e12, mentions: 0 }), { unread: 1_000_000, mentions: 0 });
});

test("badges count mentions, show a dot for other unread messages, and name both", () => {
  assert.equal(badgeLabel({ unread: 0, mentions: 0 }), null);
  assert.equal(badgeLabel({ unread: 40, mentions: 0 }), "");
  assert.equal(badgeLabel({ unread: 40, mentions: 3 }), "3");
  assert.equal(badgeLabel({ unread: 40, mentions: 10 }), "9+");
  assert.equal(badgeDescription({ unread: 0, mentions: 0 }), "Refract.Chat");
  assert.equal(badgeDescription({ unread: 5, mentions: 1 }), "Refract.Chat - 1 mention, 5 unread");
});

// premultiplied BGRA, as nativeImage takes it
const pixelAt = (pixels: Buffer, size: number, x: number, y: number) => {
  const index = (y * size + x) * 4;
  return { b: pixels[index], g: pixels[index + 1], r: pixels[index + 2], a: pixels[index + 3] };
};

test("the taskbar badge is a red circle with white figures, or a smaller dot", () => {
  for (const size of [16, 24, 32]) {
    const badge = drawBadge("3", size);
    assert.equal(badge.length, size * size * 4);
    assert.equal(pixelAt(badge, size, 0, 0).a, 0, "the corners stay clear");
    const edge = pixelAt(badge, size, 1, Math.floor(size / 2));
    assert.ok(edge.r > 150 && edge.g < 90 && edge.a > 150, "the circle runs to the edge");
    // the red has little green, so green marks the white figure, anti-aliased edges included
    let figure = 0;
    for (let index = 0; index < badge.length; index += 4) {
      if (badge[index + 1] > 160) figure++;
    }
    assert.ok(figure > size, `the figure is drawn (${figure} pixels at ${size}px)`);

    const dot = drawBadge("", size);
    assert.equal(pixelAt(dot, size, 1, Math.floor(size / 2)).a, 0, "a dot is smaller than a count");
    const middle = pixelAt(dot, size, Math.floor(size / 2), Math.floor(size / 2));
    assert.deepEqual(middle, { b: 0x3b, g: 0x3b, r: 0xd0, a: 255 });
  }
});

test("the tray icon gets a dot in its corner only while something is unread", () => {
  const size = 32;
  const icon = Buffer.alloc(size * size * 4, 200);
  assert.deepEqual(drawTrayBadge(icon, size, { unread: 0, mentions: 0 }), icon);

  const mentioned = drawTrayBadge(icon, size, { unread: 3, mentions: 1 });
  assert.deepEqual(pixelAt(mentioned, size, 2, 2), { b: 200, g: 200, r: 200, a: 200 }, "the rest is untouched");
  const dot = pixelAt(mentioned, size, size - 9, size - 9);
  assert.ok(dot.r > 200 && dot.g < 80 && dot.a === 255);
  // a ring of the icon is cleared around the dot
  const ring = pixelAt(mentioned, size, size - 18, size - 9);
  assert.ok(ring.a < 60, `ring alpha ${ring.a}`);

  const unread = drawTrayBadge(icon, size, { unread: 3, mentions: 0 });
  assert.equal(pixelAt(unread, size, size - 18, size - 9).a, 200, "plain unread gets a smaller dot");
  assert.deepEqual(icon, Buffer.alloc(size * size * 4, 200), "the icon passed in is not changed");
});

test("the tray blinks a set number of times, ends shown, and stops when asked", () => {
  let tick: (() => void) | null = null;
  const cleared: unknown[] = [];
  const timers = {
    setInterval: (callback: () => void) => {
      tick = callback;
      return "handle";
    },
    clearInterval: (handle: unknown) => {
      cleared.push(handle);
      tick = null;
    },
  };
  const shown: boolean[] = [];
  const blinker = new TrayBlinker((visible) => shown.push(visible), timers);

  blinker.start();
  assert.equal(blinker.blinking, true);
  while (tick) (tick as () => void)();
  assert.equal(shown.length, TRAY_BLINKS * 2);
  assert.deepEqual(shown.slice(0, 4), [false, true, false, true]);
  assert.equal(shown[shown.length - 1], true);
  assert.equal(blinker.blinking, false);

  shown.length = 0;
  blinker.start();
  (tick as unknown as () => void)();
  blinker.start();
  assert.equal(cleared.length, 2, "starting again replaces the running blink");
  blinker.stop();
  assert.deepEqual(shown, [false, true]);
  assert.equal(blinker.blinking, false);
  blinker.stop();
  assert.deepEqual(shown, [false, true], "stopping when not blinking changes nothing");
});

test("the system's regional date format is read per platform and reaches the page as a locale and a clock", async () => {
  // Windows: the short time pattern says which clock; quoted text is literal
  assert.equal(windowsHourCycle("h:mm tt"), "h12");
  assert.equal(windowsHourCycle("HH:mm"), "h23");
  assert.equal(windowsHourCycle("H.mm 'h'"), "h23");
  assert.equal(windowsHourCycle("'H' mm"), null);
  const query = ["", "HKEY_CURRENT_USER/Control Panel/International", "    sShortTime    REG_SZ    HH:mm", ""].join(
    "\n",
  );
  assert.equal(registryValue(query, "sShortTime"), "HH:mm");
  assert.equal(registryValue(query, "sShortDate"), null);

  // Linux: LC_ALL, then LC_TIME; "C" names no place
  assert.equal(posixTimeLocale({ LC_TIME: "en_AU.UTF-8", LANG: "en_US.UTF-8" }), "en-AU");
  assert.equal(posixTimeLocale({ LC_ALL: "de_DE@euro", LC_TIME: "en_AU.UTF-8" }), "de-DE");
  assert.equal(posixTimeLocale({ LC_TIME: "C" }), null);
  assert.equal(posixTimeLocale({ LANG: "en_US.UTF-8" }), null);

  const source = { env: {}, systemLocale: () => "en-AU", macDefault: () => false };
  assert.deepEqual(await readSystemDateFormat({ ...source, platform: "win32", shortTime: async () => "HH:mm" }), {
    locale: "en-AU",
    hourCycle: "h23",
  });
  // a registry that cannot be read still leaves the region's own format
  assert.deepEqual(await readSystemDateFormat({ ...source, platform: "win32", shortTime: async () => null }), {
    locale: "en-AU",
    hourCycle: null,
  });
  assert.deepEqual(
    await readSystemDateFormat({
      ...source,
      platform: "darwin",
      macDefault: (key) => key === "AppleICUForce24HourTime",
    }),
    { locale: "en-AU", hourCycle: "h23" },
  );
  assert.deepEqual(await readSystemDateFormat({ ...source, platform: "linux", env: { LC_TIME: "en_GB.UTF-8" } }), {
    locale: "en-GB",
    hourCycle: null,
  });
  // nothing usable: no argument, so the page is left alone
  const unusable = [
    () => "",
    () => "not a locale",
    () => {
      throw new Error("not ready");
    },
  ];
  for (const systemLocale of unusable) {
    assert.equal(await readSystemDateFormat({ ...source, platform: "linux", systemLocale }), null);
  }
  assert.deepEqual(dateFormatArgument(DATE_FORMAT_ARG, null), []);

  // the preload reads it back from its arguments, and passes on nothing else
  const preload = await readFile(new URL("./preload/preload.cjs", import.meta.url), "utf8");
  const exposedWith = (argv: string[]) => {
    let api: Record<string, any> = {};
    runInNewContext(preload, {
      window: {},
      require: () => ({
        contextBridge: { exposeInMainWorld: (_name: string, exposed: Record<string, any>) => (api = exposed) },
        ipcRenderer: { on: () => {} },
      }),
      process: { platform: "win32", argv },
    });
    // through JSON, as the object belongs to the preload's own context
    return JSON.parse(JSON.stringify(api.dateFormat));
  };
  const argument = dateFormatArgument(DATE_FORMAT_ARG, { locale: "en-AU", hourCycle: "h23" });
  assert.deepEqual(exposedWith(["app.exe", "--type=renderer", ...argument]), { locale: "en-AU", hourCycle: "h23" });
  assert.deepEqual(exposedWith(dateFormatArgument(DATE_FORMAT_ARG, { locale: "de-DE", hourCycle: null })), {
    locale: "de-DE",
    hourCycle: null,
  });
  assert.deepEqual(exposedWith([`${DATE_FORMAT_ARG}en-AU;h99`]), { locale: "en-AU", hourCycle: null });
  assert.equal(exposedWith([`${DATE_FORMAT_ARG}<script>`]), null);
  assert.equal(exposedWith(["app.exe"]), null);
});

// ---- local control (Stream Deck Control) ----

test("local control is off unless saved on, and is saved with this computer's settings", async (t) => {
  for (const text of [null, "{}", '{"localControl":"true"}', '{"localControl":1}']) {
    assert.equal(parseDesktopSettings(text).localControl, false, String(text));
  }
  assert.equal(parseDesktopSettings('{"localControl":true}').localControl, true);

  const directory = await mkdtemp(path.join(tmpdir(), "refract-local-control-setting-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "desktop-settings.json");
  const first = new DesktopSettingsStore(file);
  assert.equal(first.localControl, false);
  first.setLocalControl(true);
  assert.equal(new DesktopSettingsStore(file).localControl, true);
  assert.equal(new DesktopSettingsStore(file).closeToTray, false, "the other settings are kept as they were");
  first.setLocalControl(false);
  assert.equal(new DesktopSettingsStore(file).localControl, false);
});

test("the discovery file is at one path for every build, and says only where to connect and who wrote it", () => {
  // the profile folder, as main.ts fixes app.getPath("userData") on each: the paths
  // website/src/docs/extend/local-control.md gives clients
  assert.equal(
    discoveryFilePath("C:\\Users\\cel\\AppData\\Roaming\\@refract-chat\\electron", path.win32.join),
    "C:\\Users\\cel\\AppData\\Roaming\\@refract-chat\\electron\\local-control.json",
  );
  assert.equal(
    discoveryFilePath("/Users/cel/Library/Application Support/@refract-chat/electron", path.posix.join),
    "/Users/cel/Library/Application Support/@refract-chat/electron/local-control.json",
  );
  assert.equal(
    discoveryFilePath("/home/cel/.config/@refract-chat/electron", path.posix.join),
    "/home/cel/.config/@refract-chat/electron/local-control.json",
  );

  const token = createToken(() => Buffer.alloc(32, 7));
  const contents = discoveryFileContents(53540, token, 13696);
  assert.deepEqual(JSON.parse(contents), { version: 1, port: 53540, token, pid: 13696 });

  // only the process that wrote it takes it away: another copy of the app may have replaced it since
  assert.equal(ownsDiscoveryFile(contents, 13696), true);
  assert.equal(ownsDiscoveryFile(contents, 13697), false);
  for (const text of [null, "", "not json", "null", "[]", '{"pid":"13696"}', "{}"]) {
    assert.equal(ownsDiscoveryFile(text, 13696), false, String(text));
  }
});

test("a local control token is 32 random bytes, and only the whole of it matches", () => {
  const asked: number[] = [];
  const token = createToken((bytes) => {
    asked.push(bytes);
    return Buffer.from(Array.from({ length: bytes }, (_value, index) => index * 7));
  });
  assert.deepEqual(asked, [32]);
  assert.equal(token.length, 43);
  assert.match(token, TOKEN_PATTERN);
  assert.doesNotMatch(token, /[+/=]/, "base64url, with no padding");

  assert.equal(tokenMatches(token, token), true);
  for (const given of [
    token.slice(0, -1),
    `${token}A`,
    token.toLowerCase(),
    `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`,
    "",
    "A".repeat(43),
    null,
    undefined,
    42,
    [token],
    { token },
  ]) {
    assert.equal(tokenMatches(given, token), false, JSON.stringify(given));
  }
  // with no token of its own, as while stopped, nothing matches: not even nothing
  assert.equal(tokenMatches("", ""), false);
  assert.equal(tokenMatches("short", "short"), false);
});

test("a connection's first message must be a hello with this app's version and token, checked in that order", () => {
  const token = createToken(() => Buffer.alloc(32, 9));
  const hello = (fields: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "hello", version: LOCAL_CONTROL_VERSION, token, ...fields });

  assert.deepEqual(checkHello(hello({ client: { name: "RefractDeck", version: "0.1.0.0" } }), token), {
    accepted: true,
    client: "RefractDeck 0.1.0.0",
  });
  // who it says it is goes to the log alone, where it can neither be long nor start a line of its own
  assert.deepEqual(checkHello(hello(), token), { accepted: true, client: "unnamed" });
  assert.deepEqual(checkHello(hello({ client: "RefractDeck" }), token), { accepted: true, client: "unnamed" });
  assert.deepEqual(
    checkHello(hello({ client: { name: "Deck\r\n[local control] forged\u001b[2J", version: 7 } }), token),
    { accepted: true, client: "Deck[local control] forged[2J" },
  );
  const long = checkHello(hello({ client: { name: "n".repeat(500), version: "v".repeat(500) } }), token);
  assert.equal(long.accepted && long.client.length, 81);

  // not a hello at all: not text, not JSON, not an object, another type, or no token to check
  for (const text of [
    null,
    "",
    "not json",
    "null",
    "[]",
    '"hello"',
    JSON.stringify({ type: "command", id: 1, action: "leaveCall" }),
    JSON.stringify({ type: "hello", version: 1 }),
    hello({ token: 12345 }),
    hello({ token: [token] }),
  ]) {
    assert.deepEqual(checkHello(text, token), { accepted: false, code: 4400, reason: "bad request" }, String(text));
  }
  // a version this app does not speak is refused as such, whatever the token
  for (const version of [0, 2, 99, "1", null, undefined, 1.5]) {
    for (const given of [token, "A".repeat(43)]) {
      assert.deepEqual(checkHello(hello({ version, token: given }), token), {
        accepted: false,
        code: 4400,
        reason: "unsupported version",
      });
    }
  }
  for (const given of ["A".repeat(43), "", token.slice(1), `${token} `]) {
    assert.deepEqual(checkHello(hello({ token: given }), token), {
      accepted: false,
      code: 4401,
      reason: "unauthorized",
    });
  }
  assert.deepEqual(readyMessage("1.9.11"), {
    type: "ready",
    version: 1,
    app: { name: "Refract.Chat", version: "1.9.11" },
  });
});

test("every command is checked before the page hears of it: its action, then its parameters", () => {
  const command = (fields: Record<string, unknown>) =>
    parseCommand(JSON.stringify({ type: "command", id: 7, ...fields }));
  const accepted = (fields: Record<string, unknown>) => {
    const parsed = command(fields);
    assert.ok(parsed && "command" in parsed, JSON.stringify(fields));
    assert.equal(parsed.id, 7);
    return parsed.command;
  };
  const refused = (fields: Record<string, unknown>) => {
    const parsed = command(fields);
    assert.ok(parsed && "refusal" in parsed, JSON.stringify(fields));
    assert.equal(parsed.id, 7);
    assert.equal(typeof parsed.refusal.message, "string");
    return parsed.refusal.error;
  };

  // every action of the protocol, reduced to the parameters it has: nothing else a client sent reaches the page
  const extra = { token: "secret", also: [1, 2, 3] };
  assert.deepEqual(accepted({ action: "joinChannel", channelId: 12, ...extra }), {
    action: "joinChannel",
    channelId: 12,
  });
  assert.deepEqual(accepted({ action: "joinChannel", channelId: 0 }), { action: "joinChannel", channelId: 0 });
  for (const action of ["leaveCall", "stopSound", "openNotifications"]) {
    assert.deepEqual(accepted({ action, value: true, channelId: 3, ...extra }), { action });
  }
  for (const action of ["setMute", "setDeafen", "setStream", "setCamera"]) {
    for (const value of [true, false, "toggle"]) {
      assert.deepEqual(accepted({ action, value, ...extra }), { action, value });
    }
    for (const value of [undefined, null, "true", "on", 1, 0, {}, []]) {
      assert.equal(refused({ action, value }), "invalid_request", `${action} ${JSON.stringify(value)}`);
    }
  }
  for (const value of ["voiceActivity", "pushToTalk", "toggle"]) {
    assert.deepEqual(accepted({ action: "setInputMode", value, ...extra }), { action: "setInputMode", value });
  }
  for (const value of [undefined, true, "shouting", "pushtotalk", 1]) {
    assert.equal(refused({ action: "setInputMode", value }), "invalid_request", JSON.stringify(value));
  }
  for (const action of ["pushToTalk", "pushToMute"]) {
    for (const pressed of [true, false]) assert.deepEqual(accepted({ action, pressed, ...extra }), { action, pressed });
    for (const pressed of [undefined, null, "true", 1, 0]) {
      assert.equal(refused({ action, pressed }), "invalid_request", `${action} ${JSON.stringify(pressed)}`);
    }
  }
  // a sound is named by its server and its id together, and never by one of them
  assert.deepEqual(accepted({ action: "playSound", serverId: 1, soundId: 7, ...extra }), {
    action: "playSound",
    serverId: 1,
    soundId: 7,
  });
  for (const ids of [
    {},
    { soundId: 7 },
    { serverId: 1 },
    { serverId: "1", soundId: 7 },
    { serverId: 1, soundId: 7.5 },
  ]) {
    assert.equal(refused({ action: "playSound", ...ids }), "invalid_request", JSON.stringify(ids));
  }
  for (const channelId of [undefined, null, "12", -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, {}]) {
    assert.equal(refused({ action: "joinChannel", channelId }), "invalid_request", String(channelId));
  }

  // an action the protocol does not have is refused as that, before anything about its parameters
  for (const action of ["noSuchAction", "setmute", "", "toString", "constructor", "__proto__", "getToken"]) {
    assert.equal(refused({ action, value: "nonsense" }), "unknown_action", action);
  }
  for (const action of [undefined, null, 7, ["setMute"], { action: "setMute" }]) {
    assert.equal(refused({ action, value: true }), "invalid_request", JSON.stringify(action));
  }

  // not JSON, not a command, or with no whole-number id to answer it by: ignored, never answered
  for (const text of [
    null,
    "",
    "not json",
    "null",
    "[]",
    JSON.stringify({ type: "hello", version: 1, token: "x" }),
    JSON.stringify({ id: 1, action: "leaveCall" }),
    JSON.stringify({ type: "command", action: "leaveCall" }),
    JSON.stringify({ type: "command", id: "1", action: "leaveCall" }),
    JSON.stringify({ type: "command", id: -1, action: "leaveCall" }),
    JSON.stringify({ type: "command", id: 1.5, action: "leaveCall" }),
    JSON.stringify({ type: "command", id: null, action: "leaveCall" }),
  ]) {
    assert.equal(parseCommand(text), null, String(text));
  }
  assert.deepEqual(parseCommand(JSON.stringify({ type: "command", id: 0, action: "leaveCall" })), {
    id: 0,
    command: { action: "leaveCall" },
  });
});

test("a command is answered in the protocol's shape, and the page may only give the refusals that are its own", () => {
  assert.deepEqual(resultMessage(7, { ok: true }), { type: "result", id: 7, ok: true });
  assert.deepEqual(resultMessage(7, { ok: false, error: "not_in_call", message: "Not connected to a call" }), {
    type: "result",
    id: 7,
    ok: false,
    error: "not_in_call",
    message: "Not connected to a call",
  });
  assert.deepEqual(resultMessage(7, { ok: false, error: "failed" }), {
    type: "result",
    id: 7,
    ok: false,
    error: "failed",
  });
  const long = resultMessage(7, { ok: false, error: "failed", message: "m".repeat(5000) }) as { message: string };
  assert.equal(long.message.length, MAX_RESULT_MESSAGE_LENGTH);

  assert.deepEqual(checkPageResult({ requestId: 3, ok: true, error: "forbidden", message: "ignored" }), {
    requestId: 3,
    result: { ok: true },
  });
  for (const error of [
    "not_ready",
    "not_in_call",
    "wrong_input_mode",
    "unknown_channel",
    "unknown_sound",
    "wrong_server",
    "forbidden",
    "failed",
  ] as const) {
    assert.deepEqual(checkPageResult({ requestId: 3, ok: false, error, message: "why" }), {
      requestId: 3,
      result: { ok: false, error, message: "why" },
    });
  }
  // refusals that are the main process's to give, or no refusal at all, reach a client as "failed"
  for (const error of ["unknown_action", "invalid_request", "timeout", "made_up", "", null, undefined, 7, {}]) {
    assert.deepEqual(checkPageResult({ requestId: 3, ok: false, error }), {
      requestId: 3,
      result: { ok: false, error: "failed" },
    });
  }
  assert.deepEqual(checkPageResult({ requestId: 3, ok: "true" }), {
    requestId: 3,
    result: { ok: false, error: "failed" },
  });
  for (const value of [
    null,
    undefined,
    "ok",
    3,
    [],
    {},
    { ok: true },
    { requestId: "3", ok: true },
    { requestId: -1 },
  ]) {
    assert.equal(checkPageResult(value), null, JSON.stringify(value));
  }
});

test("the state a page reports is rebuilt from checked fields, and anything else is the signed-out state", () => {
  assert.deepEqual(SIGNED_OUT_STATE, {
    signedIn: false,
    call: null,
    muted: false,
    deafened: false,
    streaming: false,
    camera: false,
    inputMode: "voiceActivity",
    pushToTalkActive: false,
    pushToMuteActive: false,
    soundboard: null,
    unread: 0,
    mentions: 0,
    speaking: [],
  });
  const reported = {
    signedIn: true,
    call: { channelId: 12, channelName: "Gaming Lounge", serverId: 1, serverName: "Refract HQ", status: "connected" },
    muted: true,
    deafened: false,
    streaming: true,
    camera: false,
    inputMode: "voiceActivity",
    pushToTalkActive: false,
    pushToMuteActive: true,
    soundboard: { serverId: 1, playingSoundId: 7 },
    unread: 4,
    mentions: 1,
    speaking: ["a41f0c", "user:refract.example:77be12"],
  };
  assert.deepEqual(checkState(reported), reported);
  // nothing the protocol does not name is passed on: not a message, a person or a token
  const leaky = checkState({
    ...reported,
    token: "secret",
    lastMessage: { text: "hi", from: "alice" },
    call: { ...reported.call, members: ["alice"], token: "secret" },
    soundboard: { ...reported.soundboard, url: "https://example.test" },
  });
  assert.deepEqual(leaky, reported);

  // not a page saying someone is signed in: the signed-out state, whole, whatever else it said
  for (const value of [
    null,
    undefined,
    "state",
    7,
    [],
    {},
    { ...reported, signedIn: false },
    { ...reported, signedIn: "true" },
    { ...reported, signedIn: 1 },
  ]) {
    assert.equal(checkState(value), SIGNED_OUT_STATE, JSON.stringify(value));
  }

  // a call that is not one is no call, and takes its soundboard and holds with it
  for (const call of [
    null,
    "call",
    { ...reported.call, channelId: "12" },
    { ...reported.call, channelId: -1 },
    { ...reported.call, channelName: "" },
    { ...reported.call, channelName: 12 },
    { ...reported.call, status: "ringing" },
    { ...reported.call, status: undefined },
  ]) {
    const state = checkState({ ...reported, call });
    assert.equal(state.call, null, JSON.stringify(call));
    assert.equal(state.soundboard, null);
    assert.equal(state.pushToMuteActive, false);
  }
  // a private call has no server, and no server's name
  assert.deepEqual(checkState({ ...reported, call: { ...reported.call, serverId: null, serverName: "Leaked" } }).call, {
    channelId: 12,
    channelName: "Gaming Lounge",
    serverId: null,
    serverName: null,
    status: "connected",
  });
  assert.equal(checkState({ ...reported, call: { ...reported.call, serverName: 7 } }).call?.serverName, null);
  assert.equal(
    checkState({ ...reported, call: { ...reported.call, channelName: "n".repeat(500) } }).call?.channelName.length,
    MAX_NAME_LENGTH,
  );

  // a soundboard only in the shape the protocol gives it: in a connected call, naming that call's server
  for (const soundboard of [
    null,
    true,
    "1",
    [],
    {},
    { serverId: "1", playingSoundId: null },
    { serverId: 2, playingSoundId: null },
    { playingSoundId: 7 },
  ]) {
    assert.equal(checkState({ ...reported, soundboard }).soundboard, null, JSON.stringify(soundboard));
  }
  for (const status of ["connecting", "reconnecting"]) {
    assert.equal(checkState({ ...reported, call: { ...reported.call, status } }).soundboard, null, status);
  }
  for (const playingSoundId of [undefined, "7", -1, 1.5, {}]) {
    assert.deepEqual(checkState({ ...reported, soundboard: { serverId: 1, playingSoundId } }).soundboard, {
      serverId: 1,
      playingSoundId: null,
    });
  }

  // each hold only in a connected call, in the input mode it belongs to
  const held = { ...reported, pushToTalkActive: true, pushToMuteActive: true };
  assert.deepEqual(
    [checkState(held).pushToTalkActive, checkState(held).pushToMuteActive],
    [false, true],
    "voice activity: push to mute alone",
  );
  const talking = checkState({ ...held, inputMode: "pushToTalk" });
  assert.deepEqual([talking.pushToTalkActive, talking.pushToMuteActive], [true, false]);
  const joining = checkState({ ...held, call: { ...reported.call, status: "connecting" } });
  assert.deepEqual([joining.pushToTalkActive, joining.pushToMuteActive], [false, false]);
  assert.equal(checkState({ ...reported, inputMode: "shouting" }).inputMode, "voiceActivity");

  // the two counts are whole numbers of zero or more, whatever was sent
  for (const [sent, kept] of [
    [4, 4],
    [0, 0],
    [-3, 0],
    [2.9, 2],
    ["4", 0],
    [null, 0],
    [NaN, 0],
    [Infinity, 0],
    [Number.MAX_SAFE_INTEGER * 4, Number.MAX_SAFE_INTEGER],
  ] as const) {
    const state = checkState({ ...reported, unread: sent, mentions: sent });
    assert.deepEqual([state.unread, state.mentions], [kept, kept], String(sent));
  }
  for (const flag of ["muted", "deafened", "streaming", "camera"] as const) {
    assert.equal(checkState({ ...reported, [flag]: "true" })[flag], false, flag);
    assert.equal(checkState({ ...reported, [flag]: 1 })[flag], false, flag);
  }

  // who is talking: ids, each once, at most as many as there can be people, and nothing else
  const speakingOf = (speaking: unknown, changes: Record<string, unknown> = {}) =>
    checkState({ ...reported, ...changes, speaking }).speaking;
  assert.deepEqual(speakingOf(["a", "b", "a", 7, null, "", "c".repeat(MAX_PERSON_ID_LENGTH + 1), { id: "d" }, "e"]), [
    "a",
    "b",
    "e",
  ]);
  assert.equal(speakingOf(["c".repeat(MAX_PERSON_ID_LENGTH)]).length, 1);
  for (const value of [undefined, null, "a41f0c", 7, { 0: "a41f0c" }]) {
    assert.deepEqual(speakingOf(value), [], JSON.stringify(value));
  }
  const crowd = Array.from({ length: MAX_PEOPLE + 20 }, (_, index) => `person-${index}`);
  assert.deepEqual(speakingOf(crowd), crowd.slice(0, MAX_PEOPLE));
  // nobody is talking outside a connected call
  for (const status of ["connecting", "reconnecting"]) {
    assert.deepEqual(speakingOf(["a41f0c"], { call: { ...reported.call, status } }), [], status);
  }
  assert.deepEqual(speakingOf(["a41f0c"], { call: null }), []);
  assert.deepEqual(speakingOf(["a41f0c"], { call: { ...reported.call, status: "talking" } }), []);
  assert.deepEqual(speakingOf(["a41f0c"], { signedIn: false }), []);
});

test("the people a page reports are checked one by one, in a connected call alone, and kept within the protocol's limits", () => {
  const connected = checkState({
    signedIn: true,
    call: { channelId: 12, channelName: "Gaming Lounge", serverId: 1, serverName: "Refract HQ", status: "connected" },
  });
  const png = (body = "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAA") => `data:image/png;base64,${body}`;
  const alice = { id: "a41f0c", name: "Alice", self: false, shape: "circle", avatar: png() };
  const celzor = { id: "user:refract.example:77be12", name: "Celzor", self: true, shape: "squircle", avatar: null };
  assert.deepEqual(checkPeople([alice, celzor], connected), [alice, celzor]);

  // nothing the protocol does not name is passed on: no user id, username, guid, presence or call state of anyone
  assert.deepEqual(
    checkPeople(
      [
        { ...alice, userId: 4, username: "alice", guid: "user:a.example:1", status: "online", muted: true },
        { ...celzor, camera: true, streaming: true, deafened: true, token: "secret" },
      ],
      connected,
    ),
    [alice, celzor],
  );

  // nobody outside a connected call, and nothing from a page that is not a list
  for (const status of ["connecting", "reconnecting"] as const) {
    assert.deepEqual(checkPeople([alice], { ...connected, call: { ...connected.call!, status } }), [], status);
  }
  assert.deepEqual(checkPeople([alice], { ...connected, call: null }), []);
  assert.deepEqual(checkPeople([alice], SIGNED_OUT_STATE), []);
  for (const value of [null, undefined, "people", 7, {}, { people: [alice] }]) {
    assert.deepEqual(checkPeople(value, connected), [], JSON.stringify(value));
  }

  // someone with no id that could name them, an id already listed, or no name, is left out
  const long = "i".repeat(MAX_PERSON_ID_LENGTH);
  assert.deepEqual(
    checkPeople(
      [
        null,
        "Alice",
        [alice],
        { ...alice, id: undefined },
        { ...alice, id: 7 },
        { ...alice, id: "" },
        { ...alice, id: `${long}x` },
        { ...alice, id: long },
        alice,
        { ...alice, name: "Alice again" },
        { ...alice, id: "no-name", name: undefined },
        { ...alice, id: "empty-name", name: "" },
        { ...alice, id: "number-name", name: 42 },
      ],
      connected,
    ).map((person) => [person.id, person.name]),
    [
      [long, "Alice"],
      ["a41f0c", "Alice"],
    ],
  );
  // a long name is clipped, not left out
  assert.equal(checkPeople([{ ...alice, name: "n".repeat(500) }], connected)[0].name, "n".repeat(MAX_NAME_LENGTH));

  // this user, and nobody else: only a page saying true, and only the first it says it of
  assert.deepEqual(
    checkPeople(
      [
        { ...alice, id: "1", self: "true" },
        { ...alice, id: "2", self: 1 },
        { ...alice, id: "3", self: true },
        { ...alice, id: "4", self: true },
        { ...alice, id: "5" },
      ],
      connected,
    ).map((person) => person.self),
    [false, false, true, false, false],
  );

  // the four shapes; anything else is a circle
  assert.deepEqual(
    checkPeople(
      ["circle", "square", "squircle", "hexagon", "star", "", null, 3, "constructor", "Circle"].map((shape, index) => ({
        ...alice,
        id: String(index),
        shape,
      })),
      connected,
    ).map((person) => person.shape),
    ["circle", "square", "squircle", "hexagon", "circle", "circle", "circle", "circle", "circle", "circle"],
  );

  // a picture only as a PNG of its own, never a link or anything else, and within the limit
  const pictureOf = (avatar: unknown) => checkPeople([{ ...alice, avatar }], connected)[0].avatar;
  const fits = png("A".repeat(MAX_AVATAR_LENGTH - png("").length));
  assert.equal(fits.length, MAX_AVATAR_LENGTH);
  assert.equal(pictureOf(fits), fits);
  assert.equal(pictureOf(png("QUJD")), png("QUJD"));
  assert.equal(pictureOf(png("QUI=")), png("QUI="));
  assert.equal(pictureOf(png("QQ==")), png("QQ=="));
  for (const avatar of [
    `${fits}A`,
    "https://refract.example/api/v1/media/user_icon/1",
    "//refract.example/avatar.png",
    "file:///C:/Users/someone/avatar.png",
    "blob:refract://app/7a1d",
    "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    "data:image/png,rawbytes",
    "data:image/png;base64,",
    `${png()}"`,
    `${png()}" onerror="alert(1)`,
    `${png()}'`,
    `${png()})`,
    `${png()}
`,
    `${png()} `,
    png("QQ==="),
    png("QQ=A"),
    `DATA:IMAGE/PNG;BASE64,QUJD`,
    7,
    { url: png() },
    undefined,
  ]) {
    assert.equal(pictureOf(avatar), null, String(avatar).slice(0, 80));
  }

  // at most as many as the protocol allows
  const crowd = Array.from({ length: MAX_PEOPLE + 50 }, (_, index) => ({ ...alice, id: `person-${index}` }));
  const listed = checkPeople(crowd, connected);
  assert.equal(listed.length, MAX_PEOPLE);
  assert.equal(listed[MAX_PEOPLE - 1].id, `person-${MAX_PEOPLE - 1}`);
});

test("the channel and sound lists a page reports are checked entry by entry and kept within the protocol's limits", () => {
  assert.deepEqual(
    checkChannels([
      {
        id: 1,
        name: "Refract HQ",
        channels: [{ id: 11, name: "General", category: "Voice Channels" }],
        members: ["alice"],
      },
      { id: 2, name: "Friends", channels: [{ id: 21, name: "Hangout", category: null, token: "secret" }] },
    ]),
    [
      { id: 1, name: "Refract HQ", channels: [{ id: 11, name: "General", category: "Voice Channels" }] },
      { id: 2, name: "Friends", channels: [{ id: 21, name: "Hangout", category: null }] },
    ],
  );
  for (const value of [null, undefined, "servers", 7, {}, { servers: [] }]) {
    assert.deepEqual(checkChannels(value), [], JSON.stringify(value));
    assert.deepEqual(checkSounds(value), [], JSON.stringify(value));
  }

  // malformed servers and channels are left out; a channel's id is its own among every server
  assert.deepEqual(
    checkChannels([
      null,
      "server",
      { id: "1", name: "Text id", channels: [] },
      { id: -1, name: "Negative", channels: [] },
      { id: 3, name: "", channels: [] },
      { id: 4, channels: [] },
      { id: 5, name: "No channels" },
      { id: 5, name: "Listed twice", channels: [{ id: 51, name: "Lost" }] },
      {
        id: 6,
        name: "Mixed",
        channels: [
          null,
          { id: 61, name: "Kept", category: "" },
          { id: 61, name: "Repeated" },
          { id: "62", name: "Text id" },
          { id: 63, name: "" },
          { id: 64, name: 64 },
          { id: 65, name: "Odd category", category: 7 },
        ],
      },
      {
        id: 7,
        name: "Later",
        channels: [
          { id: 61, name: "Another server's id" },
          { id: 71, name: "Own" },
        ],
      },
    ]),
    [
      { id: 5, name: "No channels", channels: [] },
      {
        id: 6,
        name: "Mixed",
        channels: [
          { id: 61, name: "Kept", category: null },
          { id: 65, name: "Odd category", category: null },
        ],
      },
      { id: 7, name: "Later", channels: [{ id: 71, name: "Own", category: null }] },
    ],
  );

  // oversized: at most so many servers, so many under each, and names of 100 characters
  const many = Array.from({ length: MAX_SERVERS + 50 }, (_value, index) => ({
    id: index,
    name: `Server ${index} ${"x".repeat(300)}`,
    channels: Array.from({ length: index === 0 ? MAX_CHANNELS_PER_SERVER + 100 : 1 }, (_each, at) => ({
      id: index * 1000 + at,
      name: "c".repeat(300),
      category: "g".repeat(300),
    })),
    sounds: Array.from({ length: index === 0 ? MAX_SOUNDS_PER_SERVER + 100 : 1 }, (_each, at) => ({
      id: at,
      name: "s".repeat(300),
      emoji: "e".repeat(300),
      category: "g".repeat(300),
    })),
  }));
  const channels = checkChannels(many);
  assert.equal(channels.length, MAX_SERVERS);
  assert.equal(channels[0].channels.length, MAX_CHANNELS_PER_SERVER);
  assert.equal(channels[0].name.length, MAX_NAME_LENGTH);
  assert.equal(channels[0].channels[0].name.length, MAX_NAME_LENGTH);
  assert.equal(channels[0].channels[0].category?.length, MAX_NAME_LENGTH);
  const sounds = checkSounds(many);
  assert.equal(sounds.length, MAX_SERVERS);
  assert.equal(sounds[0].sounds.length, MAX_SOUNDS_PER_SERVER);
  assert.equal(sounds[0].sounds[0].name.length, MAX_NAME_LENGTH);
  assert.equal(sounds[0].sounds[0].emoji?.length, MAX_EMOJI_LENGTH);
  assert.equal(sounds[0].sounds[0].category?.length, MAX_NAME_LENGTH);
  // a name is never cut in the middle of a character
  const [{ name: clipped }] = checkChannels([
    { id: 1, name: `${"n".repeat(MAX_NAME_LENGTH - 1)}\u{1F4E3}`, channels: [] },
  ]);
  assert.equal(clipped, "n".repeat(MAX_NAME_LENGTH - 1));

  // a sound's id is its own only within its server: two servers may each have a sound 7, one server may not
  assert.deepEqual(
    checkSounds([
      {
        id: 1,
        name: "Refract HQ",
        sounds: [
          { id: 7, name: "Airhorn", emoji: "\u{1F4E3}", category: "Memes", url: "https://example.test/a.ogg" },
          { id: 7, name: "Airhorn again" },
          { id: 8, name: "Custom", emoji: "custom:12", category: null },
          { id: 9, name: "Plain", emoji: "", category: 3 },
          { id: 10, name: "No emoji" },
          { id: 11, name: "Odd emoji", emoji: 12 },
          { id: "12", name: "Text id" },
          { id: 13, name: "" },
        ],
      },
      { id: 2, name: "Federated", sounds: [{ id: 7, name: "Ba Dum Tss", emoji: "\u{1F941}", category: null }] },
      { id: 3, name: "Empty", sounds: [] },
    ]),
    [
      {
        id: 1,
        name: "Refract HQ",
        sounds: [
          { id: 7, name: "Airhorn", emoji: "\u{1F4E3}", category: "Memes" },
          { id: 8, name: "Custom", emoji: null, category: null },
          { id: 9, name: "Plain", emoji: null, category: null },
          { id: 10, name: "No emoji", emoji: null, category: null },
          { id: 11, name: "Odd emoji", emoji: null, category: null },
        ],
      },
      { id: 2, name: "Federated", sounds: [{ id: 7, name: "Ba Dum Tss", emoji: "\u{1F941}", category: null }] },
      { id: 3, name: "Empty", sounds: [] },
    ],
  );
});

test("holds are kept per connection, told to the page once per change, and end with their connection", () => {
  const told: unknown[] = [];
  const holds = new HoldTracker<string>((held) => told.push(held));
  assert.deepEqual(holds.held, { talk: false, mute: false });

  holds.set("deck", "talk", true);
  holds.set("deck", "talk", true);
  // a second connection holding the same thing changes nothing the page is told
  holds.set("pedal", "talk", true);
  assert.deepEqual(told, [{ talk: true, mute: false }]);

  // one of two letting go leaves it held; the other letting go ends it
  holds.set("deck", "talk", false);
  assert.deepEqual(holds.held, { talk: true, mute: false });
  assert.equal(told.length, 1);
  holds.set("pedal", "talk", false);
  assert.deepEqual(told, [
    { talk: true, mute: false },
    { talk: false, mute: false },
  ]);
  // letting go of what was never held is nothing
  holds.set("deck", "mute", false);
  holds.set("stranger", "talk", false);
  assert.equal(told.length, 2);

  // a connection closing mid-hold lets go of everything it held, and of nothing another holds
  told.length = 0;
  holds.set("deck", "talk", true);
  holds.set("deck", "mute", true);
  holds.set("pedal", "mute", true);
  holds.drop("deck");
  assert.deepEqual(last(told), { talk: false, mute: true });
  holds.drop("deck");
  holds.drop("never connected");
  holds.drop("pedal");
  assert.deepEqual(last(told), { talk: false, mute: false });
  assert.equal(told.length, 4);

  // the call ending or the input mode changing ends the holds of that kind, for every connection
  told.length = 0;
  holds.set("deck", "talk", true);
  holds.set("pedal", "talk", true);
  holds.limit({ talk: true, mute: false });
  assert.equal(told.length, 1, "still allowed: nothing changes");
  holds.limit({ talk: false, mute: true });
  assert.deepEqual(last(told), { talk: false, mute: false });
  // and it stays ended: the connection has to press again
  holds.limit({ talk: true, mute: true });
  assert.deepEqual(holds.held, { talk: false, mute: false });

  // the page going away, or local control switched off, leaves nothing held
  holds.set("deck", "mute", true);
  holds.clear();
  assert.deepEqual(last(told), { talk: false, mute: false });
  holds.clear();
  assert.equal(told.length, 4);

  // a press is taken only in a connected call, in the input mode the hold belongs to
  const state = checkState({
    signedIn: true,
    call: { channelId: 12, channelName: "Lounge", serverId: 1, serverName: "HQ", status: "connected" },
    inputMode: "pushToTalk",
  });
  assert.equal(holdKind("pushToTalk"), "talk");
  assert.equal(holdKind("pushToMute"), "mute");
  assert.deepEqual(allowedHolds(state), { talk: true, mute: false });
  assert.equal(refusePress(state, "talk"), null);
  assert.equal(refusePress(state, "mute"), "wrong_input_mode");
  const voiceActivity = { ...state, inputMode: "voiceActivity" as const };
  assert.deepEqual(allowedHolds(voiceActivity), { talk: false, mute: true });
  assert.equal(refusePress(voiceActivity, "talk"), "wrong_input_mode");
  assert.equal(refusePress(voiceActivity, "mute"), null);
  for (const status of ["connecting", "reconnecting"] as const) {
    const joining = { ...state, call: { ...state.call!, status } };
    assert.deepEqual(allowedHolds(joining), { talk: false, mute: false });
    // no connected call comes before the wrong input mode
    assert.equal(refusePress(joining, "talk"), "not_in_call");
    assert.equal(refusePress(joining, "mute"), "not_in_call");
  }
  assert.equal(refusePress({ ...state, call: null }, "talk"), "not_in_call");
  assert.deepEqual(allowedHolds(SIGNED_OUT_STATE), { talk: false, mute: false });
});

/** a local control client, as a program on the same computer would be one */
function localControlClient(port: number, options: ClientOptions = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`, { handshakeTimeout: 3000, ...options });
  const messages: any[] = [];
  const waiting: { match: (message: any) => boolean; resolve: (message: any) => void }[] = [];
  socket.on("error", () => {});
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    messages.push(message);
    for (const entry of [...waiting]) {
      if (!entry.match(message)) continue;
      waiting.splice(waiting.indexOf(entry), 1);
      entry.resolve(message);
    }
  });
  let nextId = 0;
  const ended = new Promise<string | number>((resolve) => {
    socket.on("unexpected-response", (_request, response) => resolve(`HTTP ${response.statusCode}`));
    socket.on("close", (code) => resolve(code));
  });
  const client = {
    socket,
    messages,
    /** the HTTP status the connection was refused with, or the code it was closed with */
    ended,
    opened: new Promise<void>((resolve) => socket.once("open", () => resolve())),
    /** the first message matching, already received or yet to come */
    next(match: (message: any) => boolean): Promise<any> {
      const had = messages.find(match);
      if (had) return Promise.resolve(had);
      return new Promise((resolve) => waiting.push({ match, resolve }));
    },
    send: (message: unknown) => socket.send(typeof message === "string" ? message : JSON.stringify(message)),
    async hello(token: string, fields: Record<string, unknown> = {}) {
      await client.opened;
      client.send({ type: "hello", version: 1, token, client: { name: "test", version: "1" }, ...fields });
      await client.next((message) => message.type === "people");
      return client;
    },
    /** send a command and wait for its one result */
    async command(action: string, parameters: Record<string, unknown> = {}) {
      const id = ++nextId;
      client.send({ type: "command", id, action, ...parameters });
      return client.next((message) => message.type === "result" && message.id === id);
    },
  };
  return client;
}

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const last = <Item>(items: readonly Item[]): Item => items[items.length - 1];

/** a host on a scratch discovery file, with a stand-in for the page that records what it is handed */
async function localControlHost(
  t: TestContext,
  timing: { helloMs?: number; pingMs?: number; commandMs?: number } = {},
) {
  const directory = await mkdtemp(path.join(tmpdir(), "refract-local-control-"));
  const file = discoveryFilePath(directory);
  const page = {
    present: true,
    commands: [] as { requestId: number; command: unknown }[],
    holds: [] as unknown[],
    log: [] as string[],
  };
  const host = new LocalControlHost({
    file,
    pid: process.pid,
    appVersion: "1.9.11",
    page: {
      command: (requestId, command) => {
        if (page.present) page.commands.push({ requestId, command });
        return page.present;
      },
      holds: (held) => page.holds.push(held),
    },
    log: (line) => page.log.push(line),
    timing,
  });
  t.after(async () => {
    host.stop();
    await rm(directory, { recursive: true, force: true });
  });
  assert.equal(await host.start(), true);
  const discovery = JSON.parse(await readFile(file, "utf8")) as {
    version: number;
    port: number;
    token: string;
    pid: number;
  };
  return { host, page, file, directory, discovery };
}

const IN_CALL = {
  signedIn: true,
  call: { channelId: 12, channelName: "Gaming Lounge", serverId: 1, serverName: "Refract HQ", status: "connected" },
  muted: false,
  deafened: false,
  streaming: false,
  camera: false,
  inputMode: "pushToTalk",
  pushToTalkActive: false,
  pushToMuteActive: false,
  soundboard: { serverId: 1, playingSoundId: null },
  unread: 4,
  mentions: 1,
  speaking: [] as string[],
};

test("local control listens on 127.0.0.1 alone, and lets in only a client that read its discovery file", async (t) => {
  const { host, page, file, directory, discovery } = await localControlHost(t);
  assert.equal(host.running, true);
  assert.deepEqual(Object.keys(discovery).sort(), ["pid", "port", "token", "version"]);
  assert.equal(discovery.version, 1);
  assert.equal(discovery.port, host.port);
  assert.equal(discovery.pid, process.pid);
  assert.match(discovery.token, TOKEN_PATTERN);
  // written whole and renamed into place: the temporary file is not left beside it
  assert.deepEqual(await readdir(path.dirname(file)), ["local-control.json"]);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  // the token is in the file and nowhere else: never the log
  assert.equal(
    page.log.some((line) => line.includes(discovery.token)),
    false,
  );

  // on the loopback address only: another address of this computer reaches nothing
  const other = Object.values(networkInterfaces())
    .flat()
    .find((address) => address && address.family === "IPv4" && !address.internal);
  if (other) {
    const reached = await new Promise<boolean>((resolve) => {
      const probe = connect({ host: other.address, port: discovery.port });
      probe.setTimeout(1000);
      probe.on("connect", () => (probe.destroy(), resolve(true)));
      probe.on("timeout", () => (probe.destroy(), resolve(false)));
      probe.on("error", () => resolve(false));
    });
    assert.equal(reached, false, `reachable at ${other.address}`);
  }

  // a browser names the page that is connecting, and nothing in a browser may: refused before the upgrade
  for (const origin of ["https://example.com", "http://localhost:3001", "refract://app", "null", ""]) {
    const browser = localControlClient(discovery.port, { headers: { Origin: origin } });
    assert.equal(await browser.ended, "HTTP 403", origin);
  }
  // an ordinary request is no client at all
  const plain = await fetch(`http://127.0.0.1:${discovery.port}/`);
  assert.equal(plain.status, 426);
  assert.equal((await plain.text()).includes(discovery.token), false);

  // the first message decides: a wrong token, an unsupported version, or no hello at all
  const hello = (fields: Record<string, unknown>) =>
    JSON.stringify({ type: "hello", version: 1, token: discovery.token, ...fields });
  for (const [first, code] of [
    [hello({ token: "A".repeat(43) }), 4401],
    [hello({ token: "" }), 4401],
    [hello({ version: 99 }), 4400],
    [hello({ version: 99, token: "A".repeat(43) }), 4400],
    ["not json", 4400],
    [JSON.stringify({ type: "command", id: 1, action: "leaveCall" }), 4400],
    [JSON.stringify({ type: "hello", version: 1 }), 4400],
  ] as const) {
    const refused = localControlClient(discovery.port);
    await refused.opened;
    refused.send(first);
    assert.equal(await refused.ended, code, first);
    // refused, it was sent nothing and nothing it sent was acted on
    assert.deepEqual(refused.messages, []);
  }
  const binary = localControlClient(discovery.port);
  await binary.opened;
  binary.socket.send(Buffer.from(hello({})), { binary: true });
  assert.equal(await binary.ended, 4400, "text messages only");
  assert.equal(page.commands.length, 0);

  // hello is answered with ready, then the state, the channels, the sounds and the people, in that order
  const client = await localControlClient(discovery.port).hello(discovery.token);
  assert.deepEqual(client.messages, [
    { type: "ready", version: 1, app: { name: "Refract.Chat", version: "1.9.11" } },
    { type: "state", state: SIGNED_OUT_STATE },
    { type: "channels", servers: [] },
    { type: "sounds", servers: [] },
    { type: "people", people: [] },
  ]);
  assert.ok(page.log.includes("client connected: test 1"));

  // a message over 64 KiB closes its connection
  const flood = await localControlClient(discovery.port).hello(discovery.token);
  flood.send({ type: "command", id: 1, action: "leaveCall", padding: "x".repeat(MAX_MESSAGE_BYTES) });
  assert.equal(await flood.ended, 1009);

  // switched off: every client is closed with 1001, nothing listens, and the file is gone
  host.stop();
  assert.equal(await client.ended, 1001);
  assert.equal(host.running, false);
  assert.equal(host.port, null);
  assert.deepEqual(await readdir(path.dirname(file)), []);
  const late = localControlClient(discovery.port);
  assert.notEqual(await Promise.race([late.opened.then(() => "open"), late.ended]), "open");

  // switched on again: a new port's worth of file, with a token of its own
  assert.equal(await host.start(), true);
  const again = JSON.parse(await readFile(file, "utf8"));
  assert.notEqual(again.token, discovery.token);
  const stale = localControlClient(again.port);
  await stale.opened;
  stale.send(hello({}));
  assert.equal(await stale.ended, 4401, "the token of the last start no longer opens anything");

  // another copy of the app has since written the file: stopping must not take theirs away
  const theirs = discoveryFileContents(1, "B".repeat(43), process.pid + 1);
  await writeFile(file, theirs);
  host.stop();
  assert.equal(await readFile(file, "utf8"), theirs);
  assert.equal(directory.length > 0, true);
});

test("local control lets in eight clients, and drops one that never says hello or stops answering pings", async (t) => {
  const { discovery, page } = await localControlHost(t, { helloMs: 400, pingMs: 150 });

  // connected, and silent: closed with 4401 once its time to say hello is up
  const silent = localControlClient(discovery.port);
  await silent.opened;
  assert.equal(await silent.ended, 4401);

  const clients: ReturnType<typeof localControlClient>[] = [];
  for (let index = 0; index < MAX_CLIENTS; index++) {
    clients.push(await localControlClient(discovery.port).hello(discovery.token));
  }
  // the ninth is refused before the upgrade, token or not
  assert.equal(await localControlClient(discovery.port).ended, "HTTP 403");
  // and let in once one of the eight has gone
  clients[0].socket.close();
  await clients[0].ended;
  await settle();

  // every client is pinged, and one that has not answered by the next ping is dropped
  let pinged = 0;
  clients[1].socket.on("ping", () => pinged++);
  const quiet = await localControlClient(discovery.port, { autoPong: false }).hello(discovery.token);
  assert.equal(quiet.messages[0].type, "ready");
  assert.equal(await quiet.ended, 1006, "dropped, with no closing handshake");
  assert.ok(pinged >= 1);
  assert.equal(clients[1].socket.readyState, WebSocket.OPEN, "a client that answers stays");
  assert.equal(
    page.log.some((line) => line.includes(discovery.token)),
    false,
  );
});

test("local control sends each client what the page reports, checked, and only when it changed", async (t) => {
  const { host, discovery } = await localControlHost(t);
  const channels = [{ id: 1, name: "Refract HQ", channels: [{ id: 11, name: "General", category: "Voice Channels" }] }];
  const sounds = [
    { id: 1, name: "Refract HQ", sounds: [{ id: 7, name: "Airhorn", emoji: "\u{1F4E3}", category: "Memes" }] },
  ];
  host.report("state", IN_CALL);
  host.report("channels", channels);
  host.report("sounds", sounds);

  // a client that connects later is answered at once with the last of each
  const client = await localControlClient(discovery.port).hello(discovery.token);
  assert.deepEqual(client.messages.slice(1), [
    { type: "state", state: IN_CALL },
    { type: "channels", servers: channels },
    { type: "sounds", servers: sounds },
    { type: "people", people: [] },
  ]);
  const other = await localControlClient(discovery.port).hello(discovery.token);

  // the same again is not sent again; a change is sent to every client, whole
  host.report("state", { ...IN_CALL });
  host.report("channels", JSON.parse(JSON.stringify(channels)));
  host.report("sounds", JSON.parse(JSON.stringify(sounds)));
  host.report("state", { ...IN_CALL, muted: true, token: "secret" });
  host.report("nonsense", { anything: true });
  await settle();
  assert.deepEqual(client.messages.slice(5), [{ type: "state", state: { ...IN_CALL, muted: true } }]);
  assert.deepEqual(other.messages.slice(5), [{ type: "state", state: { ...IN_CALL, muted: true } }]);

  // what the page reports is never passed on as it came: a page gone wrong sends the protocol's shapes or nothing
  host.report("sounds", [{ id: 1, name: "n".repeat(500), sounds: [{ id: 7, name: "Airhorn", emoji: "custom:3" }] }]);
  const clipped = await client.next((message) => message.type === "sounds" && message !== client.messages[3]);
  assert.deepEqual(clipped.servers, [
    { id: 1, name: "n".repeat(MAX_NAME_LENGTH), sounds: [{ id: 7, name: "Airhorn", emoji: null, category: null }] },
  ]);

  // the window closed, reloaded, crashed or navigated away: signed out and nothing listed, told once
  const before = client.messages.length;
  host.pageGone();
  host.pageGone();
  await settle();
  assert.deepEqual(client.messages.slice(before), [
    { type: "state", state: SIGNED_OUT_STATE },
    { type: "channels", servers: [] },
    { type: "sounds", servers: [] },
  ]);
  // a report that is not a state at all is the signed-out state, which this already is
  host.report("state", "garbage");
  await settle();
  assert.equal(client.messages.length, before + 3);
});

test("local control sends the people after the sounds, and a state names as talking only someone a client was sent", async (t) => {
  const { host, discovery, file } = await localControlHost(t);
  const picture = `data:image/png;base64,${"A".repeat(400)}`;
  const alice = { id: "a41f0c", name: "Alice", self: false, shape: "circle", avatar: null };
  const celzor = { id: "77be12", name: "Celzor", self: true, shape: "squircle", avatar: picture };
  const bob = { id: "b0b", name: "Bob", self: false, shape: "hexagon", avatar: null };
  const talking = (...speaking: string[]) => ({ ...IN_CALL, speaking });
  const client = await localControlClient(discovery.port).hello(discovery.token);
  const typesAfter = (from: number) => client.messages.slice(from).map((message) => message.type);

  // every state a client is sent names as talking only people in the last people it was sent
  const namesOnlyListed = (messages: any[]) => {
    let listed = new Set<string>();
    for (const message of messages) {
      if (message.type === "people") listed = new Set(message.people.map((person: { id: string }) => person.id));
      if (message.type !== "state") continue;
      for (const id of message.state.speaking) assert.ok(listed.has(id), `${id} talking, not listed`);
    }
  };

  // the page reports the state first: who is talking waits for the people they are in
  host.report("state", talking("a41f0c"));
  host.report("people", [alice, celzor]);
  await settle();
  assert.deepEqual(client.messages.slice(5), [
    { type: "state", state: talking() },
    { type: "people", people: [alice, celzor] },
    { type: "state", state: talking("a41f0c") },
  ]);

  // someone not listed is never named, and a state that names nobody new is not sent again
  let before = client.messages.length;
  host.report("state", talking("a41f0c", "stranger"));
  host.report("people", JSON.parse(JSON.stringify([alice, celzor])));
  host.report("state", talking("77be12", "a41f0c"));
  await settle();
  assert.deepEqual(client.messages.slice(before), [{ type: "state", state: talking("77be12", "a41f0c") }]);

  // a client that connects now is told the same in the protocol's order, the people last: its first state can
  // name nobody it has not been sent, so who is talking follows the people
  const later = await localControlClient(discovery.port).hello(discovery.token);
  await settle();
  assert.deepEqual(
    later.messages.map((message) => message.type),
    ["ready", "state", "channels", "sounds", "people", "state"],
  );
  assert.deepEqual(later.messages[1].state, talking());
  assert.deepEqual(later.messages[4].people, [alice, celzor]);
  assert.deepEqual(later.messages[5].state, talking("77be12", "a41f0c"));

  // someone new, already talking: the people with them in it go out before a state names them
  before = client.messages.length;
  host.report("state", talking("b0b"));
  host.report("people", [alice, celzor, bob]);
  await settle();
  assert.deepEqual(client.messages.slice(before), [
    { type: "state", state: talking() },
    { type: "people", people: [alice, celzor, bob] },
    { type: "state", state: talking("b0b") },
  ]);
  assert.deepEqual(later.messages.slice(6), client.messages.slice(before));

  // a picture made after its person: the people again, and the state, which names the same, not again
  before = client.messages.length;
  host.report("people", [alice, celzor, { ...bob, avatar: picture }]);
  await settle();
  assert.deepEqual(typesAfter(before), ["people"]);

  // someone leaves while talking: the page's state without them comes first, then the people
  before = client.messages.length;
  host.report("state", talking());
  host.report("people", [alice, celzor]);
  await settle();
  assert.deepEqual(typesAfter(before), ["state", "people"]);

  // the call ends: the state says so, then the people go, before the page has even reported them gone
  host.report("state", talking("a41f0c"));
  await settle();
  before = client.messages.length;
  host.report("state", { ...IN_CALL, call: null, soundboard: null, speaking: ["a41f0c"] });
  await settle();
  assert.deepEqual(client.messages.slice(before), [
    { type: "state", state: { ...IN_CALL, call: null, soundboard: null } },
    { type: "people", people: [] },
  ]);
  // and people reported outside a connected call are nobody
  host.report("people", [alice, celzor]);
  host.report("state", { ...IN_CALL, call: { ...IN_CALL.call, status: "reconnecting" }, soundboard: null });
  host.report("people", [alice, celzor]);
  await settle();
  assert.deepEqual(typesAfter(before + 2), ["state"]);

  // the page goes away in a call: signed out, and nobody listed
  host.report("state", talking("a41f0c"));
  host.report("people", [alice, celzor]);
  await settle();
  before = client.messages.length;
  host.pageGone();
  await settle();
  assert.deepEqual(client.messages.slice(before), [
    { type: "state", state: SIGNED_OUT_STATE },
    { type: "people", people: [] },
  ]);
  namesOnlyListed(client.messages);
  namesOnlyListed(later.messages);

  // switched off and on again in a call: nothing is kept of the people from before
  host.report("state", talking("a41f0c"));
  host.report("people", [alice, celzor]);
  host.stop();
  assert.equal(await host.start(), true);
  host.report("state", talking("a41f0c"));
  const restarted = JSON.parse(await readFile(file, "utf8"));
  const fresh = await localControlClient(restarted.port).hello(restarted.token);
  await settle();
  assert.deepEqual(fresh.messages.slice(1), [
    { type: "state", state: talking() },
    { type: "channels", servers: [] },
    { type: "sounds", servers: [] },
    { type: "people", people: [] },
  ]);
});

test("local control answers every command exactly once, itself where the page is not to be asked", async (t) => {
  const { host, page, discovery } = await localControlHost(t, { commandMs: 120 });
  const client = await localControlClient(discovery.port).hello(discovery.token);
  const results = () => client.messages.filter((message) => message.type === "result");

  // refused for what it is, before anything else: an unknown action, then a bad parameter, signed out or not
  assert.equal((await client.command("noSuchAction")).error, "unknown_action");
  assert.equal((await client.command("setMute")).error, "invalid_request");
  assert.equal((await client.command("playSound", { soundId: 7 })).error, "invalid_request");
  // then nobody signed in: answered here, and the page hears of none of it
  for (const [action, parameters] of [
    ["setInputMode", { value: "toggle" }],
    ["openNotifications", {}],
    ["stopSound", {}],
    ["joinChannel", { channelId: 11 }],
    ["pushToTalk", { pressed: true }],
    ["pushToTalk", { pressed: false }],
  ] as const) {
    assert.deepEqual(await client.command(action, parameters), {
      type: "result",
      id: last(results()).id,
      ok: false,
      error: "not_ready",
      message: "Nobody is signed in",
    });
  }
  assert.equal(page.commands.length, 0);

  // signed in: the page is handed the checked command and a number to answer by, and nothing else of the client
  host.report("state", IN_CALL);
  const asked = client.command("setMute", { value: true, token: "secret" });
  await settle();
  assert.equal(page.commands.length, 1);
  assert.deepEqual(page.commands[0].command, { action: "setMute", value: true });
  host.answer({ requestId: page.commands[0].requestId, ok: true });
  assert.deepEqual(await asked, { type: "result", id: last(results()).id, ok: true });
  // answered once: a second answer from the page, or one to a number never handed out, reaches nobody
  const answered = results().length;
  host.answer({ requestId: page.commands[0].requestId, ok: false, error: "failed" });
  host.answer({ requestId: 999, ok: true });
  host.answer("nonsense");
  await settle();
  assert.equal(results().length, answered);

  // the page's refusal is passed on, with a refusal that is not its to give turned into "failed"
  const refused = client.command("playSound", { serverId: 2, soundId: 7 });
  await settle();
  assert.deepEqual(page.commands[1].command, { action: "playSound", serverId: 2, soundId: 7 });
  host.answer({
    requestId: page.commands[1].requestId,
    ok: false,
    error: "wrong_server",
    message: "The call is in another server",
  });
  assert.deepEqual(await refused, {
    type: "result",
    id: last(results()).id,
    ok: false,
    error: "wrong_server",
    message: "The call is in another server",
  });
  const odd = client.command("leaveCall");
  await settle();
  host.answer({ requestId: page.commands[2].requestId, ok: false, error: "unknown_action" });
  assert.equal((await odd).error, "failed");

  // a page that has not answered in time: "timeout", and its late answer is then nobody's
  const slow = await client.command("setCamera", { value: "toggle" });
  assert.equal(slow.error, "timeout");
  const late = results().length;
  host.answer({ requestId: page.commands[3].requestId, ok: true });
  await settle();
  assert.equal(results().length, late);

  // no window to ask: answered here
  page.present = false;
  assert.equal((await client.command("setDeafen", { value: true })).error, "not_ready");
  page.present = true;

  // the page going away answers what it was handed, and from then on nobody is signed in
  const pending = client.command("setStream", { value: true });
  await settle();
  host.pageGone();
  assert.equal((await pending).error, "failed");
  assert.equal((await client.command("setStream", { value: true })).error, "not_ready");

  // messages that are no command are ignored, and the connection goes on
  const before = client.messages.length;
  client.send("not json");
  client.send({ type: "hello", version: 1, token: discovery.token });
  client.send({ type: "command", id: "x", action: "leaveCall" });
  client.send({ type: "command", action: "leaveCall" });
  client.socket.send(Buffer.from(JSON.stringify({ type: "command", id: 99, action: "leaveCall" })), { binary: true });
  await settle();
  assert.equal(client.messages.length, before);
  assert.equal((await client.command("noSuchAction")).error, "unknown_action");

  // every command sent got one result, and one only
  const ids = results().map((message) => message.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("a hold from a local control client ends when its connection does, whatever the page is doing", async (t) => {
  const { host, page, discovery } = await localControlHost(t);
  host.report("state", IN_CALL);
  const deck = await localControlClient(discovery.port).hello(discovery.token);
  const pedal = await localControlClient(discovery.port).hello(discovery.token);

  // pressing is refused outside the hold's input mode; the page is never asked, and told nothing
  assert.equal((await deck.command("pushToMute", { pressed: true })).error, "wrong_input_mode");
  // letting go is always accepted, held or not
  assert.equal((await deck.command("pushToTalk", { pressed: false })).ok, true);
  assert.equal((await deck.command("pushToMute", { pressed: false })).ok, true);
  assert.equal(page.holds.length, 0);

  // held by two clients: the page is told once, and again only when both have let go
  assert.equal((await deck.command("pushToTalk", { pressed: true })).ok, true);
  assert.equal((await pedal.command("pushToTalk", { pressed: true })).ok, true);
  assert.equal((await deck.command("pushToTalk", { pressed: false })).ok, true);
  assert.deepEqual(page.holds, [{ talk: true, mute: false }]);
  assert.equal((await pedal.command("pushToTalk", { pressed: false })).ok, true);
  assert.deepEqual(last(page.holds), { talk: false, mute: false });
  assert.equal(page.commands.length, 0, "a hold is the main process's to keep: the page is told, never asked");

  // a client that crashes with the key down: the page is told it was let go, with no word from the client
  page.holds.length = 0;
  assert.equal((await deck.command("pushToTalk", { pressed: true })).ok, true);
  deck.socket.terminate();
  await deck.ended;
  await settle();
  assert.deepEqual(page.holds, [
    { talk: true, mute: false },
    { talk: false, mute: false },
  ]);

  // the input mode changing ends the hold; so does the call ending
  page.holds.length = 0;
  assert.equal((await pedal.command("pushToTalk", { pressed: true })).ok, true);
  host.report("state", { ...IN_CALL, inputMode: "voiceActivity" });
  assert.deepEqual(last(page.holds), { talk: false, mute: false });
  assert.equal((await pedal.command("pushToTalk", { pressed: true })).error, "wrong_input_mode");
  assert.equal((await pedal.command("pushToMute", { pressed: true })).ok, true);
  host.report("state", { ...IN_CALL, inputMode: "voiceActivity", call: { ...IN_CALL.call, status: "reconnecting" } });
  assert.deepEqual(last(page.holds), { talk: false, mute: false });
  assert.equal((await pedal.command("pushToMute", { pressed: true })).error, "not_in_call");

  // the page reloading, and local control being switched off, each leave nothing held
  host.report("state", { ...IN_CALL, inputMode: "voiceActivity" });
  assert.equal((await pedal.command("pushToMute", { pressed: true })).ok, true);
  host.pageGone();
  assert.deepEqual(last(page.holds), { talk: false, mute: false });
  host.report("state", IN_CALL);
  assert.equal((await pedal.command("pushToTalk", { pressed: true })).ok, true);
  host.stop();
  assert.deepEqual(last(page.holds), { talk: false, mute: false });
  assert.equal(await pedal.ended, 1001);
});
