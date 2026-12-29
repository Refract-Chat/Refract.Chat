import {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  MessageChannelMain,
  net,
  protocol,
  session,
  Tray,
  Menu,
  shell,
  nativeTheme,
  nativeImage,
  Notification,
  powerMonitor,
  screen,
  systemPreferences,
  utilityProcess,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { createRequire } from "module";
import {
  APP_ENTRY_URL,
  APP_RESPONSE_HEADERS,
  APP_SCHEME,
  APP_SCHEME_PRIVILEGES,
  appFilePath,
  externalWebUrl,
  frameMayLoad,
  isTrustedRendererUrl,
} from "./appOrigin.js";
import { DATE_FORMAT_ARG, DESKTOP_IPC } from "../shared/desktopProtocol.js";
import { dateFormatArgument, readSystemDateFormat, type SystemDateFormat } from "./systemDateFormat.js";
import { hookTarget, pageHearsKeys, PushToTalkTracker } from "./pushToTalk.js";
import {
  controlPopOut,
  isAllowedPopOut,
  isPopOutAction,
  isPopOutName,
  popOutMayNavigate,
  popOutMenu,
  popOutWindowOptions,
  PopOutAllowance,
  setStayOnTop,
} from "./popOut.js";
import { hookModifiers, hotkeyTargets, HotkeyTracker, type WatchedHotkey } from "./hotkeys.js";
import {
  ScreenPickRequests,
  ShareAllowance,
  configureScreenCapture,
  sourceKind,
  systemAudioDevice,
  type OfferedSource,
  type PickerAnswer,
  type PickerRequest,
} from "./screenPicker.js";
import {
  AppAudioChoice,
  AppAudioHost,
  appAudioModule,
  NO_APPS,
  offerApps,
  sourceAudioApp,
  type AppListing,
} from "./appAudio.js";
import os from "os";
import path from "path";

import { AutoUpdates, effectiveChannel, isChannelId } from "./autoUpdate.js";
import { AttentionHost, NO_BADGE, parseBadgeCounts } from "./attention.js";
import { trayMenu } from "./trayMenu.js";
import { DesktopNotifications, parseNotificationRequest } from "./desktopNotifications.js";
import { DesktopSettingsStore, shouldHideOnClose } from "./desktopSettings.js";
import { discoveryFilePath } from "./localControl.js";
import { LocalControlHost } from "./localControlHost.js";
import { focusWindow, OPAQUE_WINDOW_BACKGROUND, setWindowGlass, windowGlassMaterial } from "./window.js";
import {
  AUTOSTART_ARG,
  LaunchAtLogin,
  launchAtLoginExecutable,
  linuxAutostartFile,
  refreshLauncherIcon,
} from "./launchAtLogin.js";
import { pathToFileURL } from "url";

// the folder holding package.json: electron/ in development, the packaged app's resources/app.asar
const appDir = app.getAppPath();

// Match build.appId in package.json so Windows groups the running window with
// the installer-created taskbar shortcut. Set this before creating any windows.
if (process.platform === "win32") app.setAppUserModelId("chat.refract.app");

// The microphone's RNNoise/gate worklets run in the renderer. On Windows,
// Chromium can lower a hidden renderer to Idle priority even while that graph
// is active, leaving it competing poorly with a foreground game. Keep normal
// renderer priority; this switch must be set before app readiness.
if (process.platform === "win32") app.commandLine.appendSwitch("disable-renderer-backgrounding");
configureScreenCapture(process.platform, app.commandLine);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
// set once the app is really quitting, so a window closed to the tray lets it
let quitting = false;

// Development (yarn start) loads the Vite dev server, which is trusted as the renderer. A packaged
// build never is, whatever NODE_ENV it inherits, so a stray variable cannot point it at localhost.
const development = !app.isPackaged && process.env.NODE_ENV === "development";

// The profile folder (sign-in, settings) is fixed here. Electron would name it after package.json's name,
// so a rename of the package would move it and sign everyone out. A development run uses the same one.
const profileRoot = path.join(app.getPath("appData"), "@refract-chat");
app.setPath("userData", path.join(profileRoot, "electron"));

const desktopSettings = new DesktopSettingsStore(path.join(app.getPath("userData"), "desktop-settings.json"));
// Linux only, and only when the person turned it on (desktopSettings.ts): the switch must be set before
// the app is ready, so the saved choice is read here rather than when the settings page asks for it
if (process.platform === "linux" && desktopSettings.disableGpuCompositing) {
  app.commandLine.appendSwitch("disable-gpu-compositing");
}
// the built page is served from refract://app, an origin of its own (appOrigin.ts);
// the scheme must be registered before the app is ready
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: APP_SCHEME_PRIVILEGES }]);
const glassMaterial = windowGlassMaterial(process.platform, os.release());
const launchAtLogin = new LaunchAtLogin({
  platform: process.platform,
  packaged: app.isPackaged,
  app,
  executable: launchAtLoginExecutable(process.execPath, process.env),
  autostartFile: linuxAutostartFile(process.env, os.homedir()),
});
// Started by the system at sign-in: the first window opens in the background,
// in the tray with close to tray on and minimized otherwise, rather than in
// front of whatever the user opens first. macOS passes no arguments to a login item.
// the computer's regional date and time format, read once before the first window opens
let systemDateFormat: SystemDateFormat | null = null;
// set once startup has read it and opened the first window; until then a second
// start of the app must not open a window of its own
let started = false;
let startInBackground =
  process.argv.includes(AUTOSTART_ARG) ||
  (process.platform === "darwin" && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin);

