// electron-only api type definitions (electron/src/preload/preload.js)

/** a push to talk binding as the desktop app's input hook needs it */
export type ElectronPushToTalkBinding = { kind: "key"; code: string } | { kind: "mouse"; button: number };

/**
 * A hotkey as the desktop app's input hook needs it: the control it runs, and
 * the key or mouse button with the modifiers held with it
 */
export interface ElectronHotkey {
  action: string;
  binding: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } & (
    | { kind: "key"; code: string }
    | { kind: "mouse"; button: number }
  );
}

/** one screen or window offered by the desktop app's share picker */
export interface ScreenShareSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  /** a small preview as a data URL; empty when the system gave none */
  thumbnail: string;
  icon: string | null;
  /** app audio matched to this window by the desktop app; absent on older builds */
  audioAppId?: string | null;
}

/** a running app whose sound alone the desktop app can share with the picture */
export interface ScreenShareApp {
  /** stands for the app in this request only */
  id: string;
  name: string;
  icon: string | null;
}

export interface ScreenSharePickRequest {
  requestId: number;
  sources: ScreenShareSource[];
  /** whether the system's audio can be shared along with it */
  audio: boolean;
  /** apps whose sound can be shared instead; absent from older desktop builds */
  apps?: ScreenShareApp[];
}

/**
 * How the desktop app answers a request for the picked sound: "started" posts
 * it on a port (Windows), "device" plays it into a virtual microphone for the
 * page to open (Linux).
 */
export type AppAudioStartStatus = "none" | "failed" | "started" | "device";

/** where the desktop app's own update is at (electron/src/main/autoUpdate.ts) */
export type AppUpdateStatus =
  | { state: "unsupported" }
  | { state: "idle"; checkedAt: number | null }
  | { state: "checking" }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  // version: the update that was found but failed to download or install
  | { state: "error"; message: string; version?: string };

export interface AppUpdateState {
  /** the version of the desktop app that is running */
  appVersion: string;
  /** the channel it updates from ("latest" is stable); absent from older desktop builds */
  channel?: string;
  status: AppUpdateStatus;
}

/** a channel of builds GitHub's releases offer (electron/src/main/autoUpdate.ts) */
export interface UpdateChannel {
  id: string;
  name: string;
  /** the version the channel is at, when known */
  version: string | null;
  /** when that version was published, in ms since the epoch, when known */
  publishedAt: number | null;
}

/** this computer's choice of build channel */
export interface UpdateChannelState {
  /** whether build selection is on; null until first set, while the app follows its build's own channel */
  buildSelection: boolean | null;
  /** the channel updates come from */
  channel: string;
  /** what the releases offer, stable first; null when they couldn't be listed */
  channels: UpdateChannel[] | null;
}

/** a system notification the desktop app shows for the page, on Windows (electron/src/main/desktopNotifications.ts) */
export interface ElectronNotificationRequest {
  /** comes back when it is clicked or dismissed */
  id: string;
  title: string;
  body?: string;
  /** a PNG data URL; the app takes no other kind of picture */
  icon?: string | null;
  tag?: string | null;
  requireInteraction?: boolean;
}

/**
 * A command from a program outside the app, through the desktop app's local control
 * (electron/src/main/localControl.ts), once the desktop app has checked it. Only the action and
 * the parameters the protocol gives it ever reach the page.
 */
export type LocalControlCommand =
  | { action: "joinChannel"; channelId: number }
  | { action: "leaveCall" | "stopSound" | "openNotifications" }
  | { action: "setMute" | "setDeafen" | "setStream" | "setCamera"; value: boolean | "toggle" }
  | { action: "setInputMode"; value: "voiceActivity" | "pushToTalk" | "toggle" }
  // a sound's id is its own only within its server, so a sound is always named by both
  | { action: "playSound"; serverId: number; soundId: number };

/** what the page reports to local control; `people` only to a build that lists it in `localControlReports` */
export type LocalControlReport = "state" | "channels" | "sounds" | "people";

/** what the page answers a local control command with */
export type LocalControlResult = { ok: true } | { ok: false; error: string; message?: string };

/** the computer's regional format (electron/src/main/systemDateFormat.ts) */
export interface SystemDateFormat {
  /** a BCP 47 tag, such as en-AU */
  locale: string;
  /** the 12 or 24 hour clock, where the person set one; null follows the locale */
  hourCycle: "h12" | "h23" | null;
}

