import { useSyncExternalStore } from "react";

import { soundboardPlayer } from "../lib/soundboardPlayer";

/** whether a call is running to play sounds into, which sound is playing, and which you are previewing */
export function useSoundboardPlayer(): {
  available: boolean;
  playingSoundId: number | null;
  previewingSoundId: number | null;
} {
  const available = useSyncExternalStore(soundboardPlayer.subscribe, soundboardPlayer.isAttached);
  const playingSoundId = useSyncExternalStore(soundboardPlayer.subscribe, soundboardPlayer.playingSoundId);
  const previewingSoundId = useSyncExternalStore(soundboardPlayer.subscribe, soundboardPlayer.previewingSoundId);
  return { available, playingSoundId, previewingSoundId };
}
