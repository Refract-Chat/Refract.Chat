import {
  api,
  foldQueuedMessages,
  MESSAGE_PAGE_SIZE,
  parseMessageEvent,
  queuedMessageRow,
  SocketEventType,
  toApiErrorResponse,
  isAffectedByVisibility,
  withEdit,
  withInvite,
  withoutReactor,
  withPollTally,
  withQueuedMessage,
  withQueuedMessageUpdate,
  withReactor,
  withReactionViewer,
  withVisibility,
  type IChannelPin,
  type IMessage,
  type IMessagePoll,
  type IMessageServerInvite,
  type IQueuedMessage,
  type IQueuedMessageUpdate,
  type QueuedRow,
} from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { emojiStore } from "./emojiStore.ts";
import { liveChannelStore } from "./liveChannelStore.ts";
import { unreadStore } from "./unreadStore.ts";
import { catchUpWithLatestPage } from "../messageCatchUp.ts";
import { MessageHistoryCache } from "../messageHistoryCache.ts";
import { isLaterMessage, mergeMessages, messageTimestamp, orderMessages } from "../messageOrdering.ts";
import { boundMessageWindow, isFollowingMessageWindow, MAX_VISIBLE_MESSAGES } from "../messageWindow.ts";

/**
 * Each channel's messages as the views showing it see them: a bounded window
 * of its history, how far it reaches, its pins, and how its load is going.
 * One entry per channel serves the main view and a split pane alike.
 *
 * A view holds the channel it shows (`hold`) and opens it (`open`). Entries
 * of channels nobody holds stay a while as snapshots, so going back is
 * instant; a live message in one drops it, as it would be out of date. What
 * people do to messages is lib/messageActions'. See website/src/docs/internals/frontend/data-stores.md.
 */
export interface ChannelMessages {
  /** in order, oldest first */
  items: IMessage[];
  /** a page of history is in, rather than only what arrived live */
  loaded: boolean;
  loading: boolean;
  loadingOlder: boolean;
  loadingNewer: boolean;
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
  /** the window is older history, detached from the latest messages */
  contextWindow: boolean;
  initialScrollTargetMessageId: number | null;
  pendingJumpMessageId: number | null;
  error: string | null;
  /** the load was refused (no access, or the channel is gone) rather than failing */
  accessDenied: boolean;
  pins: IChannelPin[];
  /** pinned message ids, ahead of the pins themselves when a pin arrives live */
  pinnedIds: number[];
}

const NO_ITEMS: IMessage[] = [];
const NO_PINS: IChannelPin[] = [];
const NO_IDS: number[] = [];

export const NO_MESSAGES: ChannelMessages = {
  items: NO_ITEMS,
  loaded: false,
  loading: false,
  loadingOlder: false,
  loadingNewer: false,
  hasMoreOlder: true,
  hasMoreNewer: false,
  contextWindow: false,
  initialScrollTargetMessageId: null,
  pendingJumpMessageId: null,
  error: null,
  accessDenied: false,
  pins: NO_PINS,
  pinnedIds: NO_IDS,
};

/** a change to a channel's list; `detached` is set when it is replayed over a window of older history */
type ItemsUpdate = (items: IMessage[], detached: boolean) => IMessage[];

/** a history request on its way, and the changes made to the list while it is out */
type Load = { pendingBefore: IMessage[]; updates: ItemsUpdate[] };

/** one change to one emoji's reaction, sent and not yet settled; see lib/messageActions */
export type ReactionMutation = { me: boolean; foreignVersion: number; done: Promise<void> };

const entries = createKeyedStore<number, ChannelMessages>();
// how many views hold each channel
const holds = new Map<number, number>();
const held = new Set<number>();
// recency and size limits for snapshots; what it drops leaves the store too
const snapshots = new MessageHistoryCache<ChannelMessages>(undefined, undefined, (channelId) => forget(channelId));
const loads = new Map<number, Load>();
const opening = new Map<number, Promise<void>>();
// live messages that reached a window of older history while its next page was out;
// that page may have been read before they were sent, so they join it if it reaches the end
const arrivedWhileLoadingNewer = new Map<number, IMessage[]>();
// bumped when a channel's history is read afresh or dropped: a page or jump asked for before then lands on nothing
const epochs = new Map<number, number>();
// changes to the same emoji reach the server in click order, keyed `channel:message:emoji`
const reactionMutations = new Map<string, ReactionMutation>();
// decreasing negative ids for messages still being sent, shared by every view
let nextPending = -1;
let sessionUserId: number | null = null;

