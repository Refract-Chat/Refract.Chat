import { readFileSync, renameSync, writeFileSync } from "fs";
import { isChannelId, type ChannelChoice } from "./autoUpdate.js";

/**
 * Settings that belong to this computer's copy of the app rather than to the
 * account: kept by the main process in its own file, so they apply before the
 * page loads and whoever is signed in, and never sync to other devices.
 */
export type DesktopSettings = ChannelChoice & {
  /** closing the window hides it to the tray instead of quitting; off unless turned on */
  closeToTray: boolean;
  /**
   * Linux only: draw the page without the GPU compositor, which some drivers
   * (NVIDIA under KDE) paint as a black video layer. Read before the app is
   * ready, so a change takes effect on the next start.
   */
  disableGpuCompositing: boolean;
  /**
   * Stream Deck Control: other programs on this computer may run the call
   * through the local control socket (localControl.ts); off unless turned on
   */
  localControl: boolean;
};

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  closeToTray: false,
  disableGpuCompositing: false,
  localControl: false,
  buildSelection: null,
  updateChannel: null,
};

/** the saved settings, with anything missing or malformed left at its default */
export function parseDesktopSettings(text: string | null): DesktopSettings {
  let saved: unknown;
  try {
    saved = text ? JSON.parse(text) : null;
  } catch {
    saved = null;
  }
  const record = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  return {
    ...DEFAULT_DESKTOP_SETTINGS,
    closeToTray: typeof record.closeToTray === "boolean" ? record.closeToTray : DEFAULT_DESKTOP_SETTINGS.closeToTray,
    disableGpuCompositing:
      typeof record.disableGpuCompositing === "boolean"
        ? record.disableGpuCompositing
        : DEFAULT_DESKTOP_SETTINGS.disableGpuCompositing,
    localControl:
      typeof record.localControl === "boolean" ? record.localControl : DEFAULT_DESKTOP_SETTINGS.localControl,
    buildSelection:
      typeof record.buildSelection === "boolean" ? record.buildSelection : DEFAULT_DESKTOP_SETTINGS.buildSelection,
    updateChannel: isChannelId(record.updateChannel) ? record.updateChannel : DEFAULT_DESKTOP_SETTINGS.updateChannel,
  };
}

/**
 * Whether closing the window should only hide it. Quitting (the tray's Quit, an
 * update, the system shutting down) always closes it, and so does a missing
 * tray icon, which would leave no way back to a hidden window.
 */
export function shouldHideOnClose(state: { closeToTray: boolean; quitting: boolean; hasTray: boolean }): boolean {
  return state.closeToTray && state.hasTray && !state.quitting;
}

export class DesktopSettingsStore {
  private settings: DesktopSettings;

  constructor(private readonly filePath: string) {
    let text: string | null = null;
    try {
      text = readFileSync(filePath, "utf8");
    } catch {
      /* first run: nothing saved yet */
    }
    this.settings = parseDesktopSettings(text);
  }

  get closeToTray() {
    return this.settings.closeToTray;
  }

  setCloseToTray(enabled: boolean) {
    if (this.settings.closeToTray === enabled) return;
    this.settings = { ...this.settings, closeToTray: enabled };
    this.save();
  }

  get disableGpuCompositing() {
    return this.settings.disableGpuCompositing;
  }

  setDisableGpuCompositing(enabled: boolean) {
    if (this.settings.disableGpuCompositing === enabled) return;
    this.settings = { ...this.settings, disableGpuCompositing: enabled };
    this.save();
  }

  get localControl() {
    return this.settings.localControl;
  }

  setLocalControl(enabled: boolean) {
    if (this.settings.localControl === enabled) return;
    this.settings = { ...this.settings, localControl: enabled };
    this.save();
  }

  get channelChoice(): ChannelChoice {
    return { buildSelection: this.settings.buildSelection, updateChannel: this.settings.updateChannel };
  }

  setChannelChoice(choice: ChannelChoice) {
    const { buildSelection, updateChannel } = this.settings;
    if (buildSelection === choice.buildSelection && updateChannel === choice.updateChannel) return;
    this.settings = { ...this.settings, ...choice };
    this.save();
  }

  private save() {
    // written whole then renamed over the old file, so a crash never leaves half of one
    const temporary = `${this.filePath}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(this.settings, null, 2));
      renameSync(temporary, this.filePath);
    } catch (error) {
      console.warn("[settings] could not save the desktop settings", error);
    }
  }
}
