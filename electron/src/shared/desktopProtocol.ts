/** Transport identifiers shared by the desktop host, sandboxed preload and audio renderer. */
export const DESKTOP_IPC = {
  focusWindow: "window:focus",
  minimizeWindow: "window:minimize",
  maximizeWindow: "window:maximize",
  closeWindow: "window:close",
  setWindowGlass: "window:set-glass",
  getCloseToTray: "window:get-close-to-tray",
  setCloseToTray: "window:set-close-to-tray",
  getDisableGpuCompositing: "graphics:get-disable-gpu-compositing",
  setDisableGpuCompositing: "graphics:set-disable-gpu-compositing",
  getLaunchAtLogin: "startup:get-launch-at-login",
  setLaunchAtLogin: "startup:set-launch-at-login",
  setWindowTitle: "window:set-title",
  allowPopOut: "window:allow-pop-out",
  controlPopOut: "window:control-pop-out",
  setPushToTalkBinding: "ptt:set-binding",
  pushToTalkState: "ptt:state",
  setHotkeys: "hotkeys:set",
  hotkeyPressed: "hotkeys:pressed",
  screenShareChoose: "screen-share:choose",
  screenShareChosen: "screen-share:chosen",
  appAudioStart: "app-audio:start",
  appAudioStop: "app-audio:stop",
  appAudioEnded: "app-audio:ended",
  appAudioPort: "app-audio:port",
  getUpdateStatus: "update:get-status",
  checkForUpdates: "update:check",
  installUpdate: "update:install",
  updateStatus: "update:status",
  getUpdateChannels: "update:get-channels",
  setUpdateChannel: "update:set-channel",
  badgeCounts: "attention:badge",
  flashWindow: "attention:flash",
  getSystemIdleSeconds: "system:get-idle-seconds",
  pasteClipboard: "edit:paste",
  showNotification: "notification:show",
  closeNotification: "notification:close",
  notificationClicked: "notification:clicked",
  notificationClosed: "notification:closed",
  getLocalControl: "local-control:get",
  setLocalControl: "local-control:set",
  localControlEnabled: "local-control:enabled",
  localControlReport: "local-control:report",
  localControlCommand: "local-control:command",
  localControlResult: "local-control:result",
  localControlHolds: "local-control:holds",
} as const;

/**
 * The argument the window's preload is started with, carrying the computer's
 * date and time format as "<locale>" or "<locale>;<hour cycle>" (systemDateFormat.ts).
 */
export const DATE_FORMAT_ARG = "--refract-date-format=";

export const APP_AUDIO_PORT_MESSAGE = "refract:app-audio-port";
export const APP_AUDIO_PROCESSOR = "refract-app-audio";

/**
 * The devices a Linux share's sound adds while it runs (venmic, in
 * linuxAudioWorker): the virtual microphone the page opens for that sound, and
 * the sink behind it, which also shows up as "Monitor of vencord-sink". None of
 * them is ever offered as the person's own microphone or speakers.
 */
export const SHARE_AUDIO_DEVICE = "vencord-screen-share";
export const SHARE_AUDIO_DEVICE_NAMES = [SHARE_AUDIO_DEVICE, "vencord-sink"] as const;
