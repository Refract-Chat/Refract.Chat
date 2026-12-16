import { useCallback } from "react";

import { usePreferences } from "../contexts/PreferencesContext";
import { entranceSoundFor, withEntranceSound } from "../lib/entranceSound";

/** the soundboard sound you play on joining a voice channel in this server, and a way to change it */
export function useEntranceSound(serverId: number) {
  const { preferences, updatePreferences } = usePreferences();
  const soundId = entranceSoundFor(preferences.entranceSounds, serverId);
  const setSoundId = useCallback(
    (next: number | null) =>
      updatePreferences(
        { entranceSounds: withEntranceSound(preferences.entranceSounds, serverId, next) },
        { immediate: true },
      ),
    [preferences.entranceSounds, serverId, updatePreferences],
  );
  return [soundId, setSoundId] as const;
}
