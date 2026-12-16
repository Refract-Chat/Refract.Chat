import {
  api,
  areChannelNotificationsEnabled,
  isChannelMuted as isMessageChannelMuted,
  SocketEventType,
  type IChannel,
  type IMessage,
  type IUnreadServerSource,
  type IUserPeerSetting,
} from "@refract-chat/sdk";

import {
  countsAsUnread,
  mentionsCurrentUser,
  NO_NOTIFICATION_SETTINGS,
  serverIdOfMessage,
  type NotificationSettingsSnapshot,
} from "../messageAttention.ts";
import { isConversationInView, isConversationOpen } from "../notifications.ts";
import { channelStore } from "./channelStore.ts";
import { fetchScheduler, RESOURCES } from "./fetchScheduler.ts";
import { conversationStore } from "./conversationStore.ts";
import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { peerStore } from "./peerStore.ts";
import { selectionStore } from "./selectionStore.ts";

/**
 * Unread messages and read positions, for every channel this user can see.
 *
 * Counts are seeded from the API and nudged on each incoming message, so a
 * badge appears at once; a debounced re-read then reconciles them, and the
 * per-server totals the API rolls up for servers whose channels are not
 * loaded. A channel's read state - how far this user has read, and what is
 * unread after it - is authoritative for its own counts.
 *
 * The badges people see are a view over these counts (`view`): the unread
 * badge preference, muted conversations, muted channels and suppressed
 * mentions all apply there. UnreadBridge hands in the two inputs that live in
 * React - notification settings and the badge preference - and re-reads on
 * window focus and when the settings change.
 */
export type IChannelReadState = {
  lastReadAt: string;
  unreadCount: number;
  mentionCount: number; // the unread messages that mention the current user
};

export type IServerUnreadActivity = {
  version: number;
  at: number;
  notify: boolean;
  // kept with the arrival: once the channel is read, the API's sources drop it, and
  // a dismissal still has to know which server this activity belongs to
  serverId: number;
  messageId: number;
};

type Counts = Readonly<Record<number, number>>;

interface UnreadState {
  readStates: Readonly<Record<number, IChannelReadState>>;
  unreadByChannel: Counts;
  mentionsByChannel: Counts;
  unreadByServerFromApi: Counts;
  mentionsByServerFromApi: Counts;
  sources: Readonly<Record<number, IUnreadServerSource>>;
  activity: Readonly<Record<number, IServerUnreadActivity>>;
}

const NO_COUNTS: Counts = {};
const EMPTY: UnreadState = {
  readStates: {},
  unreadByChannel: NO_COUNTS,
  mentionsByChannel: NO_COUNTS,
  unreadByServerFromApi: NO_COUNTS,
  mentionsByServerFromApi: NO_COUNTS,
  sources: {},
  activity: {},
};
const ALL = "all";
const REFRESH_DELAY_MS = 750;

const store = createKeyedStore<typeof ALL, UnreadState>();
const current = () => store.get(ALL) ?? EMPTY;
/** a change to some fields; one that leaves every field as it was tells no one */
const change = (update: (state: UnreadState) => Partial<UnreadState>) => {
  const state = current();
  const changes = update(state);
  if ((Object.keys(changes) as (keyof UnreadState)[]).every((key) => changes[key] === state[key])) return;
  store.set(ALL, { ...state, ...changes });
};

let sessionUserId: number | null = null;
// read live, as NotificationSettingsContext writes its snapshot through before rendering
let settingsSource: () => NotificationSettingsSnapshot = () => NO_NOTIFICATION_SETTINGS;
let settingsVersion = 0;
const readSettings = () => settingsSource();
let badgesEnabled = true;
// the inputs above live outside `store`; a change to them is told to readers too
const inputListeners = new Set<() => void>();
const inputsChanged = () => inputListeners.forEach((listener) => listener());

/** bumped by every read of the counts, and by a mute about to be written: an older answer is dropped */
let requestVersion = 0;
/** bumped by everything that changes what is unread; a mark-read that raced one reads the counts again */
let activityVersion = 0;
const readQueue = new Map<number, Promise<void>>();
const queuedReadAt = new Map<number, number>();

