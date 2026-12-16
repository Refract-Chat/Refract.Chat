import { useCallback, useSyncExternalStore } from "react";
import type { IChannel, IChannelCategory } from "@refract-chat/sdk";

import { channelStore, type ServerChannels } from "../lib/stores/channelStore";

/** a server's channels and categories, and whether they have been read; renders again only when they change */
export function useServerLayout(serverId: number | null | undefined): ServerChannels {
  const getSnapshot = useCallback(() => channelStore.get(serverId ?? -1), [serverId]);
  return useSyncExternalStore(channelStore.subscribe, getSnapshot);
}

/** a server's channels, as this user may see them; none until read */
export const useServerChannels = (serverId: number | null | undefined): readonly IChannel[] =>
  useServerLayout(serverId).channels;

/** a server's categories; none until read */
export const useServerCategories = (serverId: number | null | undefined): readonly IChannelCategory[] =>
  useServerLayout(serverId).categories;

/** one channel of any server whose layout is held; renders again only when it changes */
export function useChannel(channelId: number | null | undefined): IChannel | undefined {
  const getSnapshot = useCallback(() => (channelId == null ? undefined : channelStore.channel(channelId)), [channelId]);
  return useSyncExternalStore(channelStore.subscribe, getSnapshot);
}

/**
 * Looking up channels of any server held, for lists and loops: the function
 * changes whenever any server's lists do. Handlers and callbacks that only
 * need the latest read `channelStore.channel` itself.
 */
export function useChannelLookup(): (channelId: number) => IChannel | undefined {
  const revision = useSyncExternalStore(channelStore.subscribe, channelStore.revision);
  // `revision` is what says a list changed
  return useCallback((channelId: number) => channelStore.channel(channelId), [revision]);
}
