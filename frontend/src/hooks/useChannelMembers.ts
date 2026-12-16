import { useEffect } from "react";
import type { IUserFull } from "@refract-chat/sdk";
import { channelMemberStore } from "../lib/stores/channelMemberStore";
import { fetchScheduler, RESOURCES } from "../lib/stores/fetchScheduler";
import { useStoreValue } from "./useStoreValue";

const EMPTY_MEMBERS: IUserFull[] = [];

/**
 * The users the server says can view this channel, kept separate from known users.
 *
 * Read from the shared channel member store, so reopening a channel shows its
 * list at once, and a refresh (on showing it again, or when a socket event
 * marks it stale) replaces it without emptying it first. Only a channel never
 * loaded is loading.
 */
export function useChannelMembers(
  channelId: number | null | undefined,
  serverId: number | null | undefined,
): { members: IUserFull[]; isLoading: boolean } {
  const entry = useStoreValue(channelMemberStore, channelId);

  useEffect(() => {
    if (channelId == null) return;
    return channelMemberStore.retain(channelId);
  }, [channelId]);

  useEffect(() => {
    if (channelId != null && serverId != null) channelMemberStore.setServer(channelId, serverId);
  }, [channelId, serverId]);

  useEffect(() => {
    if (channelId == null || !channelMemberStore.needsLoad(entry)) return;
    if (!entry?.loaded) {
      void channelMemberStore.load(channelId);
      return;
    }
    // a list on screen can wait a moment, so a burst of changes is answered by one request
    fetchScheduler.invalidate(RESOURCES.channelMembers, channelId);
  }, [channelId, entry]);

  if (channelId == null) return { members: EMPTY_MEMBERS, isLoading: false };
  return { members: entry?.members ?? EMPTY_MEMBERS, isLoading: !entry?.loaded };
}