const get = (channelId: number): ChannelMessages => entries.get(channelId) ?? NO_MESSAGES;

function put(channelId: number, entry: ChannelMessages) {
  entries.set(channelId, entry);
  snapshots.set(channelId, entry, held);
}

function forget(channelId: number) {
  entries.delete(channelId);
  loads.delete(channelId);
  // a load still out answers for the entry just dropped; opening again starts another
  opening.delete(channelId);
  arrivedWhileLoadingNewer.delete(channelId);
  nextEpoch(channelId);
}

function nextEpoch(channelId: number) {
  epochs.set(channelId, (epochs.get(channelId) ?? 0) + 1);
}

function drop(channelId: number) {
  snapshots.delete(channelId);
  forget(channelId);
}

/** change some of an entry's flags; changing none tells no one */
function patch(channelId: number, changes: Partial<ChannelMessages>) {
  const entry = entries.get(channelId);
  if (!entry) return;
  const keys = Object.keys(changes) as (keyof ChannelMessages)[];
  if (keys.every((key) => entry[key] === changes[key])) return;
  put(channelId, { ...entry, ...changes });
}

/** in order, the same array when it already was */
function inOrder(items: IMessage[]): IMessage[] {
  for (let index = 1; index < items.length; index++) {
    if (isLaterMessage(items[index - 1], items[index])) return orderMessages(items);
  }
  return items;
}

/**
 * Change a channel's list, kept in order and within its bounds. Paging older
 * keeps the oldest end (`keep`); what is cut off says there is more that way.
 * A change made while a history request is out is replayed over its answer.
 */
function changeItems(channelId: number, update: ItemsUpdate, keep: "oldest" | "latest" = "latest") {
  const entry = entries.get(channelId);
  if (!entry) return;
  loads.get(channelId)?.updates.push(update);
  // messages waiting on the next page of an older window are edited and deleted with the rest
  const arrived = arrivedWhileLoadingNewer.get(channelId);
  if (arrived) arrivedWhileLoadingNewer.set(channelId, update(arrived, true));
  const next = boundMessageWindow(inOrder(update(entry.items, entry.contextWindow)), keep);
  if (next.items === entry.items) return;
  put(channelId, {
    ...entry,
    items: next.items,
    hasMoreOlder: entry.hasMoreOlder || next.droppedOlder,
    hasMoreNewer: entry.hasMoreNewer || next.droppedNewer,
    contextWindow: entry.contextWindow || next.droppedNewer,
  });
}

/** change one message wherever it is held; edits and live tallies name no channel */
function changeMessage(messageId: number, change: (message: IMessage) => IMessage, channelId: number | null = null) {
  const apply: ItemsUpdate = (items) =>
    items.some((message) => message.id === messageId)
      ? items.map((message) => (message.id === messageId ? change(message) : message))
      : items;
  const channels = channelId === null ? entries.keys() : [channelId];
  entries.batch(() => channels.forEach((id) => changeItems(id, apply)));
}

/**
 * The row for a message our instance holds for a channel another instance
 * owns, because that instance couldn't be reached (the SDK's queuedMessages):
 * a row of its own, or the one already shown for it, which keeps its place.
 */
const queuedRow: QueuedRow = (queued, existing) => ({
  ...queuedMessageRow(queued, existing?.id ?? nextPending--, sessionUserId ?? 0),
  ...(existing ? { createdAt: existing.createdAt, updatedAt: existing.createdAt } : {}),
});

/** a page of a channel's latest messages, with what our instance holds for it as that now stands */
const foldQueued = (items: IMessage[], queued?: IQueuedMessage[]) => foldQueuedMessages(items, queued, queuedRow);

/** our instance holds this message now, or gave up on it: its row says so, made if there is none */
function queuedChanged(queued: IQueuedMessage, tempId?: number) {
  changeItems(queued.channelId, (items) => withQueuedMessage(items, queued, queuedRow, tempId));
}

/** our instance says what became of a message it held */
function queuedUpdated(update: IQueuedMessageUpdate, viewerId: number | null) {
  const told = update.message ? { ...update, message: withReactionViewer(update.message, viewerId) } : update;
  changeItems(update.channelId, (items) => withQueuedMessageUpdate(items, told, queuedRow));
}

