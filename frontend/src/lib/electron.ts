// expose a safe wrapper for electron api calls to the renderer process
// if we are not in electron, this should no-op

import type {
  AppAudioStartStatus,
  AppUpdateState,
  ElectronHotkey,
  ElectronPushToTalkBinding,
  LocalControlCommand,
  LocalControlReport,
  LocalControlResult,
  ScreenSharePickRequest,
  UpdateChannelState,
} from "../electron";

export type {
  AppAudioStartStatus,
  AppUpdateState,
  AppUpdateStatus,
  ElectronAPI,
  ElectronHotkey,
  ElectronPushToTalkBinding,
  LocalControlCommand,
  LocalControlReport,
  LocalControlResult,
  ScreenShareApp,
  ScreenSharePickRequest,
  ScreenShareSource,
  UpdateChannel,
  UpdateChannelState,
} from "../electron";

// safe wrapper for electron api calls
export const electronAPI = {
  // check if running in electron
  isElectron(): boolean {
    return typeof window !== "undefined" && !!window.electronAPI?.isElectron;
  },

  // get platform info
  getPlatform(): string | null {
    return window.electronAPI?.platform ?? null;
  },

  // window control methods
  minimizeWindow(): void {
    if (window.electronAPI?.minimizeWindow) {
      window.electronAPI.minimizeWindow();
    }
  },

  maximizeWindow(): void {
    if (window.electronAPI?.maximizeWindow) {
      window.electronAPI.maximizeWindow();
    }
  },

  closeWindow(): void {
    if (window.electronAPI?.closeWindow) {
      window.electronAPI.closeWindow();
    }
  },

  /** Bring the desktop window forward; web notifications retain browser focus behavior. */
  focusWindow(): void {
    if (typeof window === "undefined") return;
    try {
      if (window.electronAPI?.focusWindow) {
        window.electronAPI.focusWindow();
        return;
      }
    } catch {
      // Older or unavailable desktop bridges must not block notification navigation.
    }
    try {
      window.focus();
    } catch {
      // Browsers may decline to raise a window; its conversation can still open.
    }
  },

  /** whether this is a desktop build that can close to the tray; never true in a browser */
  hasCloseToTray(): boolean {
    return electronAPI.isElectron() && !!window.electronAPI?.getCloseToTray && !!window.electronAPI.setCloseToTray;
  },

  async getCloseToTray(): Promise<boolean> {
    try {
      return (await window.electronAPI?.getCloseToTray?.()) === true;
    } catch {
      return false;
    }
  },

  setCloseToTray(enabled: boolean): void {
    window.electronAPI?.setCloseToTray?.(enabled);
  },

  /** whether this is a Linux desktop build that can turn off GPU compositing; never true in a browser */
  hasDisableGpuCompositing(): boolean {
    return (
      electronAPI.isElectron() &&
      electronAPI.getPlatform() === "linux" &&
      !!window.electronAPI?.getDisableGpuCompositing &&
      !!window.electronAPI.setDisableGpuCompositing
    );
  },

  async getDisableGpuCompositing(): Promise<boolean> {
    try {
      return (await window.electronAPI?.getDisableGpuCompositing?.()) === true;
    } catch {
      return false;
    }
  },

  setDisableGpuCompositing(enabled: boolean): void {
    window.electronAPI?.setDisableGpuCompositing?.(enabled);
  },

  /** whether this desktop build has the start-at-sign-in setting; a packaged build may still answer null */
  hasLaunchAtLogin(): boolean {
    return electronAPI.isElectron() && !!window.electronAPI?.getLaunchAtLogin && !!window.electronAPI.setLaunchAtLogin;
  },

  /** null where it cannot be offered, such as a development run */
  async getLaunchAtLogin(): Promise<boolean | null> {
    try {
      const enabled = await window.electronAPI?.getLaunchAtLogin?.();
      return typeof enabled === "boolean" ? enabled : null;
    } catch {
      return null;
    }
  },

  async setLaunchAtLogin(enabled: boolean): Promise<boolean | null> {
    try {
      const now = await window.electronAPI?.setLaunchAtLogin?.(enabled);
      return typeof now === "boolean" ? now : null;
    } catch {
      return null;
    }
  },

  setWindowTitle(title: string): void {
    if (window.electronAPI?.setWindowTitle) {
      window.electronAPI.setWindowTitle(title);
    }
  },

  /** whether push to talk can be heard while the window is not focused */
  hasGlobalPushToTalk(): boolean {
    return !!window.electronAPI?.setPushToTalkBinding && !!window.electronAPI.onPushToTalk;
  },

  /** resolves whether the binding also works unfocused; null turns it off */
  async setPushToTalkBinding(binding: ElectronPushToTalkBinding | null): Promise<boolean> {
    try {
      return (await window.electronAPI?.setPushToTalkBinding?.(binding)) === true;
    } catch {
      return false;
    }
  },

  onPushToTalk(callback: (pressed: boolean) => void): () => void {
    return window.electronAPI?.onPushToTalk?.(callback) ?? (() => {});
  },

  /** whether this desktop build hears hotkeys while its window is not focused */
  hasGlobalHotkeys(): boolean {
    return !!window.electronAPI?.setHotkeys && !!window.electronAPI.onHotkey;
  },

  /**
   * Resolves the controls whose hotkeys also work unfocused: none where the system
   * refuses to let the app listen, and not one whose key it cannot watch. None turns them off.
   */
  async setHotkeys(hotkeys: ElectronHotkey[]): Promise<string[]> {
    try {
      const heard = await window.electronAPI?.setHotkeys?.(hotkeys);
      return Array.isArray(heard) ? heard.filter((action): action is string => typeof action === "string") : [];
    } catch {
      return [];
    }
  },

  onHotkey(callback: (action: string) => void): () => void {
    return window.electronAPI?.onHotkey?.(callback) ?? (() => {});
  },

  /** the desktop app asking which screen or window to share */
  hasScreenSharePicker(): boolean {
    return !!window.electronAPI?.onScreenSharePick && !!window.electronAPI?.chooseScreenShareSource;
  },

  onScreenSharePick(callback: (request: ScreenSharePickRequest) => void): () => void {
    return window.electronAPI?.onScreenSharePick?.(callback) ?? (() => {});
  },

  /** answer the open share request; a null source cancels it. audio is true for the system's sound, or an offered app's id */
  chooseScreenShareSource(requestId: number, sourceId: string | null, audio: boolean | string): void {
    window.electronAPI?.chooseScreenShareSource?.(requestId, sourceId, audio);
  },

  /** whether this desktop build can share one app's sound (lib/appAudio) */
  hasAppAudio(): boolean {
    return !!window.electronAPI?.startAppAudio && !!window.electronAPI.stopAppAudio;
  },

  /** start the sound of the app picked for the share just made */
  async startAppAudio(): Promise<AppAudioStartStatus> {
    try {
      const status = await window.electronAPI?.startAppAudio?.();
      return status === "started" || status === "device" || status === "failed" ? status : "none";
    } catch {
      return "failed";
    }
  },

  stopAppAudio(): void {
    window.electronAPI?.stopAppAudio?.();
  },

  onAppAudioEnded(callback: () => void): () => void {
    return window.electronAPI?.onAppAudioEnded?.(callback) ?? (() => {});
  },

  /** whether this desktop build reports its own updates */
  hasAppUpdates(): boolean {
    return !!window.electronAPI?.getUpdateStatus && !!window.electronAPI.onUpdateStatus;
  },

  async getUpdateState(): Promise<AppUpdateState | null> {
    try {
      return (await window.electronAPI?.getUpdateStatus?.()) ?? null;
    } catch {
      return null;
    }
  },

  /** start a check now; the result arrives through onUpdateState */
  async checkForUpdates(): Promise<AppUpdateState | null> {
    try {
      return (await window.electronAPI?.checkForUpdates?.()) ?? null;
    } catch {
      return null;
    }
  },

  /** quit and restart into a downloaded update */
  installUpdate(): void {
    if (!window.electronAPI?.installUpdate) return;
    window.dispatchEvent(new Event("app-update:before-install"));
    window.electronAPI?.installUpdate?.();
  },

  onUpdateState(callback: (state: AppUpdateState) => void): () => void {
    return window.electronAPI?.onUpdateStatus?.(callback) ?? (() => {});
  },

  /** whether this desktop build can switch between channels of builds */
  hasUpdateChannels(): boolean {
    return !!window.electronAPI?.getUpdateChannels && !!window.electronAPI.setUpdateChannel;
  },

  /** null where this install doesn't update itself, or the desktop app couldn't answer */
  async getUpdateChannels(): Promise<UpdateChannelState | null> {
    try {
      return (await window.electronAPI?.getUpdateChannels?.()) ?? null;
    } catch {
      return null;
    }
  },

  /** follow a channel (build selection on) or stable (off); the update itself is heard through onUpdateState */
  async setUpdateChannel(buildSelection: boolean, channel: string): Promise<UpdateChannelState | null> {
    try {
      return (await window.electronAPI?.setUpdateChannel?.(buildSelection, channel)) ?? null;
    } catch {
      return null;
    }
  },

  /** whether this desktop build can badge and flash its taskbar and tray icons */
  hasAttention(): boolean {
    return !!window.electronAPI?.setBadgeCounts && !!window.electronAPI.flashWindow;
  },

  setBadgeCounts(unread: number, mentions: number): void {
    window.electronAPI?.setBadgeCounts?.(unread, mentions);
  },

  flashWindow(): void {
    window.electronAPI?.flashWindow?.();
  },

  /** Seconds since any input on this computer, in any app; null outside the desktop app or an older one. */
  async getSystemIdleSeconds(): Promise<number | null> {
    try {
      const seconds = await window.electronAPI?.getSystemIdleSeconds?.();
      return typeof seconds === "number" && Number.isFinite(seconds) ? seconds : null;
    } catch {
      return null;
    }
  },

  /**
   * Whether this desktop build has local control (Stream Deck Control): programs on the same
   * computer running the call. Never true in a browser, or in a desktop build from before it.
   */
  hasLocalControl(): boolean {
    const desktop = typeof window === "undefined" ? undefined : window.electronAPI;
    return (
      electronAPI.isElectron() &&
      !!desktop?.getLocalControl &&
      !!desktop.setLocalControl &&
      !!desktop.onLocalControl &&
      !!desktop.reportLocalControl &&
      !!desktop.onLocalControlCommand &&
      !!desktop.answerLocalControl &&
      !!desktop.onLocalControlHolds
    );
  },

  /**
   * Whether this desktop build takes the people in the call, for a client to show who is talking.
   * An older one drops them, and who is talking with them, so the page makes none of it for one.
   */
  hasLocalControlPeople(): boolean {
    const reports = typeof window === "undefined" ? undefined : window.electronAPI?.localControlReports;
    return electronAPI.hasLocalControl() && Array.isArray(reports) && reports.includes("people");
  },

  /** whether it is switched on and listening */
  async getLocalControl(): Promise<boolean> {
    try {
      return (await window.electronAPI?.getLocalControl?.()) === true;
    } catch {
      return false;
    }
  },

  /** switch it on or off; resolves how it now stands, which is off when it could not start */
  async setLocalControl(enabled: boolean): Promise<boolean> {
    try {
      return (await window.electronAPI?.setLocalControl?.(enabled)) === true;
    } catch {
      return false;
    }
  },

  onLocalControl(callback: (enabled: boolean) => void): () => void {
    return window.electronAPI?.onLocalControl?.(callback) ?? (() => {});
  },

  /** report the app's state, voice channels, sounds or the people in its call, as the protocol carries them */
  reportLocalControl(kind: LocalControlReport, value: unknown): void {
    window.electronAPI?.reportLocalControl?.(kind, value);
  },

  onLocalControlCommand(callback: (requestId: number, command: LocalControlCommand) => void): () => void {
    return (
      window.electronAPI?.onLocalControlCommand?.(({ requestId, command }) => {
        if (Number.isSafeInteger(requestId) && command && typeof command.action === "string") {
          callback(requestId, command);
        }
      }) ?? (() => {})
    );
  },

  answerLocalControl(requestId: number, result: LocalControlResult): void {
    window.electronAPI?.answerLocalControl?.(requestId, result);
  },

  onLocalControlHolds(callback: (held: { talk: boolean; mute: boolean }) => void): () => void {
    return window.electronAPI?.onLocalControlHolds?.(callback) ?? (() => {});
  },

  /** Whether this desktop build can run a real paste for the composer's right-click menu. */
  canPasteClipboard(): boolean {
    return !!window.electronAPI?.pasteClipboard;
  },

  /** Paste into the focused field as ctrl+v would; the field's paste handler does the rest. */
  pasteClipboard(plainText: boolean): void {
    window.electronAPI?.pasteClipboard?.(plainText);
  },
};