/** `held` when `next` has the same counts, so unchanged counts keep their identity; else `next` */
function sameCountsOr(held: Counts, next: Counts): Counts {
  const keys = Object.keys(next);
  if (keys.length !== Object.keys(held).length) return next;
  return keys.every((key) => held[Number(key)] === next[Number(key)]) ? held : next;
}

const sameSource = (a: IUnreadServerSource | undefined, b: IUnreadServerSource) =>
  !!a &&
  a.channelId === b.channelId &&
  a.serverId === b.serverId &&
  a.lastMessageId === b.lastMessageId &&
  a.lastMessageAt === b.lastMessageAt;

/** a copy of `counts` with the given channels at zero */
function withChannelsZeroed(counts: Counts, channelIds: number[]): Counts {
  if (channelIds.length === 0) return counts;
  const next = { ...counts };
  channelIds.forEach((channelId) => {
    next[channelId] = 0;
  });
  return next;
}

/** pull authoritative unread counts for every channel the user can see */
async function refresh(): Promise<void> {
  const version = ++requestVersion;
  const requestGeneration = store.generation;
  const { readStates: readStatesAtStart, sources: sourcesAtStart } = current();
  try {
    const res = await api.read.getChannelUnreadCounts();
    if (version !== requestVersion || requestGeneration !== store.generation) return;
    const unreadCounts: Record<number, number> = { ...res.unreadCounts };
    const mentionCounts: Record<number, number> = { ...res.mentionCounts };
    const heldReadStates = current().readStates;
    // A read received after this request began takes precedence for its channel.
    // Accept other channels and server roll-ups even during continuous reading.
    for (const [id, state] of Object.entries(heldReadStates)) {
      if (state === readStatesAtStart[Number(id)]) continue;
      unreadCounts[Number(id)] = state.unreadCount;
      mentionCounts[Number(id)] = state.mentionCount;
    }
    // a read state whose counts are unchanged stays the same object, so its readers don't render
    let changedReadStates: Record<number, IChannelReadState> | null = null;
    for (const [id, state] of Object.entries(heldReadStates)) {
      const unreadCount = unreadCounts[Number(id)] ?? 0;
      const mentionCount = mentionCounts[Number(id)] ?? 0;
      if (state.unreadCount === unreadCount && state.mentionCount === mentionCount) continue;
      changedReadStates ??= { ...heldReadStates };
      changedReadStates[Number(id)] = { ...state, unreadCount, mentionCount };
    }
    const readStates = changedReadStates ?? heldReadStates;
    change((state) => {
      let sources = state.sources;
      if (res.unreadServerSources) {
        const next: Record<number, IUnreadServerSource> = Object.fromEntries(
          res.unreadServerSources.map((source) => [
            source.channelId,
            sameSource(state.sources[source.channelId], source) ? state.sources[source.channelId] : source,
          ]),
        );
        for (const [id, source] of Object.entries(state.sources)) {
          if (source !== sourcesAtStart[Number(id)]) next[Number(id)] = source;
        }
        const ids = Object.keys(next);
        const unchanged =
          ids.length === Object.keys(state.sources).length &&
          ids.every((id) => next[Number(id)] === state.sources[Number(id)]);
        if (!unchanged) sources = next;
      }
      return {
        unreadByChannel: sameCountsOr(state.unreadByChannel, unreadCounts),
        unreadByServerFromApi: sameCountsOr(state.unreadByServerFromApi, res.serverUnreadCounts ?? NO_COUNTS),
        mentionsByChannel: sameCountsOr(state.mentionsByChannel, mentionCounts),
        mentionsByServerFromApi: sameCountsOr(state.mentionsByServerFromApi, res.serverMentionCounts ?? NO_COUNTS),
        sources,
        readStates,
      };
    });
  } catch (error) {
    console.debug("failed to refresh unread counts:", error);
  }
}

/**
 * Reconcile unread counts shortly after activity settles.
 *
 * The optimistic bump on an incoming message keeps the channel's own badge
 * instant, but it cannot maintain the per-server totals for servers whose
 * channels are not loaded. Coalescing into one request after a burst of
 * messages keeps that correct without a request per message.
 */
