/**
 * Sharing one app's sound with a screen share (Windows and Linux). The capture
 * runs in a process of its own (appAudioWorker on Windows, linuxAudioWorker on
 * Linux, run by AppAudioHost below): what that process reports is checked here
 * before any of it reaches the page, the page is offered ids rather than process
 * ids, and an app picked for a share is held only until the page starts it.
 * Electron's own objects are passed in (AppAudioHost), so the tests can load
 * this file.
 *
 * On Windows the sound comes to the page on a port. On Linux the capture
 * process links the app's PipeWire streams into a virtual microphone, which the
 * page opens as it would any other (frontend lib/appAudio.ts); the same process
 * links the whole system's sound there too, less this app's own.
 */
import type { App, MessageChannelMain, MessagePortMain, UtilityProcess } from "electron";
import { existsSync } from "fs";
import path from "path";
import type { OfferedApp } from "./screenPicker.js";

/** a running app whose sound can be shared, even before playback starts */
export interface AudioApp {
  pid: number;
  name: string;
  /** the app's icon, as a data URL, when there is one */
  icon: string | null;
  /** native window handles, kept in the main process for matching capture sources */
  windowIds?: string[];
}

/** a running app, as the native capture module describes it */
export interface CapturedProcess {
  pid: number;
  windowIds?: string[];
  name?: string;
  description?: string;
  /** the executable; only the capture process sees it, and it is not passed on */
  path?: string;
  icon?: { data?: Uint8Array; format?: string };
}

/** what the main process asks the capture process; addon is the native module's path */
export type WorkerRequest =
  | { type: "list"; addon: string }
  | { type: "start"; addon: string; pid: number }
  /** Linux: every app's sound except these processes' (this app's own) */
  | { type: "start"; addon: string; exclude: number[] };

/** what a share's sound is captured from: one app, or everything but this app */
export type AppAudioTarget = { pid: number } | { exclude: number[] };

/** how long an app picked for a share waits for the page to start its sound */
export const APP_CHOICE_TTL_MS = 30_000;
export const MAX_APPS = 64;
export const MAX_APP_NAME_LENGTH = 120;
export const MAX_ICON_BYTES = 64 * 1024;

const ICON_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["bmp", "image/bmp"],
]);
const ICON_DATA_URL = /^data:image\/(png|jpeg|bmp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_ICON_DATA_URL_LENGTH = 32 + Math.ceil(MAX_ICON_BYTES / 3) * 4;

/** an icon from the native module as a data URL, if it is a picture of a kind a page shows, and small */
export function iconDataUrl(icon: CapturedProcess["icon"]): string | null {
  const type = typeof icon?.format === "string" ? ICON_TYPES.get(icon.format.toLowerCase()) : undefined;
  const data = icon?.data;
  if (!type || !(data instanceof Uint8Array) || data.length === 0 || data.length > MAX_ICON_BYTES) return null;
  return `data:${type};base64,${Buffer.from(data.buffer, data.byteOffset, data.length).toString("base64")}`;
}

/** Windows' own audio engine: it plays sound for other processes, so it is never an app to share */
const AUDIO_ENGINES = new Set(["audiodg.exe"]);
/** the product name every Windows program carries, which says nothing about which one it is */
const GENERIC_NAMES = new Set(["Microsoft® Windows® Operating System"]);

/**
 * The name to show for an app: the module's name for it, else its file
 * description, else its file's name. The module takes the name from the app's
 * audio session where there is one, and some apps give that session a blank
 * one (SteelSeries Sonar's is a single space); it puts "PID: n" in the
 * description when there is none.
 */
function appName(process: CapturedProcess): string {
  const file = process.path ? path.win32.basename(process.path).replace(/\.exe$/i, "") : "";
  for (const candidate of [process.name, process.description, file]) {
    const name = candidate?.trim();
    if (name && !name.startsWith("PID: ") && !GENERIC_NAMES.has(name)) return name;
  }
  return "";
}

/** in the capture process: the apps as they are reported to the main process */
export function listedApps(processes: readonly CapturedProcess[]): AudioApp[] {
  return processes
    .filter((process) => !(process.path && AUDIO_ENGINES.has(path.win32.basename(process.path).toLowerCase())))
    .map((process) => ({
      pid: process.pid,
      name: appName(process),
      icon: iconDataUrl(process.icon),
      ...(process.windowIds ? { windowIds: process.windowIds } : {}),
    }));
}

/** a PipeWire node as the Linux capture module lists it: its properties, all strings */
export type PipeWireNode = Record<string, string | undefined>;

/**
 * In the Linux capture process: the apps playing sound, one for each process,
 * named as PipeWire knows them. Only output streams are apps; each app's own
 * name comes before its program's.
 */
export function pipewireApps(nodes: readonly PipeWireNode[]): AudioApp[] {
  const apps = new Map<number, AudioApp>();
  for (const node of nodes) {
    const kind = node["media.class"];
    if (kind && !kind.startsWith("Stream/Output/Audio")) continue;
    const pid = Number(node["application.process.id"]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || apps.has(pid)) continue;
    const name = [node["application.name"], node["application.process.binary"], node["node.name"]]
      .map((candidate) => candidate?.trim())
      .find(Boolean);
    apps.set(pid, { pid, name: name ?? "", icon: null });
  }
  return [...apps.values()];
}

/** a name with the control characters taken out, trimmed and cut to a length a picker can show */
const printable = (name: string) =>
  [...name]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .trim()
    .slice(0, MAX_APP_NAME_LENGTH);

/**
 * The apps the capture process reported, keeping only well-formed entries and
 * none of this app's own processes, each once, in name order.
 */
export function checkedApps(value: unknown, ownPids: ReadonlySet<number>): AudioApp[] {
  if (!Array.isArray(value)) return [];
  const apps: AudioApp[] = [];
  const seen = new Set<number>();
  for (const entry of value) {
    if (apps.length >= MAX_APPS) break;
    if (!entry || typeof entry !== "object") continue;
    const { pid, name, icon, windowIds } = entry as Record<string, unknown>;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || ownPids.has(pid) || seen.has(pid))
      continue;
    const label = typeof name === "string" ? printable(name) : "";
    if (!label) continue;
    seen.add(pid);
    const picture = typeof icon === "string" && icon.length <= MAX_ICON_DATA_URL_LENGTH && ICON_DATA_URL.test(icon);
    apps.push({
      pid,
      name: label,
      icon: picture ? icon : null,
      ...(Array.isArray(windowIds) ? { windowIds: [...new Set(windowIds.filter(isWindowId))].slice(0, 256) } : {}),
    });
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name));
}

