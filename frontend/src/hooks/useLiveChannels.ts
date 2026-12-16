import { useSyncExternalStore } from "react";
import type { LiveChannels } from "@refract-chat/sdk";

import { liveChannelStore } from "../lib/stores/liveChannelStore";
import { useStoreValue } from "./useStoreValue";

/** one channel's call (who is in it, muted, streaming); renders again only when that call changes */
export function useLiveChannel(channelId: number | null | undefined) {
  return useStoreValue(liveChannelStore, channelId);
}

/** every call known, for views that go through them all; renders again when any call changes */
export function useLiveChannels(): LiveChannels {
  return useSyncExternalStore(liveChannelStore.subscribe, liveChannelStore.all);
}
