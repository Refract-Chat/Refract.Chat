import { DEFAULT_VOLUME_PERCENT, soundVolumePercent } from "@refract-chat/sdk";

/** how loud message, call and voice sounds play when the user has not chosen */
export const DEFAULT_NOTIFICATION_VOLUME = DEFAULT_VOLUME_PERCENT;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** the saved notification volume as a whole percentage, 0-100; anything unreadable is the default */
export function notificationVolumePercent(value: unknown): number {
  return soundVolumePercent(value);
}

/** the saved soundboard volume as a whole percentage, 0-100; full when unset */
export function soundboardVolumePercent(value: unknown): number {
  return soundVolumePercent(value);
}

/**
 * The volume one sound plays at: its own level, if it asks for one, scaled by
 * the user's notification volume - so a quiet sound stays quieter than the
 * rest rather than jumping to full volume.
 */
export function soundVolume(master: number, requested?: number): number {
  const own = typeof requested === "number" && Number.isFinite(requested) ? clamp(requested, 0, 1) : 1;
  return own * clamp(Number.isFinite(master) ? master : 1, 0, 1);
}