/** where the list opens: the last message read while something is unread, else the newest */
function readMarkerIn(channelId: number, items: IMessage[]): number | null {
  const readState = unreadStore.readStates()[channelId];
  const readAt = readState && readState.unreadCount > 0 ? Date.parse(readState.lastReadAt) : Number.NaN;
  if (!Number.isFinite(readAt)) return null;
  let target: number | null = null;
  for (const message of items) {
    if (messageTimestamp(message) > readAt) break;
    target = message.id;
  }
  return target;
}

/** what a refused or failed load says */
function loadFailure(error: unknown): Pick<ChannelMessages, "error" | "accessDenied"> {
  const { code } = toApiErrorResponse(error);
  if (code === "channel_not_found" || code === "not_found") {
    return { error: "This channel no longer exists.", accessDenied: true };
  }
  if (code === "insufficient_permissions" || code === "unauthorized") {
    // roles changed, or the channel went private, while open
    return {
      error: "Your roles don't let you see this channel any more. If you think they should, ask a server admin.",
      accessDenied: true,
    };
  }
  return { error: "We couldn't load this channel from the API. Check the connection and retry.", accessDenied: false };
}

/**
 * Show a channel's messages: what is held of it at once, else its history
 * from the API, limited to its latest page. An unread marker already in that
 * page is kept; older history is fetched only on scrolling or an explicit jump.
 * `fresh` reads its history again, and `keepShown` keeps
 * what is shown in place until the answer comes, as a refresh does.
 */
function open(channelId: number, options: { fresh?: boolean; keepShown?: boolean } = {}): Promise<void> {
  const inFlight = opening.get(channelId);
  if (inFlight && !options.fresh) return inFlight;

  const generation = entries.generation;
  const entry = entries.get(channelId);
  let load: Load | null = null;

  if (!options.fresh && entry?.loaded) {
    put(channelId, {
      ...entry,
      loading: false,
      error: null,
      accessDenied: false,
      pendingJumpMessageId: null,
      // a window of older history reopens where it was opened; the latest messages at the read marker, worked out again
      initialScrollTargetMessageId: entry.contextWindow
        ? entry.initialScrollTargetMessageId
        : readMarkerIn(channelId, entry.items),
    });
  } else {
    const pendingBefore = (entry?.items ?? NO_ITEMS).filter((message) => message.id < 0);
    load = { pendingBefore, updates: [] };
    loads.set(channelId, load);
    nextEpoch(channelId);
    put(
      channelId,
      entry && options.keepShown
        ? // a refresh keeps what is shown, and its window, until the answer comes
          { ...entry, loading: true, error: null, accessDenied: false, pendingJumpMessageId: null }
        : { ...NO_MESSAGES, items: pendingBefore.length > 0 ? pendingBefore : NO_ITEMS, loading: true },
    );
  }

  // a sign-out, the entry dropped, or a newer read of the history before this one's answer landed
  let landed = false;
  const stale = () =>
    entries.generation !== generation ||
    !entries.has(channelId) ||
    (load !== null && !landed && loads.get(channelId) !== load);

  const run = (async () => {
    try {
      const [readStateRes, latest] = await Promise.all([
        api.read.getReadState(channelId).catch((error) => {
          console.debug("failed to load channel read state:", error);
          return { channelRead: null as any };
        }),
        load ? api.message.getChannelMessages(channelId, { limit: MESSAGE_PAGE_SIZE }) : null,
      ]);
      if (stale()) return;
      if (readStateRes.channelRead) unreadStore.applyReadStateFrom(channelId, readStateRes.channelRead);

      if (load && latest) {
        loads.delete(channelId);
        landed = true;
        const replayed = load.updates.reduce(
          (items, update) => update(items, false),
          foldQueued(mergeMessages(latest.items, load.pendingBefore), latest.queued),
        );
        const bounded = boundMessageWindow(inOrder(replayed));
        put(channelId, {
          ...get(channelId),
          items: bounded.items,
          loaded: true,
          loading: false,
          contextWindow: false,
          hasMoreOlder: latest.items.length >= MESSAGE_PAGE_SIZE || bounded.droppedOlder,
          hasMoreNewer: false,
          initialScrollTargetMessageId: readMarkerIn(channelId, orderMessages(latest.items)),
        });
      }

      await liveChannelStore.loadChannel(channelId);
      if (stale()) return;
      try {
        await refreshPins(channelId);
      } catch (pinError) {
        console.debug("failed to load channel pins:", pinError);
      }
    } catch (error) {
      if (stale()) return;
      console.error("failed to load channel data", error);
      loads.delete(channelId);
      put(channelId, { ...NO_MESSAGES, ...loadFailure(error) });
    }
  })();

  opening.set(channelId, run);
  void run.finally(() => {
    if (opening.get(channelId) === run) opening.delete(channelId);
  });
  return run;
}

