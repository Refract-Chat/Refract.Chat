import { usePreferences } from "../contexts/PreferencesContext";

/** Flips a video left to right, as a mirror shows it. */
export const MIRRORED_VIDEO_CLASS = "-scale-x-100";

/**
 * Whether your own camera shows flipped, as a mirror would, and a way to change it.
 *
 * On unless turned off. It is only ever your own view of your camera: what goes
 * out to the call is never flipped, so everyone else sees it the right way round.
 */
export function useMirrorCamera(): [boolean, (mirrored: boolean) => void] {
  const { preferences, updatePreferences } = usePreferences();
  return [preferences.mirrorCamera ?? true, (mirrored) => updatePreferences({ mirrorCamera: mirrored })];
}
