import { useCallback, useSyncExternalStore } from "react";
import type { IClientKind } from "@refract-chat/sdk";

import { peerVolumePercent } from "../lib/callVolume";
import { peerStore } from "../lib/stores/peerStore";

/**
 * The settings this user holds about other people (lib/stores/peerStore), and
 * the ways to change them. A component reading it renders again when any of
 * them changes; `isPeerMuted` always reads the latest, so socket handlers can
 * use it without waiting for that render.
 */
export function usePeerSettings() {
  const peerSettings = useSyncExternalStore(peerStore.subscribe, peerStore.all);

  const getPeerMaskedStatus = useCallback(
    (userId: number) => peerSettings[userId]?.maskedStatus ?? null,
    [peerSettings],
  );
  /** playback volume as a percentage, for the app they call from, with the default filled in */
  const getPeerVolume = useCallback(
    (userId: number, client?: IClientKind) => peerVolumePercent(peerSettings[userId], client),
    [peerSettings],
  );

  return {
    peerSettings,
    isPeerMuted: peerStore.isMuted,
    getPeerMaskedStatus,
    getPeerVolume,
    setPeerMaskedStatus: peerStore.setMaskedStatus,
    setPeerMuted: peerStore.setMuted,
    setPeerSoundboardMuted: peerStore.setSoundboardMuted,
    setPeerVolume: peerStore.setVolume,
    setPeerNote: peerStore.setNote,
    setPeerTags: peerStore.setTags,
  };
}