/** the apps as one request offers them, and the process each offered id stands for */
export function offerApps(apps: readonly AudioApp[]): {
  offered: OfferedApp[];
  pids: Map<string, number>;
  windowApps: Map<string, string>;
} {
  const pids = new Map<string, number>();
  const windowApps = new Map<string, string>();
  const ambiguous = new Set<string>();
  const offered = apps.map((entry, index) => {
    const id = `app:${index + 1}`;
    pids.set(id, entry.pid);
    for (const windowId of entry.windowIds ?? []) {
      if (!isWindowId(windowId)) continue;
      if (windowApps.has(windowId)) ambiguous.add(windowId);
      windowApps.set(windowId, id);
    }
    return { id, name: entry.name, icon: entry.icon };
  });
  for (const windowId of ambiguous) windowApps.delete(windowId);
  return { offered, pids, windowApps };
}

const isWindowId = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);

/** Match the HWND in Electron's source ID to its native owner, without title guessing. */
export function sourceAudioApp(sourceId: string, windowApps: ReadonlyMap<string, string>): string | null {
  const match = /^window:([1-9]\d{0,19}):\d+$/.exec(sourceId);
  return match ? (windowApps.get(match[1]) ?? null) : null;
}

/**
 * The sound the capture process is to share: one picked app's, or (on Linux)
 * the whole system's, less this app's own.
 */
export type ChosenSound = { kind: "app"; pid: number } | { kind: "system" };

/**
 * The sound picked in the share picker, waiting for the page to start it. It
 * can be taken once: starting it again needs a new pick.
 */
export class AppAudioChoice {
  private chosen: { sound: ChosenSound; at: number } | null = null;

  choose(sound: ChosenSound, now = Date.now()): void {
    this.chosen = { sound, at: now };
  }

  take(now = Date.now()): ChosenSound | null {
    const chosen = this.chosen;
    this.chosen = null;
    return chosen && now - chosen.at <= APP_CHOICE_TTL_MS ? chosen.sound : null;
  }

  clear(): void {
    this.chosen = null;
  }
}

// ---- the capture processes ----

/**
 * How the page gets the shared sound: on a port posted to it (Windows), or
 * from a virtual microphone the system now has (Linux).
 */
export type AppAudioDelivery = "port" | "device";

/** a platform's capture module and the process that runs it */
export interface AppAudioModule {
  /** the native module */
  addon: string;
  /** the script of the process it runs in */
  worker: string;
  delivery: AppAudioDelivery;
}

/**
 * Each platform's compiled capture module, as scripts/build-app-audio.mjs
 * (Windows) and scripts/build-linux-audio.mjs (Linux) name it and the builds
 * pack it, keyed by native/ folder.
 */
const AUDIO_MODULES: Record<string, { addon: string; worker: string; delivery: AppAudioDelivery }> = {
  "win32-x64": { addon: "process-audio-capture.node", worker: "appAudioWorker.js", delivery: "port" },
  "linux-x64": { addon: "venmic.node", worker: "linuxAudioWorker.js", delivery: "device" },
};
const LIST_TIMEOUT_MS = 3_000;
/** a start waits on Windows to hand over the app's audio, which the module gives ten seconds */
const START_TIMEOUT_MS = 12_000;

/**
 * This platform's capture module, or null where an app's sound cannot be
 * shared: a platform without one, or a build without the module.
 */
