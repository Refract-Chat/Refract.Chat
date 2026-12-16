// scripts/build-preload.mjs injects the shared identifiers into dist/preload/preload.cjs.
const { APP_AUDIO_PORT_MESSAGE, DATE_FORMAT_ARG, DESKTOP_IPC } = __DESKTOP_PROTOCOL__;
const { contextBridge, ipcRenderer } = require("electron");

/** what the page may report to local control: the protocol's state, voice channels, sounds and the call's people */
const LOCAL_CONTROL_REPORTS = ["state", "channels", "sounds", "people"];

/** subscribe to one main-process message; the page never sees the IPC event itself */
const subscribe = (channel, map, callback) => {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, value) => callback(map(value));
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

// How this computer writes dates and times, handed over as an argument so the
// page has it before it formats anything. Only a locale tag and a clock cross.
const systemDateFormat = () => {
  const argument = (process.argv ?? []).find((value) => typeof value === "string" && value.startsWith(DATE_FORMAT_ARG));
  const [locale, hourCycle] = argument ? argument.slice(DATE_FORMAT_ARG.length).split(";") : [];
  if (!locale || !/^[A-Za-z0-9-]{2,35}$/.test(locale)) return null;
  return { locale, hourCycle: hourCycle === "h12" || hourCycle === "h23" ? hourCycle : null };
};