// One copy of the app: opening it again (from the Start menu, say) brings back
// the window, which may be hidden in the tray, instead of starting a second one.
// Not in development, which may run beside prod or other copies.
if (!development && !app.requestSingleInstanceLock()) {
  // said aloud, as otherwise a start beside a running (perhaps tray-hidden) copy exits silently
  console.log(`Refract.Chat is already running (profile ${app.getPath("userData")}); showing that copy instead.`);
  app.exit(0);
}
app.on("second-instance", () => showWindow());

const isTrustedUrl = (url: string) => isTrustedRendererUrl(url, development);
const trustedSender = (event: IpcMainEvent | IpcMainInvokeEvent) =>
  !!mainWindow &&
  !mainWindow.isDestroyed() &&
  event.sender === mainWindow.webContents &&
  event.senderFrame === mainWindow.webContents.mainFrame &&
  isTrustedUrl(event.senderFrame.url);

/** serve the frontend's build at refract://app, never into a frame */
function serveApp(root: string) {
  const withAppHeaders = (response: Response) => {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(APP_RESPONSE_HEADERS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
  protocol.handle(APP_SCHEME, async (request) => {
    const file = appFilePath(request.url, root);
    try {
      if (file) return withAppHeaders(await net.fetch(pathToFileURL(file).href));
    } catch {
      /* not in the build */
    }
    return withAppHeaders(new Response("Not found", { status: 404 }));
  });
}

function openExternal(url: string) {
  const safe = externalWebUrl(url);
  // A clickable fallback in the development terminal if the browser doesn't open.
  if (development && safe) console.log(`[links] ${safe}`);
  if (safe) void shell.openExternal(safe).catch(() => {});
}

function getIconPath(): string {
  if (development) {
    return path.join(appDir, "assets", "icon-512.png");
  }

  return path.join(process.resourcesPath, "icon-512.png");
}

/** the greyscale icon, matching the title bar's, for the tray */
function getTrayIconPath(): string {
  if (development) {
    return path.join(appDir, "assets", "grey-icon-512.png");
  }

  return path.join(process.resourcesPath, "grey-icon-512.png");
}

function createWindow() {
  const iconPath = getIconPath();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    titleBarStyle: "hidden",
    backgroundColor: OPAQUE_WINDOW_BACKGROUND,
    icon: iconPath,
    show: !startInBackground,
    webPreferences: {
      preload: path.join(appDir, "dist", "preload", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      sandbox: true,
      // Keep voice control and capture messages timely when minimized or in
      // the tray. Timer throttling is separate from renderer process priority.
      backgroundThrottling: process.platform !== "win32",
      devTools: process.env.NODE_ENV != "production",
      additionalArguments: dateFormatArgument(DATE_FORMAT_ARG, systemDateFormat),
      // date and time inputs follow their `lang`, which the page sets to the system's format
      enableBlinkFeatures: "LangAttributeAwareFormControlUI",
    },
  });

  // Native editing works in focused activity frames without exposing clipboard
  // contents through IPC or allowing background clipboard reads.
  mainWindow.webContents.on("context-menu", (_event, params) => {
    if (!mainWindow || !params.isEditable) return;
    Menu.buildFromTemplate([
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    ]).popup({ window: mainWindow });
  });

  mainWindow.webContents.setWindowOpenHandler((details) => {
    // a pop-out the page asked for (popOut.ts); anything else goes to the browser
    if (isAllowedPopOut(details, popOutAllowance)) {
      return { action: "allow", overrideBrowserWindowOptions: popOutWindowOptions(getIconPath(), development) };
    }
    openExternal(details.url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("did-create-window", (window, details) => guardPopOut(window, details.frameName));
  // a new page, or the page crashing (pop-outs share its process), leaves nothing to show in them
  mainWindow.webContents.on("did-navigate", closePopOuts);
  mainWindow.webContents.on("render-process-gone", closePopOuts);
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedUrl(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  // The window stays on the app's page. A frame in it (an activity) follows its
  // own redirects, as in a browser - GitHub Pages sends /repo on to /repo/ -
  // but, like any navigation of a frame, never to the app itself or a file.
  mainWindow.webContents.on("will-redirect", (event, url) => {
    if (event.isMainFrame ? !isTrustedUrl(url) : !frameMayLoad(url)) event.preventDefault();
  });
  mainWindow.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !frameMayLoad(event.url)) event.preventDefault();
  });
  // a new page, or the page crashing, ends the share whose sound was being captured
  mainWindow.webContents.on("did-navigate", stopAppAudio);
  mainWindow.webContents.on("render-process-gone", stopAppAudio);
  // a new page sends its own counts; until then there is nothing to badge
  mainWindow.webContents.on("did-navigate", () => attention.clear());
  mainWindow.webContents.on("render-process-gone", () => attention.clear());
  // and reports itself to local control; until then nobody is signed in, as far as a client is told
  mainWindow.webContents.on("did-navigate", () => localControl.pageGone());
  mainWindow.webContents.on("render-process-gone", () => localControl.pageGone());
  mainWindow.on("focus", () => attention.focused());

  // only the window the system's start opens; reopening it later shows it as usual
  if (startInBackground) {
    startInBackground = false;
    const window = mainWindow;
    window.once("ready-to-show", () => {
      // the tray is made just after this window, so it exists by now
      const hasTray = !!tray && !tray.isDestroyed();
      if (window.isDestroyed() || (desktopSettings.closeToTray && hasTray)) return;
      // Windows shows a hidden window minimized; elsewhere the minimize is kept for when it is mapped
      window.minimize();
      if (!window.isVisible()) window.showInactive();
    });
  }

  // load vite dev server in development, built files in production
  void mainWindow.loadURL(development ? "http://localhost:3001" : APP_ENTRY_URL);

  // keyboard shortcuts for dev tools and reload
  mainWindow.webContents.on("before-input-event", (event, input) => {
    // Ctrl+Shift+T to open dev tools
    if (input.control && input.shift && input.key.toLowerCase() === "t") {
      event.preventDefault();
      if (mainWindow?.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
      } else {
        mainWindow?.webContents.openDevTools({ mode: "detach" });
      }
    }
    // Ctrl+Shift+R to force reload
    if (input.control && input.shift && input.key.toLowerCase() === "r") {
      event.preventDefault();
      mainWindow?.webContents.reloadIgnoringCache();
    }
  });

  // with close to tray on, closing (the title bar's X, Alt+F4) only hides the
  // window; the app keeps running, and quitting still closes it
  mainWindow.on("close", (event) => {
    const hasTray = !!tray && !tray.isDestroyed();
    if (!shouldHideOnClose({ closeToTray: desktopSettings.closeToTray, quitting, hasTray })) return;
    event.preventDefault();
    mainWindow?.hide();
  });
  // Windows is shutting down or signing out: let the window close
  mainWindow.on("session-end", () => {
    quitting = true;
  });

  mainWindow.on("show", updateTrayMenu);
  mainWindow.on("hide", updateTrayMenu);
  mainWindow.on("minimize", updateTrayMenu);
  mainWindow.on("restore", updateTrayMenu);
  mainWindow.on("enter-full-screen", updateTrayMenu);
  mainWindow.on("leave-full-screen", updateTrayMenu);
  mainWindow.on("always-on-top-changed", updateTrayMenu);

  mainWindow.on("closed", () => {
    mainWindow = null;
    trayCounts = NO_BADGE;
    updateTrayMenu();
    screenPicks.cancel();
    stopAppAudio();
    clearInputBindings();
    localControl.pageGone();
  });
}

/** bring the window back from the tray, the taskbar or the dock */
function showWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) focusWindow(mainWindow);
  else if (started) createWindow();
}

