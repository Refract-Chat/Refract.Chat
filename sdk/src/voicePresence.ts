import type { IChannelLive, IChannelLiveUser } from "./types/index.js";

/**
 * Who is in which call, as the server reports it: one entry per channel,
 * kept current by socket events. An entry may be partial - a room that has
 * just started lists nobody yet.
 */
export type LiveChannels = Record<number, Partial<IChannelLive> | undefined>;

/**
 * Apply one channel's live update.
 *
 * `live` is the channel's record after the change. It can be missing when the
 * server lost the record, e.g. it expired under a long call; then only the
 * person who left (`leftUserId`) is taken out, rather than everyone still in
 * the call vanishing from the list.
 */
export function applyLiveUpdate(
  previous: LiveChannels,
  channelId: number,
  live: Partial<IChannelLive> | null | undefined,
  leftUserId?: number,
): LiveChannels {
  if (live) {
    const previousUpdated = previous[channelId]?.lastUpdated;
    const incomingUpdated = live.lastUpdated;
    // Permission checks and federation delivery can finish out of order.
    if (
      typeof previousUpdated === "number" &&
      Number.isFinite(previousUpdated) &&
      typeof incomingUpdated === "number" &&
      Number.isFinite(incomingUpdated) &&
      incomingUpdated < previousUpdated
    )
      return previous;
    return { ...previous, [channelId]: { ...previous[channelId], ...live } };
  }
  const current = previous[channelId];
  const users = (current?.users ?? []).filter((user) => user.id !== leftUserId);
  return { ...previous, [channelId]: { ...current, users } };
}

/**
 * A room started. Webhooks are not ordered, so someone may already have been
 * reported joining it; they are kept.
 */
export function applyRoomStarted(previous: LiveChannels, channelId: number): LiveChannels {
  return { ...previous, [channelId]: { ...previous[channelId], users: previous[channelId]?.users ?? [] } };
}

/** everyone currently in a call in the given channels, each once, in the order they were found */
export function usersInChannels(channels: LiveChannels, channelIds: Iterable<number>): IChannelLiveUser[] {
  const seen = new Set<number>();
  const users: IChannelLiveUser[] = [];
  for (const channelId of channelIds) {
    for (const user of channels[channelId]?.users ?? []) {
      if (seen.has(user.id)) continue;
      seen.add(user.id);
      users.push(user);
    }
  }
  return users;
}

/**
 * The channels of a server that have a live record. A record names its server;
 * `knownChannelIds` covers records from before they did, for the server that
 * is open (whose channels are loaded).
 */
export function serverLiveChannelIds(
  channels: LiveChannels,
  serverId: number,
  knownChannelIds: Iterable<number> = [],
): number[] {
  const ids = new Set<number>(knownChannelIds);
  for (const [channelId, live] of Object.entries(channels)) {
    if (live?.serverId === serverId) ids.add(Number(channelId));
  }
  return [...ids].filter((channelId) => (channels[channelId]?.users?.length ?? 0) > 0);
}

/** everyone in a voice channel of a server */
export function serverVoiceUsers(
  channels: LiveChannels,
  serverId: number,
  knownChannelIds: Iterable<number> = [],
): IChannelLiveUser[] {
  return usersInChannels(channels, serverLiveChannelIds(channels, serverId, knownChannelIds));
}

/** whether this user is sharing their screen in the call */
export const isStreaming = (user: Pick<IChannelLiveUser, "streams">) =>
  (user.streams ?? []).some((stream) => stream.streamType === "screen");
