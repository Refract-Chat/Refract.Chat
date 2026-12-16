import {
  api,
  applyLiveUpdate,
  applyRoomStarted,
  SocketEventType,
  type IChannelLive,
  type IChannelLiveResponse,
  type LiveChannels,
} from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";
import { fetchScheduler, RESOURCES } from "./fetchScheduler.ts";

/**
 * Who is in each call, by channel, as the server reports it: who is muted,
 * deafened, away or streaming. Kept out of the data context: calls in every
 * server the user is in change all the time, and only the rows, bars and
 * bridges that show a call need to hear about it.
 *
 * The whole record is what the SDK's presence helpers take, so it is held as
 * one; each channel's entry is also kept on its own, so a view of one call
 * renders only when that call changes. Socket events keep it current;
 * DataBootstrap loads what is already running when the app starts and when a
 * server or channel opens, and everything is read again when the socket
 * reconnects, since whoever left while it was away was never heard about.
 */
type LiveChannel = Partial<IChannelLive>;

const NO_CALLS: LiveChannels = {};

const entries = createKeyedStore<number, LiveChannel>();
let all: LiveChannels = NO_CALLS;
let revision = 0;
// Keep removals too: a delayed initial snapshot must not revive a finished call.
const channelRevisions = new Map<number, number>();

/** take `next` as the record, telling the readers of the channels that changed in it, once */
function commit(next: LiveChannels) {
  if (next === all) return;
  const previous = all;
  const changed = [...new Set([...Object.keys(previous), ...Object.keys(next)])]
    .map(Number)
    .filter((channelId) => previous[channelId] !== next[channelId]);
  entries.batch(() => {
    all = next;
    for (const channelId of changed) {
      channelRevisions.set(channelId, ++revision);
      const live = next[channelId];
      if (live) entries.set(channelId, live);
      else entries.delete(channelId);
    }
  });
}

/** a channel's record after a change, as the server sent it; without one, only `leftUserId` is taken out */
function update(channelId: number, live: LiveChannel | null | undefined, leftUserId?: number) {
  commit(applyLiveUpdate(all, channelId, live, leftUserId));
}

function finish(channelId: number) {
  if (!(channelId in all)) {
    channelRevisions.set(channelId, ++revision);
    return;
  }
  const { [channelId]: _finished, ...rest } = all;
  commit(rest);
}

/** A snapshot can fill unchanged calls, but cannot undo updates received while it was loading. */
async function load(request: () => Promise<IChannelLiveResponse>): Promise<void> {
  const requestGeneration = entries.generation;
  const requestRevision = revision;
  try {
    const { channels } = await request();
    if (requestGeneration !== entries.generation || !Array.isArray(channels)) return;
    loaded = true;
    let next = all;
    for (const live of channels) {
      if (live?.channelId && (channelRevisions.get(live.channelId) ?? 0) <= requestRevision)
        next = applyLiveUpdate(next, live.channelId, live);
    }
    commit(next);
  } catch (error) {
    if (requestGeneration !== entries.generation) return;
    console.debug("failed to load live call data:", error);
    // The first socket connection can precede a failed startup fetch. Without
    // a retry, there is no loaded snapshot for reconnect handling to repair.
    retryLater();
  }
}

/**
 * Read every call again, as the socket has just come back: the computer slept,
 * or the connection dropped, and the people who joined and left meanwhile were
 * never announced. Unlike `load`, what the server no longer lists goes - this
 * user's own row among them, when the call they were in ended without them -
 * rather than staying until its channel next changes. A call changed by an
 * event while the answer was on its way keeps the event's word.
 *
 * Each half answers for its own calls, so one failing leaves the other's alone.
 * A half that did not answer is asked again a few times: the socket coming
 * back does not mean the first requests after a wake get through.
 */
async function refresh(): Promise<void> {
  const requestGeneration = entries.generation;
  const requestRevision = revision;
  const [servers, direct] = await Promise.allSettled([api.live.getServersLiveData(), api.live.getPrivateLiveData()]);
  if (requestGeneration !== entries.generation) return;
  const answered = (result: PromiseSettledResult<IChannelLiveResponse>) =>
    result.status === "fulfilled" && Array.isArray(result.value?.channels) ? result.value.channels : null;
  const inServers = answered(servers);
  const inPrivate = answered(direct);
  if (inServers && inPrivate) stopRetrying();
  else retryLater();
  if (!inServers && !inPrivate) return;

  const unchanged = (channelId: number) => (channelRevisions.get(channelId) ?? 0) <= requestRevision;
  const listed = new Set<number>();
  let next = all;
  for (const live of [...(inServers ?? []), ...(inPrivate ?? [])]) {
    if (!live?.channelId) continue;
    listed.add(live.channelId);
    const held = all[live.channelId];
    const same = !!held && typeof live.lastUpdated === "number" && held.lastUpdated === live.lastUpdated;
    if (!unchanged(live.channelId) || same) continue;
    // the whole record, not a merge: nothing held from before the gap is known to still be true
    next = { ...next, [live.channelId]: live };
  }
  for (const [key, live] of Object.entries(all)) {
    const channelId = Number(key);
    if (listed.has(channelId) || !unchanged(channelId)) continue;
    // A record names its server. One that names none is a conversation's, or was
    // made before its server was known, so it goes only when both halves answered.
    if (typeof live?.serverId === "number" ? !inServers : !(inServers && inPrivate)) continue;
    if (next === all) next = { ...all };
    delete next[channelId];
  }
  commit(next);
  loaded = true;
}

