import type { App, Net } from "electron";
import electronUpdater from "electron-updater";

// Electron's own objects are passed in (AutoUpdates), so the tests can load this file.

export type AutoUpdateTarget = "nsis" | "appimage";

export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** the releases electron-updater updates from (the `publish` repository in package.json), listed by GitHub's API */
export const RELEASES_URL = "https://api.github.com/repos/Refract-Chat/Refract.Chat/releases";

/** electron-updater's name for the channel tagged releases are on (latest.yml, latest-linux.yml) */
export const STABLE_CHANNEL = "latest";

const MAX_ERROR_LENGTH = 300;
// stable ("latest"), or a prerelease channel such as "develop" (scripts/release.sh)
const CHANNEL_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,48})?$/;

/** mirrored in frontend/src/electron.d.ts */
export type AppUpdateStatus =
  | { state: "unsupported" }
  | { state: "idle"; checkedAt: number | null }
  | { state: "checking" }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  // version: the update that was found but failed to download or install
  | { state: "error"; message: string; version?: string };

/** what the page is sent: the running version, the channel it updates from, and where its update is at */
export interface AppUpdateState {
  appVersion: string;
  channel: string;
  status: AppUpdateStatus;
}

/** a channel with a release; mirrored in frontend/src/electron.d.ts */
export interface UpdateChannel {
  id: string;
  name: string;
  /** the version the channel is at, when the list says */
  version: string | null;
  /** when that version was published, in ms since the epoch, when the list says */
  publishedAt: number | null;
}

/** this computer's choice of channel, kept in desktop-settings.json */
export interface ChannelChoice {
  /** whether build selection is on; null until it is first set, while the build follows its own channel */
  buildSelection: boolean | null;
  /** the channel chosen while build selection is on; null for the build's own */
  updateChannel: string | null;
}

export type AppUpdateEvent =
  | { type: "channel-changed" }
  | { type: "checking" }
  | { type: "available"; version: string }
  | { type: "not-available"; at: number }
  | { type: "progress"; percent: number }
  | { type: "downloaded"; version: string }
  | { type: "error"; message: string };

/**
 * Which install can replace itself with a newer build. electron-updater only
 * knows how to update an NSIS install and an AppImage: the portable exe, an
 * unpacked build and a dev run are left alone. REFRACT_DISABLE_AUTO_UPDATE=1
 * opts out, for installs managed some other way.
 */
export function autoUpdateTarget(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): AutoUpdateTarget | null {
  if (!isPackaged || env.REFRACT_DISABLE_AUTO_UPDATE === "1") return null;
  // electron-builder's portable launcher sets this before starting the app
  if (platform === "win32") return env.PORTABLE_EXECUTABLE_DIR ? null : "nsis";
  // set by the AppImage runtime to the file that is running
  if (platform === "linux") return env.APPIMAGE ? "appimage" : null;
  return null;
}

/** a check is only started from rest: never over one in flight, or once an update waits for a restart */
export function canCheckForUpdate(status: AppUpdateStatus): boolean {
  return status.state === "idle" || status.state === "error";
}

/** the channel is never changed under a check or download in flight */
export function canSwitchChannel(status: AppUpdateStatus): boolean {
  return status.state === "idle" || status.state === "error" || status.state === "ready";
}

export function isChannelId(value: unknown): value is string {
  return typeof value === "string" && CHANNEL_ID.test(value);
}

/**
 * The channel a build is on: the first part of its version's prerelease, as
 * electron-builder names its feed and bakes it into app-update.yml (1.9.8-develop.412
 * is on develop); a release version is on stable.
 */
export function versionChannel(version: string): string {
  const prerelease = /^\d+\.\d+\.\d+-([0-9A-Za-z-]+)/.exec(version)?.[1];
  return isChannelId(prerelease) ? prerelease : STABLE_CHANNEL;
}

/** the channel to update from: stable with build selection off, otherwise the one chosen or the build's own */
export function effectiveChannel(choice: ChannelChoice, appVersion: string): string {
  if (choice.buildSelection === false) return STABLE_CHANNEL;
  if (choice.buildSelection === true && choice.updateChannel) return choice.updateChannel;
  return versionChannel(appVersion);
}