// ---- push to talk and hotkeys while unfocused ----

type UiohookModule = typeof import("uiohook-napi");
// loaded on first use; null once it has failed to load, so it is not retried
let uiohook: UiohookModule | null | undefined;
let hookRunning = false;
const pushToTalk = new PushToTalkTracker((pressed) =>
  mainWindow?.webContents.send(DESKTOP_IPC.pushToTalkState, pressed),
);
// a share asked for from outside the page, which then has no gesture of its own: local control's
// setStream, or the Start stream hotkey pressed while another app has focus (screenPicker.ts)
const shareAsked = new ShareAllowance();
// the call's controls (hotkeys.ts): the page is told which was asked for, never the key
const hotkeys = new HotkeyTracker((action) => {
  if (action === "startStream") shareAsked.grant();
  mainWindow?.webContents.send(DESKTOP_IPC.hotkeyPressed, action);
});
// whether push to talk has something to watch; with the hotkeys, what keeps the hook running
let pushToTalkBound = false;

function loadUiohook(): UiohookModule | null {
  if (uiohook !== undefined) return uiohook;
  try {
    uiohook = createRequire(import.meta.url)("uiohook-napi") as UiohookModule;
    const focused = () =>
      !!mainWindow &&
      !mainWindow.isDestroyed() &&
      pageHearsKeys(mainWindow.isFocused(), mainWindow.webContents.focusedFrame);
    uiohook.uIOhook.on("keydown", (event) => {
      const heard = focused();
      pushToTalk.keyDown(event.keycode, heard);
      hotkeys.keyDown(event.keycode, hookModifiers(event), heard);
    });
    uiohook.uIOhook.on("keyup", (event) => {
      pushToTalk.keyUp(event.keycode);
      hotkeys.keyUp(event.keycode);
    });
    uiohook.uIOhook.on("mousedown", (event) => {
      const heard = focused();
      pushToTalk.mouseDown(event.button, heard);
      hotkeys.mouseDown(event.button, hookModifiers(event), heard);
    });
    uiohook.uIOhook.on("mouseup", (event) => pushToTalk.mouseUp(event.button));
  } catch (error) {
    console.warn(
      "[input] the system input hook is unavailable; push to talk and hotkeys work only while focused",
      error,
    );
    uiohook = null;
  }
  return uiohook;
}