function scheduleRefresh() {
  // the scheduler keeps a bounded delay even when another server has continuous traffic
  fetchScheduler.invalidate(RESOURCES.unread);
}
// also invalidated by lib/stores/channelStore when this user's access to a server changes
fetchScheduler.register(RESOURCES.unread, refresh, { delay: REFRESH_DELAY_MS });

/** a channel's read state, authoritative for its own counts; one older than the position held is out of date */
function applyReadState(channelId: number, next: IChannelReadState) {
  // an answer and an event can cross: a read on another device lands first, then this device's older answer
  const held = current().readStates[channelId];
  if (held && Date.parse(next.lastReadAt) < Date.parse(held.lastReadAt)) return;
  activityVersion++;
  change((state) => ({
    readStates: { ...state.readStates, [channelId]: next },
    // The read state carries the authoritative count, so the badge follows it.
    unreadByChannel:
      state.unreadByChannel[channelId] === next.unreadCount
        ? state.unreadByChannel
        : { ...state.unreadByChannel, [channelId]: next.unreadCount },
    mentionsByChannel:
      state.mentionsByChannel[channelId] === next.mentionCount
        ? state.mentionsByChannel
        : { ...state.mentionsByChannel, [channelId]: next.mentionCount },
  }));
  // Other servers use the API roll-up because their channels are not loaded.
  // Reading elsewhere must clear those totals, even if an older summary was in flight.
  scheduleRefresh();
}

const readStateFrom = (channelRead: { lastReadAt: string; unreadCount?: number; mentionCount?: number }) => ({
  lastReadAt: channelRead.lastReadAt,
  unreadCount: channelRead.unreadCount ?? 0,
  mentionCount: channelRead.mentionCount ?? 0,
});

/** Record only messages that count for this user; keep source order and read races in sync. */
function recordServerUnreadMessage(message: IMessage, serverId: number | null) {
  const channelId = Number(message.channelId);
  activityVersion++;
  const { readStates, sources } = current();
  const readState = readStates[channelId];
  const previousSource = sources[channelId];
  const readAt = readState ? Date.parse(readState.lastReadAt) : NaN;
  const updates: Partial<UnreadState> = {};
  if (
    serverId &&
    Number.isFinite(message.createdAt) &&
    (!Number.isFinite(readAt) || message.createdAt > readAt) &&
    (!previousSource ||
      message.id > previousSource.lastMessageId ||
      message.createdAt > Date.parse(previousSource.lastMessageAt))
  ) {
    const activity = {
      version: activityVersion,
      at: message.createdAt,
      serverId,
      messageId: message.id,
      notify:
        !isConversationInView(channelId, selectionStore.channelId()) &&
        !isMessageChannelMuted(readSettings().servers[serverId], readSettings().channels[channelId]),
    };
    updates.activity = { ...current().activity, [channelId]: activity };
  }
  if (serverId && Number.isFinite(message.createdAt)) {
    const before = previousSource;
    const newer =
      !before ||
      !(
        Date.parse(before.lastMessageAt) > message.createdAt ||
        (Date.parse(before.lastMessageAt) === message.createdAt && before.lastMessageId >= message.id)
      );
    if (newer)
      updates.sources = {
        ...sources,
        [channelId]: {
          channelId,
          serverId,
          lastMessageAt: new Date(message.createdAt).toISOString(),
          lastMessageId: message.id,
        },
      };
  }
  if (updates.activity || updates.sources) change(() => updates);
}