/**
 * How the updater treats a channel. Only a prerelease channel looks past the
 * latest release. Moving to another channel may mean an older version (develop
 * back to stable), so that is allowed until a build of the chosen channel is
 * running. A branch channel's installers are replaced in place on every build,
 * so the old one's blockmap is gone: those download whole.
 */
export function updaterOptions(appVersion: string, channel: string) {
  const running = versionChannel(appVersion);
  return {
    // before allowDowngrade, which it would otherwise switch on
    allowPrerelease: channel !== STABLE_CHANNEL,
    allowDowngrade: running !== channel,
    disableDifferentialDownload: running !== STABLE_CHANNEL || channel !== STABLE_CHANNEL,
  };
}

/**
 * The channels in GitHub's list of releases, newest first: each at its newest
 * release, a prerelease on the channel its version names (1.9.12-develop.1413
 * is on develop). Anything malformed is left out; stable is always offered, and first.
 */
export function parseReleaseList(value: unknown): UpdateChannel[] {
  const channels: UpdateChannel[] = [];
  for (const release of Array.isArray(value) ? value : []) {
    if (!release || typeof release !== "object") continue;
    const { tag_name: tag, prerelease, published_at: publishedAt } = release as Record<string, unknown>;
    const version = typeof tag === "string" ? tag.replace(/^v/, "") : "";
    if (!VERSION.test(version)) continue;
    const id = versionChannel(version);
    // a release is stable when its version has no prerelease part and GitHub agrees
    if ((id === STABLE_CHANNEL) === (prerelease === true)) continue;
    if (channels.some((channel) => channel.id === id)) continue;
    const time = typeof publishedAt === "string" ? Date.parse(publishedAt) : NaN;
    channels.push({
      id,
      name: id === STABLE_CHANNEL ? "Stable" : id,
      version,
      publishedAt: Number.isFinite(time) ? time : null,
    });
  }
  const stable = channels.find((channel) => channel.id === STABLE_CHANNEL) ?? {
    id: STABLE_CHANNEL,
    name: "Stable",
    version: null,
    publishedAt: null,
  };
  return [stable, ...channels.filter((channel) => channel !== stable)];
}

/**
 * The status after one of the updater's events, or null when the page need not
 * hear of it. A downloaded update stays ready until restart or installation failure, and progress is
 * only reported in whole percents so the page isn't flooded.
 */
export function nextUpdateStatus(current: AppUpdateStatus, event: AppUpdateEvent): AppUpdateStatus | null {
  if (current.state === "unsupported") return null;
  // another channel: an update downloaded from the old one is no longer offered
  if (event.type === "channel-changed") return { state: "idle", checkedAt: null };
  if (current.state === "ready" && event.type !== "error") return null;
  switch (event.type) {
    case "checking":
      return current.state === "downloading" ? null : { state: "checking" };
    case "available":
      return { state: "downloading", version: event.version, percent: 0 };
    case "not-available":
      return { state: "idle", checkedAt: event.at };
    case "progress": {
      if (current.state !== "downloading") return null;
      const percent = Math.min(100, Math.max(0, Math.floor(event.percent)));
      return Number.isFinite(percent) && percent !== current.percent ? { ...current, percent } : null;
    }
    case "downloaded":
      return { state: "ready", version: event.version };
    case "error": {
      const message = event.message.slice(0, MAX_ERROR_LENGTH) || "Update failed";
      // the check itself worked once a download started, so the page names the update that failed
      // (e.g. an installer whose signature was refused) instead of blaming the connection
      return current.state === "downloading" || current.state === "ready"
        ? { state: "error", message, version: current.version }
        : { state: "error", message };
    }
  }
}

// ---- the updater ----

// how long listing the channels may take before the page is told it couldn't
const CHANNEL_LIST_TIMEOUT_MS = 10_000;