/** stop listening to the system's input: nothing is bound, or the window has gone */
function stopInputHook() {
  if (!hookRunning || !uiohook) return;
  hookRunning = false;
  try {
    uiohook.uIOhook.stop();
  } catch {
    /* already stopped */
  }
}

/** the hook runs only while push to talk or a hotkey needs it; answers whether it is running */
function syncInputHook(): boolean {
  if (!pushToTalkBound && !hotkeys.active) {
    stopInputHook();
    return false;
  }
  if (hookRunning) return true;
  const hook = loadUiohook();
  if (!hook) return false;
  try {
    hook.uIOhook.start();
    hookRunning = true;
  } catch (error) {
    // macOS refuses until the app is allowed to monitor input (Accessibility)
    console.warn("[input] could not start the system input hook", error);
  }
  return hookRunning;
}

function watchPushToTalk(target: { keycode: number } | { button: number } | null) {
  pushToTalk.watch(target);
  pushToTalkBound = target !== null;
}

/** everything bound is forgotten and the hook stopped: the window closed, or the app is quitting */
function clearInputBindings() {
  watchPushToTalk(null);
  hotkeys.watch([]);
  stopInputHook();
}

// the page sets the push to talk binding, or null when push to talk is off;
// answers whether it will also work while the window is not focused
ipcMain.handle(DESKTOP_IPC.setPushToTalkBinding, (event, value: unknown) => {
  if (!trustedSender(event)) return false;
  const target = hookTarget(value);
  const hook = target ? loadUiohook() : null;
  const keycode = hook && target?.kind === "key" ? (hook.UiohookKey as Record<string, number>)[target.keyName] : null;
  if (!target || !hook || (target.kind === "key" && typeof keycode !== "number")) {
    watchPushToTalk(null);
    syncInputHook();
    return false;
  }
  watchPushToTalk(target.kind === "key" ? { keycode: keycode! } : { button: target.button });
  if (syncInputHook()) return true;
  watchPushToTalk(null);
  return false;
});

// the page sets the hotkeys bound to the call's controls, none when there are
// none; answers with the controls that will also work while the window is not
// focused: none where the system refuses the hook, and not one whose key the
// hook cannot watch
ipcMain.handle(DESKTOP_IPC.setHotkeys, (event, value: unknown) => {
  if (!trustedSender(event)) return [];
  const targets = hotkeyTargets(value);
  const hook = targets.length > 0 ? loadUiohook() : null;
  const watched: WatchedHotkey[] = [];
  for (const target of hook ? targets : []) {
    if (target.kind === "mouse") {
      watched.push({ action: target.action, modifiers: target.modifiers, button: target.button });
      continue;
    }
    const keycode = (hook!.UiohookKey as Record<string, number>)[target.keyName];
    if (typeof keycode === "number") watched.push({ action: target.action, modifiers: target.modifiers, keycode });
  }
  hotkeys.watch(watched);
  if (syncInputHook()) return hotkeys.actions;
  hotkeys.watch([]);
  return [];
});

// ---- screen share picker ----

const screenPicks = new ScreenPickRequests();

ipcMain.on(DESKTOP_IPC.screenShareChosen, (event, value: unknown) => {
  if (!trustedSender(event)) return;
  screenPicks.answer(value);
});

// ---- sharing one app's sound (Windows, Linux), and the system's (Linux) ----

const appChoice = new AppAudioChoice();
const appAudio = new AppAudioHost(
  { app, MessageChannelMain, utilityProcess },
  appAudioModule(appDir, app.isPackaged),
  () => mainWindow?.webContents.send(DESKTOP_IPC.appAudioEnded),
);

function stopAppAudio() {
  appChoice.clear();
  appAudio.stop();
}

