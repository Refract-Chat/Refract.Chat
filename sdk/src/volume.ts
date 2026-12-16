import {
  DEFAULT_VOLUME_PERCENT,
  MAX_MASTER_VOLUME_PERCENT,
  MAX_SOUND_VOLUME_PERCENT,
  MAX_VOLUME_PERCENT,
  MIN_VOLUME_PERCENT,
} from "./types/limits.js";

/** A saved call gain as a whole percent. Invalid values use the bounded default. */
export function normalizeVolumePercent(
  value: unknown,
  max = MAX_VOLUME_PERCENT,
  fallback = DEFAULT_VOLUME_PERCENT,
): number {
  const candidate = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const finite = Number.isFinite(candidate) ? candidate : DEFAULT_VOLUME_PERCENT;
  return Math.round(Math.min(max, Math.max(MIN_VOLUME_PERCENT, finite)));
}

/** Soundboard and notification players share the same 0–100 range and default. */
export function soundVolumePercent(value: unknown): number {
  return normalizeVolumePercent(value, MAX_SOUND_VOLUME_PERCENT);
}

/** Own microphone and global playback controls share the same attenuation-only range. */
export function masterVolumePercent(value: unknown): number {
  return normalizeVolumePercent(value, MAX_MASTER_VOLUME_PERCENT);
}