export function appAudioModule(electronDir: string, packaged: boolean): AppAudioModule | null {
  const folder = `${process.platform}-${process.arch}`;
  const native = Object.prototype.hasOwnProperty.call(AUDIO_MODULES, folder) ? AUDIO_MODULES[folder] : null;
  if (!native) return null;
  const addon = packaged
    ? path.join(process.resourcesPath, "native", native.addon)
    : path.join(electronDir, "native", folder, native.addon);
  if (!existsSync(addon)) return null;
  return { addon, worker: path.join(electronDir, "dist", "utility", native.worker), delivery: native.delivery };
}

/** the apps a listing found, and whether the capture process can share the whole system's sound itself */
export interface AppListing {
  apps: AudioApp[];
  /** Linux, with PipeWire running; Windows loops the system back through Chromium instead */
  system: boolean;
}

export const NO_APPS: AppListing = { apps: [], system: false };

/** a started capture: the page's end of the sound (Windows), or its virtual microphone now exists (Linux) */
export type StartedAppAudio = { kind: "port"; port: MessagePortMain } | { kind: "device" };

type AppAudioElectron = {
  app: Pick<App, "getAppMetrics">;
  MessageChannelMain: typeof MessageChannelMain;
  utilityProcess: Pick<typeof Electron.utilityProcess, "fork">;
};

/**
 * The main process's side of the capture processes (appAudioWorker). A
 * listing and a share each get a process of their own, ended when it is done,
 * so the native module never runs in the app itself and nothing it holds
 * outlives a share.
 *
 * A process is not reused, even for the listing that comes before a share:
 * after one capture the module can no longer list audio sessions in
 * the same process (it releases Windows' COM once too often when a capture
 * stops), while a new process lists them as normal.
 */
export class AppAudioHost {
  private sharing: UtilityProcess | null = null;

  constructor(
    private readonly electron: AppAudioElectron,
    private readonly module: AppAudioModule | null,
    /** the share's capture ended by itself: its process exited */
    private readonly onEnded: () => void,
  ) {}

  /** this app's own processes, whose sound is never shared */
  ownPids(): number[] {
    return this.electron.app.getAppMetrics().map((metric) => metric.pid);
  }

  /** running apps and background audio apps, other than this one; none if they cannot be listed */
  async listApps(): Promise<AppListing> {
    if (!this.module) return NO_APPS;
    const worker = this.fork(this.module);
    try {
      const reply = await ask(worker, { type: "list", addon: this.module.addon }, "apps", LIST_TIMEOUT_MS);
      return { apps: checkedApps(reply?.apps, new Set(this.ownPids())), system: reply?.system === true };
    } finally {
      worker.kill();
    }
  }

  /**
   * Capture this app's sound, or everything but some processes' (Linux),
   * ending any capture already going. Resolves how the page gets the sound, or
   * null if the capture did not start.
   */
  async start(target: AppAudioTarget): Promise<StartedAppAudio | null> {
    this.stop();
    const module = this.module;
    if (!module) return null;
    const worker = this.fork(module);
    this.sharing = worker;
    const request: WorkerRequest =
      "pid" in target
        ? { type: "start", addon: module.addon, pid: target.pid }
        : { type: "start", addon: module.addon, exclude: target.exclude };
    const channel = module.delivery === "port" ? new this.electron.MessageChannelMain() : null;
    const reply = await ask(worker, request, "started", START_TIMEOUT_MS, channel ? [channel.port1] : []);
    if (reply?.ok !== true || this.sharing !== worker) {
      if (this.sharing === worker) this.sharing = null;
      worker.kill();
      channel?.port2.close();
      return null;
    }
    worker.once("exit", () => {
      if (this.sharing !== worker) return;
      this.sharing = null;
      this.onEnded();
    });
    return channel ? { kind: "port", port: channel.port2 } : { kind: "device" };
  }

  /** end the share's capture, if one is going */
  stop(): void {
    const worker = this.sharing;
    this.sharing = null;
    worker?.kill();
  }

  private fork(module: AppAudioModule): UtilityProcess {
    return this.electron.utilityProcess.fork(module.worker, [], { serviceName: "Refract.Chat app audio" });
  }
}

/** send the capture process a request and wait for its reply; null if it fails, exits or takes too long */
function ask(
  worker: UtilityProcess,
  request: WorkerRequest,
  replyType: string,
  timeoutMs: number,
  transfer: MessagePortMain[] = [],
): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const finish = (reply: Record<string, unknown> | null) => {
      clearTimeout(timer);
      worker.off("message", onMessage);
      worker.off("exit", onExit);
      resolve(reply);
    };
    const onMessage = (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const reply = message as Record<string, unknown>;
      if (reply.type === replyType) {
        finish(reply);
      } else if (reply.type === "failed") {
        console.warn("[app audio]", typeof reply.error === "string" ? reply.error.slice(0, 500) : "the capture failed");
        finish(null);
      }
    };
    const onExit = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    worker.on("message", onMessage);
    worker.on("exit", onExit);
    worker.postMessage(request, transfer);
  });
}