// The page starts the sound picked for the share it just made. On Windows its
// end of the sound is posted to it as a port; on Linux the answer is "device",
// and the page opens the virtual microphone the sound now plays into. Only a
// sound picked in the share picker can be captured, and only once for each
// pick. Answers "none" when none was picked, so the page can tell that from a
// capture that failed.
ipcMain.handle(DESKTOP_IPC.appAudioStart, async (event) => {
  if (!trustedSender(event)) return "none";
  const sound = appChoice.take();
  if (sound === null) return "none";
  const started = await appAudio.start(sound.kind === "app" ? { pid: sound.pid } : { exclude: appAudio.ownPids() });
  if (!started) return "failed";
  if (!mainWindow || !trustedSender(event)) {
    if (started.kind === "port") started.port.close();
    appAudio.stop();
    return "failed";
  }
  if (started.kind === "device") return "device";
  mainWindow.webContents.postMessage(DESKTOP_IPC.appAudioPort, null, [started.port]);
  return "started";
});

ipcMain.on(DESKTOP_IPC.appAudioStop, (event) => {
  if (!trustedSender(event)) return;
  stopAppAudio();
});

// window control ipc handlers
ipcMain.on(DESKTOP_IPC.focusWindow, (event) => {
  if (!trustedSender(event)) return;
  focusWindow(mainWindow);
});