/** read a channel's history afresh */
function reload(channelId: number, options: { keepShown?: boolean } = {}): Promise<void> {
  return open(channelId, { fresh: true, keepShown: options.keepShown });
}

async function refreshPins(channelId: number): Promise<void> {
  const generation = entries.generation;
  const { pins } = await api.message.getChannelPins(channelId);
  if (entries.generation !== generation) return;
  patch(channelId, { pins, pinnedIds: pins.map((pin) => pin.messageId) });
}

/**
 * Messages sent while the socket was down never arrive over it. On every
 * connection each held channel's newest page is fetched and folded in, so the
 * list is whole again without reloading it; one that missed more than a page
 * loads afresh. Snapshots nobody holds have the same gap, so they go.
 */
function catchUp() {
  for (const channelId of entries.keys()) if (!held.has(channelId)) drop(channelId);
  for (const channelId of held) void catchUpChannel(channelId);
}

async function catchUpChannel(channelId: number) {
  // a load on its way is fresh already, and a window of older history brings in the latest itself
  const entry = entries.get(channelId);
  if (!entry?.loaded || entry.contextWindow || loads.has(channelId)) return;
  const generation = entries.generation;
  const before = entry.items;
  try {
    const latest = await api.message.getChannelMessages(channelId, { limit: MESSAGE_PAGE_SIZE });
    const now = entries.get(channelId);
    if (entries.generation !== generation || !now || now.contextWindow || loads.has(channelId)) return;
    const caughtUp = catchUpWithLatestPage(before, latest.items, MESSAGE_PAGE_SIZE);
    if (!caughtUp) {
      void reload(channelId);
      return;
    }
    // and what our instance held for it while we were away is as it now stands
    changeItems(channelId, (items) => foldQueued(caughtUp.fold(items), latest.queued));
    await refreshPins(channelId);
  } catch (error) {
    // live messages flow again either way; the next reconnect tries once more
    console.debug("failed to catch up on missed messages:", error);
  }
}

/** a new message: added to its channel's list while everyone reading it follows the latest */
function messageAdded(message: IMessage) {
  const channelId = message.channelId;
  // a snapshot nobody holds is out of date once its channel moves on
  if (!snapshots.acceptsLiveMessage(channelId, held)) return;
  const entry = entries.get(channelId);
  if (!entry) return;

  const following =
    !entry.contextWindow && (isFollowingMessageWindow(channelId) || entry.items.length < MAX_VISIBLE_MESSAGES);
  // A detached reader keeps their anchor. The server supplies the gap
  // through paging or Jump to latest instead of retaining idle traffic.
  if (!following && !entry.items.some((item) => item.id === message.id)) {
    patch(channelId, { hasMoreNewer: true, contextWindow: true });
    if (entry.loadingNewer) {
      arrivedWhileLoadingNewer.set(channelId, [...(arrivedWhileLoadingNewer.get(channelId) ?? []), message]);
    }
  }
  changeItems(channelId, (items, detached) => {
    if (items.some((item) => item.id === message.id)) return items;
    // our own send, still pending: the row our instance held for it, else the same author and content
    const held = items.findIndex((item) => item.id < 0 && item.guid === message.guid);
    const pending =
      held !== -1
        ? held
        : items.findIndex(
            (item) => item.isPending && item.createdBy === message.createdBy && item.content === message.content,
          );
    if (pending !== -1) return items.map((item, index) => (index === pending ? message : item));
    return following && !detached ? [...items, message] : items;
  });
}

function messageRemoved(messageId: number, channelId: number | null) {
  const channels = channelId === null ? entries.keys() : [channelId];
  entries.batch(() => {
    for (const id of channels) {
      changeItems(id, (items) =>
        items.some((message) => message.id === messageId) ? items.filter((message) => message.id !== messageId) : items,
      );
      const entry = entries.get(id);
      if (entry?.pinnedIds.includes(messageId)) {
        patch(id, {
          pins: entry.pins.filter((pin) => pin.messageId !== messageId),
          pinnedIds: entry.pinnedIds.filter((pinned) => pinned !== messageId),
        });
      }
    }
  });
}