// expose electron api to renderer process
contextBridge.exposeInMainWorld("electronAPI", {
  // window controls
  focusWindow: () => ipcRenderer.send(DESKTOP_IPC.focusWindow),
  minimizeWindow: () => ipcRenderer.send(DESKTOP_IPC.minimizeWindow),
  maximizeWindow: () => ipcRenderer.send(DESKTOP_IPC.maximizeWindow),
  closeWindow: () => ipcRenderer.send(DESKTOP_IPC.closeWindow),
  // Resolve true when this platform can show the desktop through native glass.
  setWindowGlass: (enabled) => ipcRenderer.invoke(DESKTOP_IPC.setWindowGlass, enabled === true),

  // close to tray: whether closing the window hides it to the tray instead of
  // quitting (this computer's setting, off by default); only a boolean crosses
  getCloseToTray: () => ipcRenderer.invoke(DESKTOP_IPC.getCloseToTray),
  setCloseToTray: (enabled) => ipcRenderer.send(DESKTOP_IPC.setCloseToTray, enabled === true),

  // Linux graphics workaround: the saved choice, applied when the app next starts; only a boolean crosses
  getDisableGpuCompositing: () => ipcRenderer.invoke(DESKTOP_IPC.getDisableGpuCompositing),
  setDisableGpuCompositing: (enabled) => ipcRenderer.send(DESKTOP_IPC.setDisableGpuCompositing, enabled === true),

  // starting the app when the user signs in to Windows, macOS or Linux; the
  // system keeps it. both resolve the setting as it stands, null where this
  // build cannot offer it; only a boolean crosses
  getLaunchAtLogin: () => ipcRenderer.invoke(DESKTOP_IPC.getLaunchAtLogin),
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke(DESKTOP_IPC.setLaunchAtLogin, enabled === true),

  // set the title from renderer
  setWindowTitle: (title) => ipcRenderer.send(DESKTOP_IPC.setWindowTitle, title),

  // pop-out windows: say the name the next window.open will use, resolving
  // whether it may; only the name crosses, and the page opens the window itself
  allowPopOut: (name) => ipcRenderer.invoke(DESKTOP_IPC.allowPopOut, typeof name === "string" ? name : ""),
  // and, from the title bar the page draws in one, minimize or maximize it by
  // that name; only the two strings cross, and the main process checks both
  controlPopOut: (name, action) =>
    ipcRenderer.send(DESKTOP_IPC.controlPopOut, {
      name: typeof name === "string" ? name : "",
      action: typeof action === "string" ? action : "",
    }),

  // push to talk while the window is not focused: set the binding (null turns
  // it off), resolving to whether it works unfocused, and hear presses
  setPushToTalkBinding: (binding) => ipcRenderer.invoke(DESKTOP_IPC.setPushToTalkBinding, binding),
  onPushToTalk: (callback) => subscribe(DESKTOP_IPC.pushToTalkState, (pressed) => pressed === true, callback),

  // hotkeys for the call's controls, heard while the window is not focused: set
  // what is bound (a list of { action, binding }; empty turns them off),
  // resolving to the controls that work unfocused, and hear which control was
  // asked for. only its name comes back, never the key
  setHotkeys: (hotkeys) => ipcRenderer.invoke(DESKTOP_IPC.setHotkeys, Array.isArray(hotkeys) ? hotkeys : []),
  onHotkey: (callback) => subscribe(DESKTOP_IPC.hotkeyPressed, String, callback),

  // choosing what to share: the main process asks, the page answers once.
  // audio is true for the system's sound, or the id of an offered app
  onScreenSharePick: (callback) => subscribe(DESKTOP_IPC.screenShareChoose, (request) => request, callback),
  chooseScreenShareSource: (requestId, sourceId, audio) =>
    ipcRenderer.send(DESKTOP_IPC.screenShareChosen, {
      requestId,
      sourceId,
      audio: typeof audio === "string" && /^app:\d{1,3}$/.test(audio) ? audio : audio === true,
    }),

  // sharing one app's sound (Windows, Linux) or the system's (Linux): start
  // the sound picked for the share, resolving "started" (posted to the page as
  // a port, below), "device" (playing into a virtual microphone for the page to
  // open; Linux), "failed", or "none" when none was picked; stop ends the
  // capture, and ended is heard if it stops by itself
  startAppAudio: () => ipcRenderer.invoke(DESKTOP_IPC.appAudioStart),
  stopAppAudio: () => ipcRenderer.send(DESKTOP_IPC.appAudioStop),
  onAppAudioEnded: (callback) => subscribe(DESKTOP_IPC.appAudioEnded, () => undefined, callback),

  // updates: the running version and where its update is at, checking now,
  // and restarting into an update that has downloaded
  getUpdateStatus: () => ipcRenderer.invoke(DESKTOP_IPC.getUpdateStatus),
  checkForUpdates: () => ipcRenderer.invoke(DESKTOP_IPC.checkForUpdates),
  installUpdate: () => ipcRenderer.send(DESKTOP_IPC.installUpdate),
  onUpdateStatus: (callback) => subscribe(DESKTOP_IPC.updateStatus, (state) => state, callback),

  // build selection: the channels the update bucket offers and the one this
  // computer follows (null where this build doesn't update itself), and
  // choosing one, which checks it straight away; resolves the choice as it stands
  getUpdateChannels: () => ipcRenderer.invoke(DESKTOP_IPC.getUpdateChannels),
  setUpdateChannel: (buildSelection, channel) =>
    ipcRenderer.invoke(DESKTOP_IPC.setUpdateChannel, {
      buildSelection: buildSelection === true,
      channel: typeof channel === "string" ? channel : "",
    }),

  // the taskbar, dock and tray badges: only the two counts are sent, as whole
  // numbers; the main process draws the badges itself
  setBadgeCounts: (unread, mentions) => {
    ipcRenderer.send(DESKTOP_IPC.badgeCounts, {
      unread: Number.isInteger(unread) && unread > 0 ? unread : 0,
      mentions: Number.isInteger(mentions) && mentions > 0 ? mentions : 0,
    });
  },

  // flash the taskbar button and tray icon for a notification; ignored while
  // the window is focused
  flashWindow: () => ipcRenderer.send(DESKTOP_IPC.flashWindow),

  // seconds since the last keyboard or mouse input anywhere on the computer,
  // so the page knows its user is still at their desk while in another app
  getSystemIdleSeconds: () => ipcRenderer.invoke(DESKTOP_IPC.getSystemIdleSeconds),

  // the composer's right-click Paste: paste into the focused field as ctrl+v
  // does, or as plain text. only that choice crosses; the clipboard reaches the
  // page through the paste event, never this bridge
  pasteClipboard: (plainText) => {
    ipcRenderer.send(DESKTOP_IPC.pasteClipboard, plainText === true);
  },

  // local control (Stream Deck Control): whether other programs on this computer
  // may run the call, a setting of this computer that is off by default. The
  // page hears when it changes, reports what the protocol reports (its state,
  // voice channels, sounds and the people in its call, each checked again by
  // the main process), is
  // handed checked commands to run and answers each by its number, and hears
  // whether a client is holding push to talk or push to mute. The socket and
  // its token stay in the main process: nothing here reaches either
  getLocalControl: () => ipcRenderer.invoke(DESKTOP_IPC.getLocalControl),
  setLocalControl: (enabled) => ipcRenderer.invoke(DESKTOP_IPC.setLocalControl, enabled === true),
  onLocalControl: (callback) => subscribe(DESKTOP_IPC.localControlEnabled, (enabled) => enabled === true, callback),
  reportLocalControl: (kind, value) => {
    if (LOCAL_CONTROL_REPORTS.includes(kind)) ipcRenderer.send(DESKTOP_IPC.localControlReport, { kind, value });
  },
  // which of those this build takes, so a newer page leaves out what an older build would drop
  localControlReports: [...LOCAL_CONTROL_REPORTS],
  onLocalControlCommand: (callback) =>
    subscribe(
      DESKTOP_IPC.localControlCommand,
      (request) => ({ requestId: request?.requestId, command: request?.command }),
      callback,
    ),
  answerLocalControl: (requestId, result) =>
    ipcRenderer.send(DESKTOP_IPC.localControlResult, {
      requestId,
      ok: result?.ok === true,
      error: typeof result?.error === "string" ? result.error : null,
      message: typeof result?.message === "string" ? result.message : null,
    }),
  onLocalControlHolds: (callback) =>
    subscribe(
      DESKTOP_IPC.localControlHolds,
      (held) => ({ talk: held?.talk === true, mute: held?.mute === true }),
      callback,
    ),

  // Windows notifications, shown by the main process: Electron closes a page's
  // own Notification once its toast times out into the notification centre, and
  // a click there would reach nothing. Only these fields cross, and only the
  // notification's id comes back. Elsewhere the page's own Notification works.
  ...(process.platform === "win32"
    ? {
        showNotification: (notification) =>
          ipcRenderer.send(DESKTOP_IPC.showNotification, {
            id: String(notification?.id),
            title: String(notification?.title ?? ""),
            body: String(notification?.body ?? ""),
            icon: typeof notification?.icon === "string" ? notification.icon : null,
            tag: typeof notification?.tag === "string" ? notification.tag : null,
            requireInteraction: notification?.requireInteraction === true,
          }),
        closeNotification: (id) => ipcRenderer.send(DESKTOP_IPC.closeNotification, String(id)),
        onNotificationClick: (callback) => subscribe(DESKTOP_IPC.notificationClicked, String, callback),
        onNotificationClosed: (callback) => subscribe(DESKTOP_IPC.notificationClosed, String, callback),
      }
    : {}),

  // platform info
  platform: process.platform,

  // the system's regional date and time format, null where it is not known
  dateFormat: systemDateFormat(),

  // check if running in electron
  isElectron: true,
});

// A port cannot cross the context bridge, so the port a shared app's sound
// comes on is handed to the page the way Electron documents: posted to its own
// window. frontend/src/lib/appAudio.ts listens for this message.
ipcRenderer.on(DESKTOP_IPC.appAudioPort, (event) => {
  const [port] = event.ports;
  if (port) window.postMessage({ type: APP_AUDIO_PORT_MESSAGE }, "*", [port]);
});