fetchScheduler.register(RESOURCES.liveCalls, refresh, { delay: 250 });

/** whether a call has been read yet: the first connection is the startup load's, not a reconnection */
let loaded = false;

// How long after a read that did not fully answer the calls are asked for again.
// It gives up after these; the next reconnection starts over.
const RETRY_DELAYS_MS = [2_000, 6_000, 20_000];
let retries = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function retryLater() {
  if (retryTimer !== null || retries >= RETRY_DELAYS_MS.length) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    fetchScheduler.invalidate(RESOURCES.liveCalls);
  }, RETRY_DELAYS_MS[retries++]);
}

function stopRetrying() {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  retries = 0;
}

function events() {
  const changed = (data: { channelId?: number; channelLive?: LiveChannel | null }) => {
    const channelId = Number(data?.channelId);
    if (channelId) update(channelId, data.channelLive);
  };
  return {
    // webhooks are not ordered: anyone already reported in it stays
    [SocketEventType.CHANNEL_ROOM_STARTED]: (data: { channelId?: number }) => {
      const channelId = Number(data?.channelId);
      if (channelId) commit(applyRoomStarted(all, channelId));
    },
    [SocketEventType.CHANNEL_ROOM_FINISHED]: (data: { channelId?: number }) => {
      const channelId = Number(data?.channelId);
      if (channelId) finish(channelId);
    },
    [SocketEventType.CHANNEL_PARTICIPANT_JOINED]: changed,
    [SocketEventType.CHANNEL_PARTICIPANT_LEFT]: (data: {
      channelId?: number;
      channelLive?: LiveChannel | null;
      userId?: number;
    }) => {
      const channelId = Number(data?.channelId);
      if (channelId) update(channelId, data.channelLive, Number(data.userId) || undefined);
    },
    // the server read the call again from the voice server, e.g. after a missed webhook
    [SocketEventType.CHANNEL_LIVE_UPDATED]: changed,
    [SocketEventType.CHANNEL_USER_AUDIO_START]: changed,
    [SocketEventType.CHANNEL_USER_AUDIO_STOP]: changed,
    [SocketEventType.CHANNEL_USER_WEBCAM_START]: changed,
    [SocketEventType.CHANNEL_USER_WEBCAM_STOP]: changed,
    [SocketEventType.CHANNEL_USER_SCREEN_START]: changed,
    [SocketEventType.CHANNEL_USER_SCREEN_STOP]: changed,
    // this user was added to a server: the calls already running in it
    [SocketEventType.SERVER_JOINED]: () => void load(() => api.live.getServersLiveData()),
    // joins, leaves and calls ending while the socket was away never arrived
    connect: () => {
      if (!loaded) return;
      stopRetrying();
      fetchScheduler.invalidate(RESOURCES.liveCalls);
    },
  };
}

export const liveChannelStore = {
  subscribe: entries.subscribe,
  /** one channel's call, while anyone has been reported in it */
  get: entries.get,
  /** every call known, by channel; the same object until one of them changes */
  all: (): LiveChannels => all,

  /** calls running in any of the user's servers */
  loadServers: () => load(() => api.live.getServersLiveData()),
  /** calls running in one server's channels */
  loadServer: (serverId: number) => load(() => api.live.getServerLiveData(serverId)),
  /** calls running in the user's private conversations */
  loadPrivate: () => load(() => api.live.getPrivateLiveData()),
  /** the call in one channel */
  loadChannel: (channelId: number) => load(() => api.live.getChannelLiveData(channelId)),
  /** every call this user can see, read afresh: what the server no longer lists goes */
  refresh,
  events,

  /** on sign-out or account switch: the calls seen belong to the last session */
  clear() {
    all = NO_CALLS;
    revision = 0;
    loaded = false;
    channelRevisions.clear();
    stopRetrying();
    fetchScheduler.cancel(RESOURCES.liveCalls);
    entries.clear();
  },
};