/**
 * Checks the update feed (the `publish` url in package.json) at start and every
 * few hours, downloading a newer build of the chosen channel in the background.
 * A downloaded update installs when the app quits, or straight away through
 * install(). Every change of status is handed to onChange, for the page and the tray.
 */
export class AutoUpdates {
  private status: AppUpdateStatus = { state: "unsupported" };
  private channel = STABLE_CHANNEL;
  // the channels last listed, which a choice of channel must be one of
  private listed: UpdateChannel[] | null = null;

  constructor(
    private readonly electron: { app: App; net: Net },
    private readonly onChange: (state: AppUpdateState) => void,
  ) {}

  get state(): AppUpdateState {
    return { appVersion: this.electron.app.getVersion(), channel: this.channel, status: this.status };
  }

  /** whether this install updates itself at all, and so can follow a channel */
  get supported() {
    return this.status.state !== "unsupported";
  }

  start(channel: string) {
    this.channel = channel;
    if (!autoUpdateTarget(process.platform, process.env, this.electron.app.isPackaged)) return;
    this.status = { state: "idle", checkedAt: null };
    const { autoUpdater } = electronUpdater;
    autoUpdater.on("checking-for-update", () => this.apply({ type: "checking" }));
    autoUpdater.on("update-available", (info) => this.apply({ type: "available", version: info.version }));
    autoUpdater.on("update-not-available", () => this.apply({ type: "not-available", at: Date.now() }));
    autoUpdater.on("download-progress", (progress) => this.apply({ type: "progress", percent: progress.percent }));
    autoUpdater.on("update-downloaded", (info) => {
      // off while a download from another channel was set aside (setChannel)
      autoUpdater.autoInstallOnAppQuit = true;
      this.apply({ type: "downloaded", version: info.version });
    });
    autoUpdater.on("error", (error) => {
      console.warn("[update] update failed", error);
      this.apply({ type: "error", message: error instanceof Error ? error.message : String(error) });
    });
    this.followChannel(channel);
    this.check();
    setInterval(() => this.check(), UPDATE_CHECK_INTERVAL_MS).unref();
  }

  check() {
    if (!canCheckForUpdate(this.status)) return;
    electronUpdater.autoUpdater.checkForUpdates().catch(() => {
      /* reported through "error" */
    });
  }

  install() {
    if (this.status.state !== "ready") return;
    // silently, then start the new version
    electronUpdater.autoUpdater.quitAndInstall(true, true);
  }

  /** the channels with a release, or null when they couldn't be listed */
  async listChannels(): Promise<UpdateChannel[] | null> {
    try {
      const response = await this.electron.net.fetch(RELEASES_URL, {
        cache: "no-store",
        headers: { accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(CHANNEL_LIST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.listed = parseReleaseList(await response.json());
    } catch (error) {
      console.warn("[update] could not list the update channels", error);
      return null;
    }
    return this.listed;
  }

  /** whether a channel may be chosen: stable always, others once they have been listed */
  offers(channel: string) {
    return channel === STABLE_CHANNEL || !!this.listed?.some((listed) => listed.id === channel);
  }

  /**
   * Update from another channel, checking it straight away; refused while a
   * check or download is in flight. An update already downloaded from the old
   * channel is set aside, so it does not install on quit.
   */
  setChannel(channel: string): boolean {
    if (!this.supported || !canSwitchChannel(this.status)) return false;
    if (channel === this.channel) return true;
    if (this.status.state === "ready") electronUpdater.autoUpdater.autoInstallOnAppQuit = false;
    this.channel = channel;
    this.followChannel(channel);
    this.apply({ type: "channel-changed" });
    this.check();
    return true;
  }

  private followChannel(channel: string) {
    const { autoUpdater } = electronUpdater;
    autoUpdater.channel = channel;
    // after the channel, whose setter always allows a downgrade
    Object.assign(autoUpdater, updaterOptions(this.electron.app.getVersion(), channel));
  }

  private apply(event: AppUpdateEvent) {
    const next = nextUpdateStatus(this.status, event);
    if (!next) return;
    this.status = next;
    this.onChange(this.state);
  }
}
