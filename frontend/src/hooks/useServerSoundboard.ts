import { useCallback, useEffect } from "react";

import { soundboardStore } from "../lib/stores/soundboardStore";
import { useStoreValue } from "./useStoreValue";

const EMPTY_CATEGORIES: NonNullable<ReturnType<typeof soundboardStore.get>>["categories"] = [];

/**
 * A server's soundboard sounds, shared through the soundboard store
 * (lib/stores) by the popover, the server menu, settings and the call. The
 * server sends every change with the whole list, so a list once fetched stays
 * current; it is fetched when first shown and after the socket was away.
 * `reload` asks again at once, after this user changed the sounds.
 */
export function useServerSoundboard(serverId: number | null) {
  const entry = useStoreValue(soundboardStore, serverId || null);

  useEffect(() => {
    if (serverId && soundboardStore.needsLoad(entry)) void soundboardStore.load(serverId);
  }, [serverId, entry]);

  const reload = useCallback(() => {
    if (serverId) void soundboardStore.reload(serverId);
  }, [serverId]);

  return {
    sounds: entry?.sounds ?? null,
    categories: entry?.categories ?? EMPTY_CATEGORIES,
    uncategorizedPosition: entry?.uncategorizedPosition,
    error: entry?.error ?? null,
    reload,
  };
}
