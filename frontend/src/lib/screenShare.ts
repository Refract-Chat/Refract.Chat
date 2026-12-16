import type { FrameRatePreset, QualityPreset, ScreenShareQualitySettings } from "../contexts/LivekitContext";
import type { ScreenSharePickRequest } from "../electron";
export type { ScreenShareCodec } from "./screenShareCodec";

/**
 * Encoder ceiling in bits per second; screen content at 60fps needs well over
 * the 30fps figure to stay sharp. The instance's own ceiling can bring these
 * down, never up.
 *
 * Kept out of LivekitContext so the settings popover can read it without
 * pulling in the call itself.
 */
export const SCREEN_SHARE_BITRATES: Record<QualityPreset, Record<FrameRatePreset, number>> = {
  "720p": { 30: 2_500_000, 60: 4_000_000 },
  "1080p": { 30: 5_000_000, 60: 8_000_000 },
  "1440p": { 30: 8_000_000, 60: 12_000_000 },
};

/** the landscape box a shared screen is scaled down to fit; a portrait source gets it turned on its side */
export const SCREEN_SHARE_DIMENSIONS: Record<QualityPreset, { width: number; height: number }> = {
  "720p": { width: 1280, height: 720 },
  "1080p": { width: 1920, height: 1080 },
  "1440p": { width: 2560, height: 1440 },
};

/**
 * The existing desktop picker edits this operation's draft before capture
 * resolves. Nothing is persisted until the caller successfully publishes.
 */
let desktopDraft: { settings: ScreenShareQualitySettings; maxBitrate: number } | null = null;
export const desktopShareDraft = {
  get: () => desktopDraft,
  begin(settings: ScreenShareQualitySettings, maxBitrate: number) {
    const draft = { settings, maxBitrate };
    desktopDraft = draft;
    return () => {
      if (desktopDraft === draft) desktopDraft = null;
    };
  },
};

/**
 * "auto" follows the selected source: a window's app, or the whole screen's
 * system sound. An explicit app, system sound or silence overrides that.
 */
export type ShareAudioChoice = string;

/** Modern desktop builds attach native window/app matches; older builds keep their existing options. */
export const hasAutomaticShareAudio = (request: ScreenSharePickRequest): boolean =>
  request.sources.some((source) => source.audioAppId !== undefined);

/** Honor the pre-share sound setting; source selection resolves the automatic choice. */
export const defaultShareAudio = (request: ScreenSharePickRequest): ShareAudioChoice =>
  request.audio ? (hasAutomaticShareAudio(request) ? "auto" : "system") : "none";

/**
 * The picked sound as the desktop app takes it: true for the system's, an
 * offered app's id, or false for none, and none for anything not offered.
 */
export function shareAudioAnswer(
  choice: ShareAudioChoice,
  request: ScreenSharePickRequest,
  sourceId?: string | null,
): boolean | string {
  if (choice === "auto") {
    const source = request.sources.find((candidate) => candidate.id === sourceId);
    if (source?.kind === "screen") return request.audio;
    // Unknown windows must never silently broaden into whole-system capture.
    return source?.audioAppId && request.apps?.some((app) => app.id === source.audioAppId) ? source.audioAppId : false;
  }
  if (choice === "system") return request.audio;
  return request.apps?.some((app) => app.id === choice) ? choice : false;
}

/** an app's sound being shared, as the hand-over below needs it (lib/appAudio's AppAudioCapture) */
interface SharedAppSound {
  stop(): void;
  release(): void;
}

/** where a switched share's sound comes from */
export type SwitchedShareAudio<Capture> =
  | { kind: "display"; track: MediaStreamTrack }
  | { kind: "app"; capture: Capture }
  /** failed: an app was picked but its sound could not be captured */
  | { kind: "none"; failed: boolean };

/**
 * The sound for a share that has just moved to a newly picked source, with
 * the app sound it carried before ended in the order the desktop app needs.
 *
 * The desktop app runs one app capture at a time and replaces the old one when
 * a new one starts, and telling it to stop also forgets the app just picked. So
 * the old capture is let go here first, which keeps its "ended" from firing for
 * the new one, and stopped in the desktop app only when no new app took over.
 */
export async function nextShareAudio<Capture>({
  displayAudio,
  wantsAudio,
  previousApp,
  startApp,
}: {
  /** the picked surface's own sound: the system's, or a browser tab's or window's */
  displayAudio: MediaStreamTrack | null;
  wantsAudio: boolean;
  previousApp: SharedAppSound | null;
  /** start the sound of the app picked with the new source, if one was */
  startApp: () => Promise<{ status: "none" } | { status: "failed" } | { status: "started"; capture: Capture }>;
}): Promise<SwitchedShareAudio<Capture>> {
  if (displayAudio || !wantsAudio) {
    previousApp?.stop();
    return displayAudio ? { kind: "display", track: displayAudio } : { kind: "none", failed: false };
  }
  previousApp?.release();
  const started = await startApp();
  if (started.status === "started") return { kind: "app", capture: started.capture };
  previousApp?.stop();
  return { kind: "none", failed: started.status === "failed" };
}
