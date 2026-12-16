/**
 * Choosing what to share, in the app's own picker: the main process offers
 * the screens and windows with a preview of each, and the page answers with
 * one of them - or nothing.
 *
 * Only one choice is open at a time, an answer must name a source that was
 * offered in that request, and an unanswered request gives up rather than
 * holding the capture open. Kept free of Electron so it can be tested.
 */

/** one screen or window, as the page's picker shows it */
export interface OfferedSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  /** a small preview, as a data URL; empty when the system gave none */
  thumbnail: string;
  /** the window's app icon, as a data URL, when there is one */
  icon: string | null;
  /** app audio matched by the native window owner; null when unavailable */
  audioAppId: string | null;
}

/**
 * A running app, whose sound alone can be shared with the picture. Its
 * id stands for the app's process for this request only; the page never
 * learns the process itself.
 */
export interface OfferedApp {
  id: string;
  name: string;
  /** the app's icon, as a data URL, when there is one */
  icon: string | null;
}

export interface PickerRequest {
  requestId: number;
  sources: OfferedSource[];
  /** whether the system's audio can be shared along with it */
  audio: boolean;
  /** apps whose sound can be shared instead; empty where that is unavailable */
  apps: OfferedApp[];
}

/** the sound offered with a request */
export interface OfferedAudio {
  system: boolean;
  appIds: string[];
}

/** the sound to share with the picture: none, the whole system's, or one offered app's */
export type AudioChoice = { kind: "none" } | { kind: "system" } | { kind: "app"; appId: string };

export interface PickerAnswer {
  sourceId: string;
  audio: AudioChoice;
}

const PICKER_TIMEOUT_MS = 2 * 60_000;

/** Set before app readiness, while Chromium's feature list can still change. */
export function configureScreenCapture(
  platform: string,
  commandLine: { getSwitchValue(name: string): string; appendSwitch(name: string, value: string): void },
): void {
  if (platform !== "win32") return;
  // DXGI can scale HDR desktop values into clipped SDR whites. WGC gives us
  // Windows' SDR capture instead, without changing the display's HDR mode.
  // Chromium 146 only defaults to WGC on Windows 11 24H2 and newer; select it
  // explicitly on older supported Windows too. WebRTC checks OS support.
  const feature = "AllowWgcScreenCapturer";
  const features = (name: string) =>
    commandLine
      .getSwitchValue(name)
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  // Keep Chromium's explicit troubleshooting override, including trial/parameter
  // syntax, and preserve unrelated switches supplied by a launcher.
  const hasFeature = (entries: string[]) => entries.some((entry) => entry.split(/[<:]/, 1)[0] === feature);
  const enabled = features("enable-features");
  if (hasFeature(enabled) || hasFeature(features("disable-features"))) return;
  commandLine.appendSwitch("enable-features", [...enabled, feature].join(","));
}

export const sourceKind = (id: string): OfferedSource["kind"] => (id.startsWith("screen:") ? "screen" : "window");

/**
 * The sound an answer asks for, if it was offered: true is the system's (as
 * the page has always sent it), an offered app's id is that app's, and
 * anything else is none.
 */
function audioChoice(value: unknown, offered: { system: boolean; appIds: ReadonlySet<string> }): AudioChoice {
  if (value === true && offered.system) return { kind: "system" };
  if (typeof value === "string" && offered.appIds.has(value)) return { kind: "app", appId: value };
  return { kind: "none" };
}

/** Windows 10 2004, the first build whose process loopback works (Microsoft documents 20348; OBS uses this too) */
const PROCESS_LOOPBACK_BUILD = 19041;

/**
 * The device the whole system's sound is looped back from, on the Windows
 * release os.release() reports. Chromium's "loopbackWithoutChrome" leaves out
 * everything this app plays, so a share does not carry the call back to the
 * people in it. It needs Windows' process loopback, and on a build without it
 * the sound would fail to open, so older builds loop back everything, the
 * call included.
 */
export function systemAudioDevice(release: string): "loopbackWithoutChrome" | "loopback" {
  const [major, , build] = release.split(".").map(Number);
  return major > 10 || (major === 10 && build >= PROCESS_LOOPBACK_BUILD) ? "loopbackWithoutChrome" : "loopback";
}

/** how long a share asked for from outside the page waits for the page's capture request */
export const SHARE_ASKED_MS = 5000;

/**
 * A share asked for from outside the page: local control's setStream, or the
 * Start stream hotkey pressed while another app has focus. Both reach the page
 * over IPC, so the capture request that follows carries no gesture, which the
 * display media handler otherwise insists on. The main process grants this as
 * it passes the request on, and the next capture request takes it, once,
 * within a few seconds. Only the main process can grant one, after a command
 * from a client holding the token or a real press through the input hook; the
 * page cannot grant one itself, and the app's own picker still opens, so
 * nothing is captured until a source is chosen there.
 */
export class ShareAllowance {
  private until = 0;

  constructor(private readonly now: () => number = Date.now) {}

  grant(): void {
    this.until = this.now() + SHARE_ASKED_MS;
  }

  /** whether a capture request may go ahead without a gesture; any request uses it up */
  take(): boolean {
    const allowed = this.now() < this.until;
    this.until = 0;
    return allowed;
  }
}

export class ScreenPickRequests {
  private nextId = 1;
  private pending: {
    requestId: number;
    sourceIds: Set<string>;
    audio: { system: boolean; appIds: Set<string> };
    resolve: (answer: PickerAnswer | null) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  /** open a choice between these sources; any earlier one still open is cancelled */
  begin(
    sourceIds: string[],
    audio: OfferedAudio,
    timeoutMs = PICKER_TIMEOUT_MS,
  ): { requestId: number; result: Promise<PickerAnswer | null> } {
    this.cancel();
    const requestId = this.nextId++;
    const result = new Promise<PickerAnswer | null>((resolve) => {
      const timer = setTimeout(() => this.settle(requestId, null), timeoutMs);
      this.pending = {
        requestId,
        sourceIds: new Set(sourceIds),
        audio: { system: audio.system, appIds: new Set(audio.appIds) },
        resolve,
        timer,
      };
    });
    return { requestId, result };
  }

  /**
   * The page's answer. Anything that does not name an offered source of the
   * open request is refused; a null source is the user cancelling.
   */
  answer(value: unknown): boolean {
    if (!value || typeof value !== "object" || !this.pending) return false;
    const { requestId, sourceId, audio } = value as Record<string, unknown>;
    if (requestId !== this.pending.requestId) return false;
    if (sourceId === null) return this.settle(this.pending.requestId, null);
    if (typeof sourceId !== "string" || !this.pending.sourceIds.has(sourceId)) return false;
    return this.settle(this.pending.requestId, { sourceId, audio: audioChoice(audio, this.pending.audio) });
  }

  cancel(): void {
    if (this.pending) this.settle(this.pending.requestId, null);
  }

  private settle(requestId: number, answer: PickerAnswer | null): boolean {
    if (!this.pending || this.pending.requestId !== requestId) return false;
    const { resolve, timer } = this.pending;
    clearTimeout(timer);
    this.pending = null;
    resolve(answer);
    return true;
  }
}