/** a new message: its channel's badge goes up at once, and the counts are read again soon after */
function countMessage(message: IMessage) {
  const channelId = Number(message.channelId);
  if (!Number.isFinite(channelId) || !countsAsUnread(message, sessionUserId)) return;
  const mentionsMe = mentionsCurrentUser(message, sessionUserId, readSettings());
  // the activity and the badge together, one notification
  store.batch(() => {
    recordServerUnreadMessage(message, serverIdOfMessage(message));
    const readState = current().readStates[channelId];
    if (readState) {
      const readAt = Date.parse(readState.lastReadAt);
      if (!Number.isFinite(readAt) || message.createdAt > readAt) {
        applyReadState(channelId, {
          lastReadAt: readState.lastReadAt,
          unreadCount: readState.unreadCount + 1,
          mentionCount: readState.mentionCount + (mentionsMe ? 1 : 0),
        });
      }
    } else if (channelId !== selectionStore.channelId()) {
      // No read state means the channel has never been opened this session,
      // which is exactly the case a sidebar badge exists for. The open channel
      // is left alone because the read-position machinery owns it.
      change((state) => ({
        unreadByChannel: { ...state.unreadByChannel, [channelId]: (state.unreadByChannel[channelId] ?? 0) + 1 },
        mentionsByChannel: mentionsMe
          ? { ...state.mentionsByChannel, [channelId]: (state.mentionsByChannel[channelId] ?? 0) + 1 }
          : state.mentionsByChannel,
      }));
    }
  });
  scheduleRefresh();
}

/**
 * Move this user's read position in a channel up to a message they have seen.
 * One request at a time per channel, in order; one already past it, or no
 * longer on screen in any pane, sends nothing.
 */
async function markMessageAsRead(channelId: number, messageId: number, createdAt: number): Promise<void> {
  if (!channelId || !Number.isInteger(messageId) || messageId <= 0 || !Number.isFinite(createdAt)) return;

  const readState = current().readStates[channelId];
  const lastReadAt = readState ? Date.parse(readState.lastReadAt) : Number.NEGATIVE_INFINITY;
  if (Number.isFinite(lastReadAt) && createdAt <= lastReadAt) return;
  if (createdAt <= (queuedReadAt.get(channelId) ?? Number.NEGATIVE_INFINITY)) return;
  queuedReadAt.set(channelId, createdAt);
  const generation = store.generation;

  const previous = readQueue.get(channelId) ?? Promise.resolve();
  const next = previous
    .catch(() => {
      /* ignore chain errors */
    })
    .then(async () => {
      if (!isConversationOpen(channelId, selectionStore.channelId())) return;
      const latest = current().readStates[channelId];
      const latestReadAt = latest ? Date.parse(latest.lastReadAt) : Number.NEGATIVE_INFINITY;
      if (Number.isFinite(latestReadAt) && createdAt <= latestReadAt) return;
      if (generation !== store.generation) return;
      try {
        const res = await api.read.updateReadPosition(channelId, messageId);
        // an answer after a sign-out belongs to the account before
        if (res.channelRead && generation === store.generation) {
          applyReadState(channelId, readStateFrom(res.channelRead));
        }
      } catch (error) {
        console.debug("failed to update read position:", error);
      }
    })
    .finally(() => {
      if (queuedReadAt.get(channelId) === createdAt) queuedReadAt.delete(channelId);
    });
  readQueue.set(channelId, next);
  await next;
}

/** clear a channel's badge; the read position moves to its newest message */
async function markChannelRead(channelId: number): Promise<void> {
  const generation = store.generation;
  const beforeRequest = activityVersion;
  const res = await api.read.markAllAsRead(channelId);
  if (generation !== store.generation) return;
  if (beforeRequest !== activityVersion) {
    await refresh();
    return;
  }
  applyReadState(
    channelId,
    res.channelRead
      ? readStateFrom(res.channelRead)
      : {
          lastReadAt: current().readStates[channelId]?.lastReadAt ?? new Date().toISOString(),
          unreadCount: 0,
          mentionCount: 0,
        },
  );
}