function refreshHeldPins(channelId: number, reason: string) {
  if (!held.has(channelId)) return;
  refreshPins(channelId).catch((error) => console.debug(`failed to refresh pins after ${reason}:`, error));
}

/** apply a reaction change to one message's reaction bar */
function changeReactions(
  channelId: number,
  messageId: number,
  change: (reactions: NonNullable<IMessage["reactions"]>) => NonNullable<IMessage["reactions"]>,
) {
  changeMessage(messageId, (message) => ({ ...message, reactions: change(message.reactions ?? []) }), channelId);
}

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  const isMe = (id: number) => id === Number(sessionUserId);
  // an echo of our own change while it is still settling is already shown; anyone else's
  // makes that change check again once it settles
  const echoOfOwn = (key: string, mine: boolean) => {
    const pending = reactionMutations.get(key);
    if (!pending) return false;
    if (mine) return true;
    pending.foreignVersion++;
    return false;
  };

  return {
    [SocketEventType.CHANNEL_MESSAGE_ADDED]: (payload: unknown) => {
      const event = parseMessageEvent("added", payload);
      if (event) messageAdded(withReactionViewer(event.message, userId));
    },
    // a message our instance held for a channel elsewhere was queued (on another device), sent,
    // given up on or discarded; sent only to its writer's own devices
    [SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED]: (payload: unknown) => {
      const update = payload as IQueuedMessageUpdate | null;
      if (!update || typeof update.guid !== "string" || !Number.isFinite(update.channelId)) return;
      queuedUpdated(update, userId);
    },
    [SocketEventType.CHANNEL_MESSAGE_DELETED]: (payload: unknown) => {
      const event = parseMessageEvent("deleted", payload);
      if (!event) return;
      messageRemoved(event.messageId, event.channelId);
      if (event.channelId !== null) refreshHeldPins(event.channelId, "delete");
    },
    // the event names no channel, so whichever holds the message changes
    [SocketEventType.CHANNEL_MESSAGE_UPDATED]: (payload: unknown) => {
      const edit = parseMessageEvent("updated", payload);
      if (edit) changeMessage(edit.messageId, (message) => withEdit(message, edit));
    },
    // a server invite in a conversation was accepted, declined or voided
    [SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED]: (payload: unknown) => {
      const event = parseMessageEvent("inviteUpdated", payload);
      if (event) applyInvite(event.messageId, event.invite);
    },
    // someone voted in a poll, or it was ended early. Counts only: which
    // answers are the viewer's own comes only on the copy sent to their devices
    [SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED]: (payload: unknown) => {
      const tally = parseMessageEvent("pollUpdated", payload);
      if (!tally) return;
      changeMessage(tally.messageId, (message) =>
        message.poll ? { ...message, poll: withPollTally(message.poll, tally) } : message,
      );
    },
    [SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED]: (payload: unknown) => {
      const change = parseMessageEvent("reactionAdded", payload);
      if (!change) return;
      const mine = isMe(change.userId);
      if (echoOfOwn(`${change.channelId}:${change.messageId}:${change.emojiKey}`, mine)) return;
      changeReactions(change.channelId, change.messageId, (reactions) =>
        withReactor(reactions, {
          emojiKey: change.emojiKey,
          emoji: change.emoji,
          customEmoji:
            change.customEmoji ?? (change.customEmojiId ? (emojiStore.byId(change.customEmojiId) ?? null) : null),
          user: { id: change.userId, username: change.username },
          isMe: mine,
        }),
      );
    },
    [SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED]: (payload: unknown) => {
      const change = parseMessageEvent("reactionRemoved", payload);
      if (!change) return;
      const mine = isMe(change.userId);
      if (echoOfOwn(`${change.channelId}:${change.messageId}:${change.emojiKey}`, mine)) return;
      changeReactions(change.channelId, change.messageId, (reactions) =>
        withoutReactor(reactions, { emojiKey: change.emojiKey, userId: change.userId, isMe: mine }),
      );
    },
    [SocketEventType.CHANNEL_MESSAGE_PINNED]: (payload: unknown) => {
      const pin = parseMessageEvent("pinned", payload);
      if (!pin) return;
      const entry = entries.get(pin.channelId);
      if (entry && !entry.pinnedIds.includes(pin.messageId)) {
        patch(pin.channelId, { pinnedIds: [...entry.pinnedIds, pin.messageId] });
      }
      refreshHeldPins(pin.channelId, "pin event");
    },
    [SocketEventType.CHANNEL_MESSAGE_UNPINNED]: (payload: unknown) => {
      const pin = parseMessageEvent("unpinned", payload);
      if (!pin) return;
      const entry = entries.get(pin.channelId);
      if (entry?.pinnedIds.includes(pin.messageId)) {
        patch(pin.channelId, {
          pins: entry.pins.filter((item) => item.messageId !== pin.messageId),
          pinnedIds: entry.pinnedIds.filter((id) => id !== pin.messageId),
        });
      }
      refreshHeldPins(pin.channelId, "unpin event");
    },
    // this user read a channel, here or elsewhere: once one shown is read to the end,
    // nothing newer is waiting below what is shown
    [SocketEventType.CHANNEL_READ_STATE_UPDATED]: (payload: unknown) => {
      const read = parseMessageEvent("readStateUpdated", payload);
      if (read && held.has(read.channelId) && read.unreadCount === 0) {
        patch(read.channelId, { hasMoreNewer: false, contextWindow: false });
      }
    },
    // one author's messages in a channel were hidden - they were banned - or
    // shown again. Described rather than listed, so it applies to whatever is held.
    [SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED]: (payload: unknown) => {
      const change = parseMessageEvent("visibilityChanged", payload);
      if (!change) return;
      const at = new Date().toISOString();
      changeItems(change.channelId, (items) =>
        items.some((message) => isAffectedByVisibility(message, change))
          ? items.map((message) => withVisibility(message, change, at))
          : items,
      );
    },
    connect: () => catchUp(),
  };
}