export interface ElectronAPI {
  minimizeWindow: () => void;
  maximizeWindow: () => void;
  closeWindow: () => void;
  /** native desktop blur; false means disabled or unavailable on this system */
  setWindowGlass?: (enabled: boolean) => Promise<boolean>;
  /** restore and focus the desktop window when a system notification is clicked */
  focusWindow?: () => void;
  /**
   * Windows only: system notifications shown by the app itself, which brings its window
   * forward when one is clicked, even from the notification centre after it timed out
   */
  showNotification?: (notification: ElectronNotificationRequest) => void;
  closeNotification?: (id: string) => void;
  onNotificationClick?: (callback: (id: string) => void) => () => void;
  /** dismissed by the user or taken away by the system, without a click */
  onNotificationClosed?: (callback: (id: string) => void) => () => void;
  setWindowTitle?: (title: string) => void;
  /**
   * Say the name the next window.open will give a pop-out window (lib/popOut.ts), resolving
   * whether it may open; absent from desktop builds without pop-outs
   */
  allowPopOut?: (name: string) => Promise<boolean>;
  /**
   * Minimize a pop-out window, or maximize it and put it back, by the name it was opened under:
   * what the title bar drawn in it asks for. Present in the builds whose pop-outs come without the
   * system's title bar, which is how the page knows to draw one
   */
  controlPopOut?: (name: string, action: "minimize" | "maximize") => void;
  /** whether closing the window hides it to the tray instead of quitting; this computer's setting */
  getCloseToTray?: () => Promise<boolean>;
  setCloseToTray?: (enabled: boolean) => void;
  /** Linux only: draw without the GPU compositor, from the next start; this computer's setting */
  getDisableGpuCompositing?: () => Promise<boolean>;
  setDisableGpuCompositing?: (enabled: boolean) => void;
  /** whether the app starts when the user signs in to the computer; null where this build cannot offer it */
  getLaunchAtLogin?: () => Promise<boolean | null>;
  /** resolves the setting as it now stands */
  setLaunchAtLogin?: (enabled: boolean) => Promise<boolean | null>;
  /** optional throughout: an older desktop build may be running a newer page */
  setPushToTalkBinding?: (binding: ElectronPushToTalkBinding | null) => Promise<boolean>;
  onPushToTalk?: (callback: (pressed: boolean) => void) => () => void;
  /** the hotkeys heard while the window is not focused; resolves the controls that are */
  setHotkeys?: (hotkeys: ElectronHotkey[]) => Promise<string[]>;
  /** a hotkey pressed while the window is not focused: the control it runs */
  onHotkey?: (callback: (action: string) => void) => () => void;
  onScreenSharePick?: (callback: (request: ScreenSharePickRequest) => void) => () => void;
  /** audio is true for the system's sound, or an offered app's id */
  chooseScreenShareSource?: (requestId: number, sourceId: string | null, audio: boolean | string) => void;
  startAppAudio?: () => Promise<AppAudioStartStatus>;
  stopAppAudio?: () => void;
  onAppAudioEnded?: (callback: () => void) => () => void;
  getUpdateStatus?: () => Promise<AppUpdateState | null>;
  checkForUpdates?: () => Promise<AppUpdateState | null>;
  installUpdate?: () => void;
  onUpdateStatus?: (callback: (state: AppUpdateState) => void) => () => void;
  /** null where this install doesn't update itself */
  getUpdateChannels?: () => Promise<UpdateChannelState | null>;
  /** checks the chosen channel straight away; resolves the choice as it then stands */
  setUpdateChannel?: (buildSelection: boolean, channel: string) => Promise<UpdateChannelState | null>;
  /** badge the taskbar or dock and tray icon; mentions are counted, other unread shows as a dot */
  setBadgeCounts?: (unread: number, mentions: number) => void;
  /** flash the taskbar button and blink the tray icon; ignored while the window is focused */
  flashWindow?: () => void;
  /** seconds since the last keyboard or mouse input anywhere on the computer */
  getSystemIdleSeconds?: () => Promise<number | null>;
  /** paste into the focused field as ctrl+v does, or as plain text; the paste event carries the clipboard */
  pasteClipboard?: (plainText: boolean) => void;
  /**
   * Local control (Stream Deck Control): whether other programs on this computer may run
   * the call; this computer's setting, off by default. Absent from older desktop builds.
   */
  getLocalControl?: () => Promise<boolean>;
  /** resolves whether it is now on, which it is not when it could not start */
  setLocalControl?: (enabled: boolean) => Promise<boolean>;
  onLocalControl?: (callback: (enabled: boolean) => void) => () => void;
  /** what the protocol reports of the app; the desktop app checks it before a client is sent it */
  reportLocalControl?: (kind: LocalControlReport, value: unknown) => void;
  /** which reports this build takes; absent from builds that take only the state, channels and sounds */
  localControlReports?: readonly string[];
  /** a checked command to run, answered once by its number */
  onLocalControlCommand?: (
    callback: (request: { requestId: number; command: LocalControlCommand }) => void,
  ) => () => void;
  answerLocalControl?: (requestId: number, result: LocalControlResult) => void;
  /** whether a program outside the app is holding push to talk, and push to mute */
  onLocalControlHolds?: (callback: (held: { talk: boolean; mute: boolean }) => void) => () => void;
  /**
   * How the computer writes dates and times, which the page's own locale may not match
   * (lib/systemDateFormat.ts); null where the system does not say, absent from older desktop builds
   */
  dateFormat?: SystemDateFormat | null;
  platform: string;
  isElectron: boolean;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
