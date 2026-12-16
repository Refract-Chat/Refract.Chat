// helpers for the audio and video players on message attachments

const VOLUME_STORAGE_KEY = "refract:media-volume";

/**
 * A playback position or length as m:ss, or h:mm:ss from an hour. A length not
 * known yet reads --:--: NaN before metadata loads, and the Infinity a recorded
 * WebM reports until it has been read through.
 */
export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** A stored volume, 0-1. Nothing usable, or silence, is null: a player never starts silent. */
export function parseMediaVolume(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const volume = Number(raw);
  if (!Number.isFinite(volume) || volume <= 0) return null;
  return Math.min(volume, 1);
}

/** The volume last set on any player on this device, which the next one starts at. */
export function loadMediaVolume(): number {
  try {
    return parseMediaVolume(window.localStorage.getItem(VOLUME_STORAGE_KEY)) ?? 1;
  } catch {
    return 1;
  }
}

export function saveMediaVolume(volume: number) {
  // turning a player all the way down mutes it; the next one should not start silent
  if (!(volume > 0)) return;
  try {
    window.localStorage.setItem(VOLUME_STORAGE_KEY, String(Math.min(volume, 1)));
  } catch {
    // playback still works when browser storage is unavailable
  }
}