/** clear every badge in a server */
async function markServerRead(serverId: number): Promise<void> {
  const generation = store.generation;
  const beforeRequest = activityVersion;
  const res = await api.read.markServerAsRead(serverId);
  if (generation !== store.generation) return;
  if (beforeRequest !== activityVersion) {
    await refresh();
    return;
  }
  change((state) => ({
    unreadByChannel: withChannelsZeroed(state.unreadByChannel, res.channelIds),
    mentionsByChannel: withChannelsZeroed(state.mentionsByChannel, res.channelIds),
    unreadByServerFromApi: { ...state.unreadByServerFromApi, [serverId]: 0 },
    mentionsByServerFromApi: { ...state.mentionsByServerFromApi, [serverId]: 0 },
  }));
  await refresh();
}

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  return {
    [SocketEventType.CHANNEL_MESSAGE_ADDED]: (data: { message?: IMessage }) => {
      if (data?.message) countMessage(data.message);
    },
    // this user read a channel, here or on another device
    [SocketEventType.CHANNEL_READ_STATE_UPDATED]: (data: {
      channelId?: number;
      lastReadAt?: unknown;
      unreadCount?: unknown;
      mentionCount?: unknown;
    }) => {
      const channelId = Number(data?.channelId);
      const lastReadAt = data?.lastReadAt;
      if (!channelId || Number.isNaN(channelId) || typeof lastReadAt !== "string") return;
      const unreadCount = Number(data.unreadCount ?? 0);
      const mentionCount = Number(data.mentionCount ?? 0);
      applyReadState(channelId, {
        lastReadAt,
        unreadCount: Number.isNaN(unreadCount) ? 0 : unreadCount,
        mentionCount: Number.isNaN(mentionCount) ? 0 : mentionCount,
      });
    },
    // an edit can change who is mentioned; hidden messages no longer count
    [SocketEventType.CHANNEL_MESSAGE_UPDATED]: (data: { messageId?: unknown; content?: unknown }) => {
      if (data?.messageId && typeof data.content === "string") scheduleRefresh();
    },
    [SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED]: (data: { channelId?: number }) => {
      if (Number(data?.channelId)) scheduleRefresh();
    },
    // another device of this user muted or unmuted someone: the server already applies it
    [SocketEventType.PEER_SETTING_UPDATED]: (data: { peerSetting?: { peerId?: unknown } }) => {
      if (typeof data?.peerSetting?.peerId !== "number") return;
      // refresh() puts any read already on its way out of date
      void refresh();
    },
    // a server joined changes what there is to count, and messages sent while
    // the socket was down never arrived. Channels gained or lost are
    // lib/stores/channelStore's to tell, through the scheduler
    [SocketEventType.SERVER_JOINED]: () => void refresh(),
    connect: () => void refresh(),
  };
}

export interface UnreadViewInputs {
  peerSettings: Readonly<Record<number, IUserPeerSetting>>;
  conversations: readonly IChannel[];
  /** the open server's channels: only its totals are worked out here rather than taken from the API */
  openChannels: readonly IChannel[];
}

export interface UnreadView {
  unreadByChannel: Counts;
  mentionsByChannel: Counts;
  unreadByServer: Counts;
  mentionsByServer: Counts;
  privateUnreadCount: number;
  privateMentionCount: number;
  totalUnreadCount: number;
  unreadServerSources: readonly IUnreadServerSource[];
  serverUnreadActivityByChannel: Readonly<Record<number, IServerUnreadActivity>>;
}

/**
 * Per-server totals of a per-channel count.
 *
 * Only the open server is totalled here from live per-channel counts. Every
 * other server, whether or not channelStore holds its channels (a split pane,
 * the launcher), uses the roll-up the API sent, which the debounced refresh
 * after each message keeps current.
 */
function totalsByServer(
  loadedChannels: readonly IChannel[],
  byChannel: Counts,
  fromApi: Counts,
  // channels whose count stays out of their server's total: muted ones, for unread
  leaveOut?: (channel: IChannel) => boolean,
): Counts {
  const totals: Record<number, number> = { ...fromApi };
  const locallyKnownServers = new Set<number>();
  loadedChannels.forEach((channel) => {
    if (!channel.serverId) return;
    // the first channel seen replaces the API figure rather than adding to it
    if (!locallyKnownServers.has(channel.serverId)) {
      locallyKnownServers.add(channel.serverId);
      totals[channel.serverId] = 0;
    }
    if (leaveOut?.(channel)) return;
    totals[channel.serverId] += byChannel[channel.id] ?? 0;
  });
  return totals;
}

/**
 * The badges as people see them: the unread badge preference, conversations
 * whose every other member is muted, muted channels (out of their server's
 * total) and suppressed mentions all apply.
 */