ipcMain.on(DESKTOP_IPC.minimizeWindow, (event) => {
  if (!trustedSender(event)) return;
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on(DESKTOP_IPC.maximizeWindow, (event) => {
  if (!trustedSender(event)) return;
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on(DESKTOP_IPC.closeWindow, (event) => {
  if (!trustedSender(event)) return;
  if (mainWindow) mainWindow.close();
});

// Only the main app frame may request desktop glass. OS accessibility settings
// take precedence even if the page asks to enable it.
ipcMain.handle(DESKTOP_IPC.setWindowGlass, (event, enabled: unknown) => {
  if (!trustedSender(event) || typeof enabled !== "boolean") return false;
  return setWindowGlass(
    mainWindow,
    enabled && !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors,
    glassMaterial,
  );
});

// close to tray: a setting of this computer's app, kept here rather than in the
// account's preferences (desktopSettings.ts); only the page in this window can
// read or change it
ipcMain.handle(DESKTOP_IPC.getCloseToTray, (event) => trustedSender(event) && desktopSettings.closeToTray);

ipcMain.on(DESKTOP_IPC.setCloseToTray, (event, enabled: unknown) => {
  if (!trustedSender(event) || typeof enabled !== "boolean") return;
  desktopSettings.setCloseToTray(enabled);
});

// Linux graphics workaround: saved now, applied at the next start (see the switch above)
ipcMain.handle(DESKTOP_IPC.getDisableGpuCompositing, (event) =>
  trustedSender(event) ? desktopSettings.disableGpuCompositing : false,
);

ipcMain.on(DESKTOP_IPC.setDisableGpuCompositing, (event, enabled: unknown) => {
  if (!trustedSender(event) || typeof enabled !== "boolean") return;
  desktopSettings.setDisableGpuCompositing(enabled);
});

// starting at sign-in: kept by the system (launchAtLogin.ts); null where this
// build cannot offer it, such as a development run
ipcMain.handle(DESKTOP_IPC.getLaunchAtLogin, (event) => (trustedSender(event) ? launchAtLogin.enabled : null));

ipcMain.handle(DESKTOP_IPC.setLaunchAtLogin, (event, enabled: unknown) => {
  if (!trustedSender(event) || typeof enabled !== "boolean") return null;
  return launchAtLogin.setEnabled(enabled);
});

// ---- pop-out windows ----

const popOutAllowance = new PopOutAllowance();
// each under the name the page opened it with, which is how the page names it again
const popOutWindows = new Map<string, BrowserWindow>();

// the page is about to open a pop-out under this name; only its own window.open of it is let through
ipcMain.handle(DESKTOP_IPC.allowPopOut, (event, name: unknown) => trustedSender(event) && popOutAllowance.allow(name));

// The title bar the page draws in a pop-out: minimize it, or maximize it and put it back. Only the
// app's page may ask, only of a window it opened, and closing one stays the page's own window.close.
ipcMain.on(DESKTOP_IPC.controlPopOut, (event, request: { name?: unknown; action?: unknown } | null) => {
  if (!trustedSender(event) || !isPopOutName(request?.name) || !isPopOutAction(request.action)) return;
  const window = popOutWindows.get(request.name);
  if (window) controlPopOut(window, request.action);
});

function closePopOuts() {
  for (const window of popOutWindows.values()) if (!window.isDestroyed()) window.close();
}

/**
 * A pop-out stays the blank page the app draws into: it never navigates, opens
 * windows or links in the browser as the app's window does, and its frames (an
 * activity) are held to what the app's are. Its right-click menu keeps it on top.
 */
function guardPopOut(window: BrowserWindow, name: string) {
  popOutWindows.set(name, window);
  window.on("closed", () => {
    if (popOutWindows.get(name) === window) popOutWindows.delete(name);
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (popOutMayNavigate(event.isMainFrame, url, frameMayLoad)) return;
    event.preventDefault();
    if (event.isMainFrame) openExternal(url);
  });
  contents.on("will-redirect", (event, url) => {
    if (!popOutMayNavigate(event.isMainFrame, url, frameMayLoad)) event.preventDefault();
  });
  contents.on("will-frame-navigate", (event) => {
    if (!popOutMayNavigate(event.isMainFrame, event.url, frameMayLoad)) event.preventDefault();
  });
  const showMenu = (edit: Electron.EditFlags | null) =>
    Menu.buildFromTemplate(
      popOutMenu({
        onTop: !window.isDestroyed() && window.isAlwaysOnTop(),
        setOnTop: (on) => setStayOnTop(window, on),
        close: () => !window.isDestroyed() && window.close(),
        edit,
      }),
    ).popup({ window });
  contents.on("context-menu", (_event, params) => showMenu(params.isEditable ? params.editFlags : null));
  // Windows: a right click on the title bar (the part of the page it is dragged by) offers the same,
  // where a page that keeps its own right clicks can't stop it
  if (process.platform === "win32") {
    window.on("system-context-menu", (event) => {
      event.preventDefault();
      showMenu(null);
    });
  }
}

// allow renderer process to update the window title
ipcMain.on(DESKTOP_IPC.setWindowTitle, (event, title: string) => {
  if (!trustedSender(event) || typeof title !== "string" || title.length > 200) return;
  if (mainWindow) {
    mainWindow.setTitle(title);
  }
});

// ---- taskbar, dock and tray badges ----

const attention = new AttentionHost(
  { app, nativeImage, screen },
  () => mainWindow,
  () => tray,
  getTrayIconPath(),
);
let trayCounts = NO_BADGE;

// the page's unread and mention counts; only the two numbers cross, and the
// pictures are drawn here
ipcMain.on(DESKTOP_IPC.badgeCounts, (event, value: unknown) => {
  if (!trustedSender(event)) return;
  attention.setCounts(value);
  const counts = parseBadgeCounts(value);
  if (counts && (counts.unread !== trayCounts.unread || counts.mentions !== trayCounts.mentions)) {
    trayCounts = counts;
    updateTrayMenu();
  }
});

// how long since anyone touched this computer, in any app: someone working
// elsewhere is still at their desk, so their phone need not be pushed to
ipcMain.handle(DESKTOP_IPC.getSystemIdleSeconds, (event) =>
  trustedSender(event) ? powerMonitor.getSystemIdleTime() : null,
);

// a notification arrived: flash the taskbar button and blink the tray icon,
// unless the window is already in front of the user
ipcMain.on(DESKTOP_IPC.flashWindow, (event) => {
  if (!trustedSender(event)) return;
  attention.flash();
});

// ---- system notifications (Windows) ----

// Shown here rather than by the page so that one clicked from the notification
// centre, after its toast has timed out, still opens its conversation; see
// desktopNotifications.ts. The window comes forward before the page is told.
const notifications = new DesktopNotifications((options) => new Notification(options), {
  clicked: (id) => {
    showWindow();
    mainWindow?.webContents.send(DESKTOP_IPC.notificationClicked, id);
  },
  closed: (id) => mainWindow?.webContents.send(DESKTOP_IPC.notificationClosed, id),
});

ipcMain.on(DESKTOP_IPC.showNotification, (event, value: unknown) => {
  if (!trustedSender(event)) return;
  const request = parseNotificationRequest(value);
  if (!request) return;
  const icon = request.icon ? nativeImage.createFromDataURL(request.icon) : undefined;
  notifications.show(request, icon && !icon.isEmpty() ? icon : undefined);
});

ipcMain.on(DESKTOP_IPC.closeNotification, (event, id: unknown) => {
  if (!trustedSender(event) || typeof id !== "string") return;
  notifications.close(id);
});

// the composer's own right-click menu: a page cannot run the browser's paste
// command itself, so it asks for one here. the paste goes to the focused field
// exactly as ctrl+v would, files and all; plain text drops any formatting
ipcMain.on(DESKTOP_IPC.pasteClipboard, (event, plainText: unknown) => {
  if (!trustedSender(event)) return;
  if (plainText === true) event.sender.pasteAndMatchStyle();
  else event.sender.paste();
});

// ---- local control (Stream Deck Control) ----

// Other programs on this computer running the call, through a socket on
// 127.0.0.1 (localControlHost.ts, website/src/docs/extend/local-control.md). It listens
// only while the setting is on, which it is not unless the person turned it
// on. The page never sees the socket or its token: it is handed commands that
// have already been checked, and what it reports is checked before a client is
// sent it.
const localControl = new LocalControlHost({
  file: discoveryFilePath(app.getPath("userData")),
  pid: process.pid,
  appVersion: app.getVersion(),
  page: {
    command: (requestId, command) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (command.action === "setStream" && command.value !== false) shareAsked.grant();
      mainWindow.webContents.send(DESKTOP_IPC.localControlCommand, { requestId, command });
      return true;
    },
    holds: (held) => mainWindow?.webContents.send(DESKTOP_IPC.localControlHolds, held),
  },
  log: (line) => console.log(`[local control] ${line}`),
});

/** start or stop listening, and tell the page, which reports nothing while it is off; answers whether it is on */
async function runLocalControl(enabled: boolean): Promise<boolean> {
  if (enabled) enabled = await localControl.start();
  else localControl.stop();
  mainWindow?.webContents.send(DESKTOP_IPC.localControlEnabled, enabled);
  return enabled;
}

// whether it is listening, which is also whether the page should be reporting
ipcMain.handle(DESKTOP_IPC.getLocalControl, (event) => trustedSender(event) && localControl.running);

// switched on or off in Settings, Desktop App: it starts or stops at once, and
// the choice is kept with this computer's settings. Answers how it now stands,
// which is off when it could not start
ipcMain.handle(DESKTOP_IPC.setLocalControl, async (event, enabled: unknown) => {
  if (!trustedSender(event) || typeof enabled !== "boolean") return false;
  const running = await runLocalControl(enabled);
  // a start that failed changes nothing saved
  if (running === enabled) desktopSettings.setLocalControl(enabled);
  return running;
});

ipcMain.on(DESKTOP_IPC.localControlReport, (event, value: unknown) => {
  if (!trustedSender(event)) return;
  const { kind, value: reported } = (value ?? {}) as { kind?: unknown; value?: unknown };
  localControl.report(kind, reported);
});

ipcMain.on(DESKTOP_IPC.localControlResult, (event, value: unknown) => {
  if (!trustedSender(event)) return;
  localControl.answer(value);
});

// ---- updates ----

const updates = new AutoUpdates({ app, net }, (state) => {
  updateTrayMenu();
  mainWindow?.webContents.send(DESKTOP_IPC.updateStatus, state);
});

// the page shows where the update is at, checks now, and restarts into a downloaded update
ipcMain.handle(DESKTOP_IPC.getUpdateStatus, (event) => (trustedSender(event) ? updates.state : null));

ipcMain.handle(DESKTOP_IPC.checkForUpdates, (event) => {
  if (!trustedSender(event)) return null;
  updates.check();
  return updates.state;
});

ipcMain.on(DESKTOP_IPC.installUpdate, (event) => {
  if (!trustedSender(event)) return;
  updates.install();
});

// build selection: which channel this computer updates from, kept in its
// desktop settings; null where this install doesn't update itself
async function updateChannelState() {
  if (!updates.supported) return null;
  return {
    buildSelection: desktopSettings.channelChoice.buildSelection,
    channel: updates.state.channel,
    channels: await updates.listChannels(),
  };
}

ipcMain.handle(DESKTOP_IPC.getUpdateChannels, (event) => (trustedSender(event) ? updateChannelState() : null));

// a channel the releases listed, or build selection off (back to stable); answers the choice as it then stands
ipcMain.handle(DESKTOP_IPC.setUpdateChannel, async (event, value: unknown) => {
  if (!trustedSender(event) || !updates.supported) return null;
  const { buildSelection, channel } = (value ?? {}) as { buildSelection?: unknown; channel?: unknown };
  if (typeof buildSelection !== "boolean" || !isChannelId(channel)) return null;
  const choice = { buildSelection, updateChannel: buildSelection ? channel : null };
  const next = effectiveChannel(choice, app.getVersion());
  if (updates.offers(next) && updates.setChannel(next)) desktopSettings.setChannelChoice(choice);
  return updateChannelState();
});

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  tray.setContextMenu(
    Menu.buildFromTemplate(
      trayMenu(
        {
          version: app.getVersion(),
          counts: trayCounts,
          hasWindow: !!window,
          visible: !!window?.isVisible() && !window.isMinimized(),
          alwaysOnTop: window?.isAlwaysOnTop() ?? false,
          fullScreen: window?.isFullScreen() ?? false,
          update: updates.state.status,
        },
        {
          open: showWindow,
          hide: () => {
            if (window && !window.isDestroyed()) window.hide();
          },
          alwaysOnTop: (enabled) => {
            if (window && !window.isDestroyed()) window.setAlwaysOnTop(enabled);
            updateTrayMenu();
          },
          fullScreen: (enabled) => {
            showWindow();
            if (window && !window.isDestroyed()) window.setFullScreen(enabled);
          },
          resetZoom: () => {
            if (window && !window.isDestroyed()) window.webContents.setZoomLevel(0);
          },
          checkUpdates: () => {
            updates.check();
          },
          installUpdate: () => {
            updates.install();
          },
          quit: () => app.quit(),
        },
      ),
    ),
  );
}

app.on("before-quit", () => {
  quitting = true;
});

app.on("will-quit", () => {
  stopAppAudio();
  clearInputBindings();
  // clients are told the app is going, and its discovery file goes with it
  localControl.stop();
});

app.whenReady().then(async () => {
  // Dates follow the system's regional format rather than Chromium's interface
  // language. Read before the window exists: its preload is started with it.
  systemDateFormat = await readSystemDateFormat({
    platform: process.platform,
    env: process.env,
    systemLocale: () => app.getSystemLocale(),
    macDefault: (key) => systemPreferences.getUserDefault(key, "boolean") === true,
  });

  // clipboard-sanitized-write lets "Copy image" put a PNG on the clipboard; reading stays denied
  // (the composer's Paste runs the paste command instead, through edit:paste)
  // fullscreen is what an element's requestFullscreen asks for, used by a call's stream view
  const allowedPermissions = new Set([
    "media",
    "display-capture",
    "notifications",
    "speaker-selection",
    "clipboard-sanitized-write",
    "fullscreen",
  ]);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(
      !!mainWindow &&
        contents === mainWindow.webContents &&
        isTrustedUrl(details.requestingUrl) &&
        allowedPermissions.has(permission),
    );
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
    return (
      !!mainWindow &&
      contents === mainWindow.webContents &&
      isTrustedUrl(details.requestingUrl || contents.getURL()) &&
      allowedPermissions.has(permission)
    );
  });
  // the built page, at refract://app
  serveApp(path.join(appDir, "frontend/dist"));
  // create main window
  createWindow();
  started = true;

  // create tray icon with context menu
  if (!development) refreshLauncherIcon(process.env.APPIMAGE, getIconPath());
  tray = new Tray(getTrayIconPath());
  // on Windows and Linux a click on the icon opens the window; macOS opens the menu
  tray.on("click", () => showWindow());
  updateTrayMenu();
  attention.render();

  updates.start(effectiveChannel(desktopSettings.channelChoice, app.getVersion()));

  if (desktopSettings.localControl) void runLocalControl(true);

  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      // taken by every request, so one left over by a share that had its own gesture serves no later one
      const asked = shareAsked.take();
      if (
        !mainWindow ||
        request.frame !== mainWindow.webContents.mainFrame ||
        !isTrustedUrl(request.frame.url) ||
        !(request.userGesture || asked)
      ) {
        callback({});
        return;
      }
      // a new share replaces any app picked for an earlier one
      appChoice.clear();
      try {
        const [sources, listing] = await Promise.all([
          desktopCapturer.getSources({
            types: ["screen", "window"],
            thumbnailSize: { width: 320, height: 180 },
            fetchWindowIcons: true,
          }),
          request.audioRequested ? appAudio.listApps() : Promise.resolve<AppListing>(NO_APPS),
        ]);
        if (!sources.length || !mainWindow) {
          callback({});
          return;
        }
        // Electron loops back the whole system's audio (less this app's own)
        // only on Windows; on Linux the capture module links it, as it does one
        // app's sound alone on both
        const loopback = process.platform === "win32";
        const audio = request.audioRequested && (loopback || listing.system);
        const { offered: offeredApps, pids, windowApps } = offerApps(listing.apps);
        const share = (answer: PickerAnswer | null) => {
          const source = answer && sources.find((candidate) => candidate.id === answer.sourceId);
          if (!source) {
            callback({});
            return;
          }
          // the page asks for a picked app's sound, or Linux's system sound, once the picture is shared (app-audio:start)
          if (answer.audio.kind === "app") appChoice.choose({ kind: "app", pid: pids.get(answer.audio.appId)! });
          else if (answer.audio.kind === "system" && !loopback) appChoice.choose({ kind: "system" });
          // Electron hands a string straight to Chromium as the capture device,
          // though its types only name "loopback" and "loopbackWithMute"
          const sound =
            answer.audio.kind === "system" && loopback
              ? { audio: systemAudioDevice(os.release()) as Electron.Streams["audio"] }
              : {};
          callback({ video: source, ...sound });
        };
        const sourceIds = sources.map((source) => source.id);
        const offeredAudio = { system: audio, appIds: [...pids.keys()] };
        // Even one source still needs the renderer's quality, encoder and sound choices.
        const offered: OfferedSource[] = sources.map((source) => ({
          id: source.id,
          name: source.name,
          kind: sourceKind(source.id),
          thumbnail: source.thumbnail.isEmpty() ? "" : source.thumbnail.toDataURL(),
          icon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : null,
          audioAppId: sourceAudioApp(source.id, windowApps),
        }));
        const { requestId, result } = screenPicks.begin(sourceIds, offeredAudio);
        const pickerRequest: PickerRequest = { requestId, sources: offered, audio, apps: offeredApps };
        mainWindow.webContents.send(DESKTOP_IPC.screenShareChoose, pickerRequest);
        share(await result);
      } catch {
        callback({});
      }
      // Keep source and encoding choices in the app's one-step dialog on all desktops.
    },
    { useSystemPicker: false },
  );

  // the dock icon on macOS, which also brings back a window closed to the tray
  app.on("activate", () => showWindow());
});

app.on("window-all-closed", function () {
  if (process.platform !== "darwin") app.quit();
});