/** redraw a server invite card wherever its message is held */
function applyInvite(messageId: number, invite: IMessageServerInvite) {
  changeMessage(messageId, (message) => withInvite(message, invite));
}

/** redraw a poll card wherever its message is held */
function applyPoll(messageId: number, poll: IMessagePoll) {
  changeMessage(messageId, (message) => (message.poll ? { ...message, poll } : message));
}

/**
 * A view shows this channel: it is kept current, and its snapshot is not
 * dropped to make room. Returns the release. A window of older history is
 * not kept once nobody shows it: the channel opens at its latest again.
 */
function hold(channelId: number): () => void {
  holds.set(channelId, (holds.get(channelId) ?? 0) + 1);
  held.add(channelId);
  // a long snapshot of a channel no longer shown goes now that something else is
  snapshots.releaseInactive(held);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (holds.get(channelId) ?? 1) - 1;
    if (count > 0) {
      holds.set(channelId, count);
      return;
    }
    holds.delete(channelId);
    held.delete(channelId);
    if (entries.get(channelId)?.contextWindow) drop(channelId);
  };
}

export const messageStore = {
  subscribe: entries.subscribe,
  /** a channel's messages, or NO_MESSAGES */
  get,
  hold,
  open,
  reload,
  /** stop showing a channel's messages: access ended, or this user left the conversation */
  drop,
  refreshPins,
  applyInvite,
  applyPoll,

  // for lib/messageActions, which changes messages on people's behalf
  changeItems,
  changeMessage,
  /** our instance holds a message for a channel elsewhere: `tempId` is the row that sent it */
  queuedChanged,
  /** a page of a channel's latest messages, with what our instance holds for it */
  foldQueued,
  changeReactions,
  patch,
  reactionMutations,
  nextPendingId: () => nextPending--,
  /** the live messages that arrived while the next page of an older window was out, once */
  takeArrivedWhileLoadingNewer: (channelId: number): IMessage[] => {
    const arrived = arrivedWhileLoadingNewer.get(channelId) ?? NO_ITEMS;
    arrivedWhileLoadingNewer.delete(channelId);
    return arrived;
  },
  /** the signed-in user, for their own messages and reactions */
  selfId: () => sessionUserId,
  /** bumped on sign-out: an answer to a request sent before it is dropped */
  generation: () => entries.generation,
  /** bumped when a channel's history is read afresh or dropped: a page asked for before it is dropped */
  epoch: (channelId: number) => epochs.get(channelId) ?? 0,
  /** several changes, one notification */
  batch: entries.batch,

  events,

  /** on sign-out or account switch: nothing shown belongs to the next account */
  clear() {
    const cached: number[] = [];
    snapshots.forEach((_, channelId) => cached.push(channelId));
    cached.forEach((channelId) => snapshots.delete(channelId));
    entries.clear();
    loads.clear();
    opening.clear();
    arrivedWhileLoadingNewer.clear();
    epochs.clear();
    reactionMutations.clear();
    nextPending = -1;
  },
};