export function deriveUnreadView(
  state: UnreadState,
  options: {
    badgesEnabled: boolean;
    settings: NotificationSettingsSnapshot;
    selfId: number | null;
  } & UnreadViewInputs,
): UnreadView {
  const { badgesEnabled: enabled, settings: notificationSettings, selfId, peerSettings, conversations } = options;
  const { openChannels } = options;

  // a direct message where every other participant is muted raises no badge
  const mutedConversationIds = conversations
    .filter((channel) => {
      const others = (channel.members ?? []).filter((member) => member.userId !== selfId);
      return others.length > 0 && others.every((member) => peerSettings[member.userId]?.isMuted);
    })
    .map((channel) => channel.id);

  const serverOf = new Map(openChannels.map((channel) => [channel.id, channel.serverId]));
  Object.values(notificationSettings.channels).forEach((setting) => serverOf.set(setting.channelId, setting.serverId));
  const suppressedMentionChannelIds = [...serverOf]
    .filter(
      ([channelId, serverId]) =>
        !areChannelNotificationsEnabledFor(notificationSettings, channelId, serverId ?? undefined),
    )
    .map(([channelId]) => channelId);

  const unreadByChannel = enabled ? withChannelsZeroed(state.unreadByChannel, mutedConversationIds) : NO_COUNTS;
  const mentionsByChannel = enabled
    ? withChannelsZeroed(state.mentionsByChannel, [...mutedConversationIds, ...suppressedMentionChannelIds])
    : NO_COUNTS;
  // a muted channel's unread stays out of its server's badge, as the server
  // leaves it out of the totals it sends for the servers not loaded here
  const unreadByServer = enabled
    ? totalsByServer(openChannels, state.unreadByChannel, state.unreadByServerFromApi, (channel) =>
        isMessageChannelMuted(
          channel.serverId ? notificationSettings.servers[channel.serverId] : undefined,
          notificationSettings.channels[channel.id],
        ),
      )
    : NO_COUNTS;
  const mentionsByServer = enabled
    ? totalsByServer(openChannels, mentionsByChannel, state.mentionsByServerFromApi)
    : NO_COUNTS;

  // a hidden conversation's badge has nowhere to show; hiding also reads it on the server
  const privateTotal = (counts: Counts) =>
    conversations.reduce((total, channel) => total + (channel.hiddenAt ? 0 : (counts[channel.id] ?? 0)), 0);
  const privateUnreadCount = privateTotal(unreadByChannel);
  const privateMentionCount = privateTotal(mentionsByChannel);

  return {
    unreadByChannel,
    mentionsByChannel,
    unreadByServer,
    mentionsByServer,
    privateUnreadCount,
    privateMentionCount,
    totalUnreadCount: Object.values(unreadByServer).reduce((total, count) => total + count, 0) + privateUnreadCount,
    unreadServerSources: Object.values(state.sources),
    serverUnreadActivityByChannel: state.activity,
  };
}

function areChannelNotificationsEnabledFor(
  notificationSettings: NotificationSettingsSnapshot,
  channelId: number,
  serverId: number | undefined,
) {
  return areChannelNotificationsEnabled(
    serverId ? notificationSettings.servers[serverId] : undefined,
    notificationSettings.channels[channelId],
  );
}

// the view, worked out again only when one of its inputs is a different object
let viewCache: { inputs: unknown[]; view: UnreadView } | null = null;

/** `next`, keeping each of the previous view's parts that came out the same, and the previous view if all did */
function keepSameParts(previous: UnreadView, next: UnreadView): UnreadView {
  const sources =
    previous.unreadServerSources.length === next.unreadServerSources.length &&
    previous.unreadServerSources.every((source, index) => source === next.unreadServerSources[index])
      ? previous.unreadServerSources
      : next.unreadServerSources;
  const kept: UnreadView = {
    ...next,
    unreadByChannel: sameCountsOr(previous.unreadByChannel, next.unreadByChannel),
    mentionsByChannel: sameCountsOr(previous.mentionsByChannel, next.mentionsByChannel),
    unreadByServer: sameCountsOr(previous.unreadByServer, next.unreadByServer),
    mentionsByServer: sameCountsOr(previous.mentionsByServer, next.mentionsByServer),
    unreadServerSources: sources,
  };
  return (Object.keys(kept) as (keyof UnreadView)[]).every((key) => kept[key] === previous[key]) ? previous : kept;
}

function view(): UnreadView {
  const openServerId = selectionStore.serverId();
  const inputs = [
    current(),
    badgesEnabled,
    readSettings(),
    settingsVersion,
    sessionUserId,
    peerStore.all(),
    conversationStore.all(),
    openServerId === null ? null : channelStore.get(openServerId).channels,
  ];
  if (viewCache && viewCache.inputs.every((input, index) => Object.is(input, inputs[index]))) return viewCache.view;
  const derived = deriveUnreadView(current(), {
    badgesEnabled,
    settings: readSettings(),
    selfId: sessionUserId,
    peerSettings: peerStore.all(),
    conversations: conversationStore.all(),
    openChannels: openServerId === null ? [] : channelStore.get(openServerId).channels,
  });
  // readers of one part render only when that part changed
  const nextView = viewCache ? keepSameParts(viewCache.view, derived) : derived;
  viewCache = { inputs, view: nextView };
  return nextView;
}

/** follows everything the view is worked out from */
function subscribeView(listener: () => void): () => void {
  const stops = [
    store.subscribe(listener),
    peerStore.subscribe(listener),
    conversationStore.subscribe(listener),
    channelStore.subscribe(listener),
    selectionStore.subscribe(listener),
  ];
  inputListeners.add(listener);
  return () => {
    stops.forEach((stop) => stop());
    inputListeners.delete(listener);
  };
}

export const unreadStore = {
  subscribe: store.subscribe,
  /** a channel's read state, if this session has one */
  readState: (channelId: number): IChannelReadState | undefined => current().readStates[channelId],
  /** every read state held, the same object until one changes */
  readStates: () => current().readStates,

  subscribeView,
  view,

  refresh,
  applyReadState,
  /** the read state answered by the API, for a channel being opened */
  applyReadStateFrom: (channelId: number, channelRead: Parameters<typeof readStateFrom>[0]) =>
    applyReadState(channelId, readStateFrom(channelRead)),
  markMessageAsRead,
  markChannelRead,
  markServerRead,
  /** opening a channel clears its badge at once, before the read position is posted */
  clearBadge(channelId: number) {
    const { unreadByChannel, mentionsByChannel } = current();
    if (!unreadByChannel[channelId] && !mentionsByChannel[channelId]) return;
    change((state) => ({
      unreadByChannel: state.unreadByChannel[channelId]
        ? { ...state.unreadByChannel, [channelId]: 0 }
        : state.unreadByChannel,
      mentionsByChannel: state.mentionsByChannel[channelId]
        ? { ...state.mentionsByChannel, [channelId]: 0 }
        : state.mentionsByChannel,
    }));
  },
  /** a mute is about to be written: a read already on its way answers for before it */
  invalidateRequests() {
    requestVersion++;
  },

  /** from UnreadBridge: where this user's notification settings are read from */
  setNotificationSettingsSource(source: () => NotificationSettingsSnapshot) {
    settingsSource = source;
    inputsChanged();
  },
  /** from UnreadBridge: changes with the settings, and when a timed mute runs out */
  setNotificationSettingsVersion(version: number) {
    if (version === settingsVersion) return;
    settingsVersion = version;
    inputsChanged();
  },
  /** this user's notification settings as they are now */
  notificationSettings: readSettings,
  /** from UnreadBridge: the unread badge preference */
  setBadgesEnabled(enabled: boolean) {
    if (enabled === badgesEnabled) return;
    badgesEnabled = enabled;
    inputsChanged();
  },

  events,

  /** on sign-out or account switch: nothing counted belongs to the next account */
  clear() {
    store.clear();
    requestVersion++;
    fetchScheduler.cancel(RESOURCES.unread);
    readQueue.clear();
    queuedReadAt.clear();
    viewCache = null;
  },
};
