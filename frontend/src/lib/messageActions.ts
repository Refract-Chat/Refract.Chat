import { toast } from "sonner";
import {
  api,
  MESSAGE_PAGE_SIZE,
  reactionKey,
  SocketEventType,
  toApiErrorResponse,
  withoutReactor,
  withReactor,
  type IMessage,
  type IMessageReaction,
  type IMessageReactionInput,
  type IPollInput,
} from "@refract-chat/sdk";

import { channelMemberStore } from "./stores/channelMemberStore";
import { conversationStore } from "./stores/conversationStore";
import { emojiStore } from "./stores/emojiStore";
import { messageStore } from "./stores/messageStore";
import { unreadStore } from "./stores/unreadStore";
import { userStore } from "./stores/userStore";
import { messageTimestamp, newestMessage } from "./messageOrdering";
import { sendNonces } from "./sendNonce";
import { reportFailure } from "./reportFailure";

/**
 * What people do to messages, in the channel named: send, edit, delete,
 * react, pin, page back through history and jump about in it. Each changes
 * lib/stores/messageStore at once where it can, then settles on what the
 * server says. Views reach these through hooks/useMessages'
 * `useChannelActions`, which binds their channel and the socket.
 */

/** how a socket message is sent; the view's socket, so a test harness's stands in for it */
export type Emit = (event: string, data?: unknown) => void;

/** the oldest and newest sent (positive id) messages held, the cursors history pages from, or null with none */
function loadedEnds(items: IMessage[]): { oldest: IMessage; newest: IMessage } | null {
  // held in order, oldest first; pending sends have negative ids and are not the server's
  const sent = items.filter((message) => message.id > 0);
  return sent.length > 0 ? { oldest: sent[0], newest: sent[sent.length - 1] } : null;
}

/** what an answer about a channel's history must match to land: the session, and the history asked about */
type Asked = { generation: number; epoch: number };

const asked = (channelId: number): Asked => ({
  generation: messageStore.generation(),
  epoch: messageStore.epoch(channelId),
});

/** an answer to a request sent before a sign-out, or before the channel was dropped or read afresh, changes nothing */
const stillCurrent = (channelId: number, request: Asked) =>
  messageStore.generation() === request.generation && messageStore.epoch(channelId) === request.epoch;

async function send(
  channelId: number,
  content: string,
  mediaIds: number[] | undefined,
  replyToMessageId: number | null | undefined,
  options: { urgent?: boolean } | undefined,
  emit: Emit,
): Promise<void> {
  const selfId = messageStore.selfId();
  if (selfId !== null) emit(SocketEventType.TYPING_STOP, { channelId });

  // shown at once with a pending (negative) id, until the server answers
  const tempId = messageStore.nextPendingId();
  const now = Date.now();
  const attempt = sendNonces.take(channelId, content, mediaIds, replyToMessageId);
  messageStore.changeItems(channelId, (items) => [
    ...items,
    {
      id: tempId,
      guid: `pending-${tempId}`,
      channelId,
      createdBy: selfId ?? 0,
      content,
      createdAt: now,
      updatedAt: now,
      replyToMessageId: replyToMessageId ?? null,
      isUrgent: options?.urgent ?? false,
      isPending: true,
      // what the server calls it, should it speak of this row before answering the request
      nonce: attempt.nonce,
    },
  ]);

  try {
    const res = await api.message.sendMessage({
      channelId,
      content,
      mediaIds,
      replyToMessageId,
      urgent: options?.urgent,
      nonce: attempt.nonce,
      // one for a channel on an instance that can't be reached is held by ours rather than failing
      queueIfUnreachable: true,
    });
    attempt.sent();
    if (res.queued) {
      // The channel is on an instance that can't be reached: ours keeps the message and sends it when
      // it can. The row stays, waiting; what becomes of it comes over the socket (messageStore)
      messageStore.queuedChanged(res.queued, tempId);
      return;
    }
    const sent = res.message as IMessage;
    // the socket's copy may have arrived first, and taken the pending one's place
    messageStore.changeItems(channelId, (items) =>
      items.some((message) => message.id === sent.id)
        ? items.filter((message) => message.id !== tempId)
        : items.some((message) => message.id === tempId)
          ? items.map((message) => (message.id === tempId ? sent : message))
          : [...items, sent],
    );
  } catch (error) {
    const { code } = toApiErrorResponse(error);
    if (code === "messaging_blocked" || code === "messaging_not_allowed") {
      // the conversation closed since it was listed: the composer says why, and gets the text back
      conversationStore.update(channelId, (channel) => ({ ...channel, messagingRefusal: code }));
    }
    if (code === "slow_mode" || code === "messaging_blocked" || code === "messaging_not_allowed") {
      // nothing went wrong with the message itself, and the composer gets it back
      messageStore.changeItems(channelId, (items) => items.filter((message) => message.id !== tempId));
      throw error;
    }
    // marked failed so it can be retried; sending it again keeps its nonce
    attempt.failed();
    messageStore.changeItems(channelId, (items) =>
      items.map((message) => (message.id === tempId ? { ...message, isPending: false, isFailed: true } : message)),
    );
    throw error;
  }
}

/**
 * Send again a message our instance gave up on (its channel's instance stayed
 * out of reach too long, or refused it). It goes with the nonce it always
 * had, so it is the same message: sent now if it can be, held again if not.
 */
async function resendQueued(channelId: number, row: IMessage): Promise<void> {
  const queued = row.queued;
  if (!queued?.nonce) return;
  const waiting = (pending: boolean) =>
    messageStore.changeItems(channelId, (items) =>
      items.map((item) => (item.id === row.id ? { ...item, isPending: pending, isFailed: !pending } : item)),
    );
  waiting(true);
  try {
    const res = await api.message.sendMessage({
      channelId,
      content: queued.content,
      mediaIds: queued.mediaIds.length > 0 ? queued.mediaIds : undefined,
      replyToMessageId: queued.replyToMessageId,
      urgent: queued.isUrgent,
      nonce: queued.nonce,
      queueIfUnreachable: true,
    });
    if (res.queued) {
      messageStore.queuedChanged(res.queued, row.id);
      return;
    }
    const sent = res.message as IMessage;
    messageStore.changeItems(channelId, (items) =>
      items.some((item) => item.id === sent.id)
        ? items.filter((item) => item.id !== row.id)
        : items.map((item) => (item.id === row.id ? sent : item)),
    );
  } catch (error) {
    waiting(false);
    throw error;
  }
}

/** Discard a message our instance holds, or gave up on: it is never sent, and its row goes. */
async function discardQueued(channelId: number, row: IMessage): Promise<void> {
  if (!row.queued) return;
  try {
    await api.message.discardQueuedMessage(channelId, row.queued.guid);
  } catch (error) {
    // already gone there (sent, or discarded from another device): nothing is left to discard
    if (toApiErrorResponse(error).code !== "message_not_found") throw error;
  }
  messageStore.changeItems(channelId, (items) => items.filter((item) => item.id !== row.id));
}

/**
 * Post a poll. Not optimistic: there is no card worth drawing until the
 * server has numbered the answers. The socket brings it too, and whichever
 * comes second is dropped as a duplicate.
 */
async function createPoll(channelId: number, poll: IPollInput): Promise<void> {
  const created = (await api.message.createPoll(channelId, poll)).message as IMessage;
  messageStore.changeItems(channelId, (items) =>
    items.some((message) => message.id === created.id) ? items : [...items, created],
  );
}

/**
 * Edit one of your own messages: shown at once, and put back as it was if
 * the server refuses, rather than left showing an edit that did not happen.
 */
async function edit(channelId: number, messageId: number, content: string): Promise<void> {
  const trimmed = content.trim();
  const previous = messageStore.get(channelId).items.find((message) => message.id === messageId);
  if (!trimmed || !previous || previous.content === trimmed) return;

  const apply = (next: string, isEdited: boolean) =>
    messageStore.changeMessage(messageId, (message) => ({ ...message, content: next, isEdited }), channelId);
  apply(trimmed, true);
  try {
    await api.message.editMessage(channelId, messageId, { content: trimmed });
  } catch (error) {
    console.error("failed to edit message", error);
    apply(previous.content, previous.isEdited ?? false);
    throw error;
  }
}

/** Delete a message: gone at once; back where it was if the server refuses. */
async function remove(channelId: number, messageId: number): Promise<void> {
  const previous = messageStore.get(channelId).items.find((message) => message.id === messageId);
  if (!previous) return;

  messageStore.changeItems(channelId, (items) => items.filter((message) => message.id !== messageId));
  try {
    await api.message.deleteMessage(channelId, messageId);
  } catch (error) {
    console.error("failed to delete message", error);
    messageStore.changeItems(channelId, (items) =>
      items.some((message) => message.id === messageId) ? items : [...items, previous],
    );
    throw error;
  }
}

/**
 * Copy a message into another channel. No optimistic insert: the forward
 * lands where the user may not be looking, and the socket delivers it if they are.
 */
async function forward(channelId: number, messageId: number, targetChannelId: number): Promise<void> {
  await api.message.forwardMessage(channelId, messageId, targetChannelId);
}

/**
 * Add or remove the current user's reaction, whichever the message needs.
 *
 * Reconcile only the changed emoji: an older response's whole-bar snapshot
 * may predate another pick. Repeated toggles of one emoji are sent in order.
 */
async function changeReaction(
  channelId: number,
  messageId: number,
  reaction: IMessageReactionInput,
  toggle: boolean,
): Promise<void> {
  const selfId = messageStore.selfId();
  const current = messageStore.get(channelId).items.find((message) => message.id === messageId);
  if (selfId === null || !current) return;
  const self = { id: selfId, username: userStore.get(selfId)?.username ?? "" };

  const emojiKey = reactionKey(reaction);
  const mutationKey = `${channelId}:${messageId}:${emojiKey}`;
  const mutations = messageStore.reactionMutations;
  const previous = mutations.get(mutationKey);
  const hadReacted =
    previous?.me ?? current.reactions?.some((entry) => entry.emojiKey === emojiKey && entry.me) ?? false;
  // Picking an emoji means add; only clicking its existing chip toggles it.
  if (!toggle && hadReacted) return;
  const mutation = { me: !hadReacted, foreignVersion: previous?.foreignVersion ?? 0, done: Promise.resolve() };
  mutations.set(mutationKey, mutation);

  messageStore.changeReactions(channelId, messageId, (reactions) =>
    hadReacted
      ? withoutReactor(reactions, { emojiKey, userId: selfId, isMe: true })
      : withReactor(reactions, {
          emojiKey,
          emoji: "emoji" in reaction ? reaction.emoji : null,
          customEmoji:
            "customEmojiId" in reaction
              ? (emojiStore.byId(reaction.customEmojiId) ??
                current.reactions?.find((entry) => entry.customEmoji?.id === reaction.customEmojiId)?.customEmoji ??
                null)
              : null,
          user: self,
          isMe: true,
        }),
  );

  const reconcile = async (confirmed: IMessageReaction[], foreignVersion: number) => {
    // A peer's socket event may be newer than this HTTP snapshot. Refresh
    // after any such event, keeping the live count visible in the meantime.
    while (mutations.get(mutationKey) === mutation && mutation.foreignVersion !== foreignVersion) {
      foreignVersion = mutation.foreignVersion;
      confirmed = (await api.message.getReactions(channelId, messageId)).reactions ?? [];
    }
    // A later click already expresses the user's latest intent for this emoji.
    if (mutations.get(mutationKey) !== mutation) return;
    const entry = confirmed.find((item) => item.emojiKey === emojiKey);
    messageStore.changeReactions(channelId, messageId, (reactions) => {
      if (!entry) return reactions.filter((item) => item.emojiKey !== emojiKey);
      return reactions.some((item) => item.emojiKey === emojiKey)
        ? reactions.map((item) => (item.emojiKey === emojiKey ? entry : item))
        : [...reactions, entry];
    });
  };

  mutation.done = (async () => {
    // Even back-to-back clicks in the same render see the pending intent.
    if (previous) await previous.done;
    try {
      const foreignVersion = mutation.foreignVersion;
      const res = hadReacted
        ? await api.message.removeReaction(channelId, messageId, emojiKey)
        : await api.message.addReaction(channelId, messageId, reaction);
      await reconcile(res.reactions ?? [], foreignVersion);
    } catch (error) {
      console.error("failed to toggle reaction", error);
      toast.error(toApiErrorResponse(error).message || "Couldn't update your reaction. Try again.");
      try {
        const foreignVersion = mutation.foreignVersion;
        const res = await api.message.getReactions(channelId, messageId);
        await reconcile(res.reactions ?? [], foreignVersion);
      } catch {
        // Keep later optimistic picks if a refresh also fails.
      }
    } finally {
      if (mutations.get(mutationKey) === mutation) mutations.delete(mutationKey);
    }
  })();
  await mutation.done;
}

async function pin(channelId: number, messageId: number): Promise<void> {
  try {
    await api.message.pinMessage(channelId, messageId);
    await messageStore.refreshPins(channelId);
  } catch (error) {
    reportFailure(error, "Couldn't pin that message.");
  }
}

async function unpin(channelId: number, messageId: number): Promise<void> {
  try {
    await api.message.unpinMessage(channelId, messageId);
    await messageStore.refreshPins(channelId);
  } catch (error) {
    reportFailure(error, "Couldn't unpin that message.");
  }
}

/** the page before what is shown */
async function loadOlder(channelId: number): Promise<void> {
  const entry = messageStore.get(channelId);
  if (entry.loadingOlder || !entry.hasMoreOlder) return;
  const ends = loadedEnds(entry.items);
  if (!ends) {
    messageStore.patch(channelId, { hasMoreOlder: false });
    return;
  }

  const request = asked(channelId);
  messageStore.patch(channelId, { loadingOlder: true });
  try {
    const res = await api.message.getChannelMessages(channelId, {
      limit: MESSAGE_PAGE_SIZE,
      beforeTimestamp: messageTimestamp(ends.oldest),
      beforeId: ends.oldest.id,
    });
    if (!stillCurrent(channelId, request)) return;
    const known = new Set(messageStore.get(channelId).items.map((message) => message.id));
    const fresh = res.items.filter((message) => !known.has(message.id));
    messageStore.batch(() => {
      messageStore.patch(channelId, { hasMoreOlder: fresh.length > 0 && res.items.length >= MESSAGE_PAGE_SIZE });
      if (fresh.length > 0) messageStore.changeItems(channelId, (items) => [...fresh, ...items], "oldest");
    });
  } catch (error) {
    console.error("failed to load older messages:", error);
    throw error;
  } finally {
    // a refresh that kept what was shown kept this flag too
    if (messageStore.generation() === request.generation) messageStore.patch(channelId, { loadingOlder: false });
  }
}

/**
 * The page after what is shown, for a window of older history (a jump) being
 * scrolled down through. A short page reaches the latest messages, so the
 * window rejoins them and follows live messages again.
 */
async function loadNewer(channelId: number): Promise<void> {
  const entry = messageStore.get(channelId);
  if (entry.loadingNewer || !entry.hasMoreNewer || !entry.contextWindow) return;
  const ends = loadedEnds(entry.items);
  if (!ends) return;

  const request = asked(channelId);
  messageStore.patch(channelId, { loadingNewer: true });
  try {
    const res = await api.message.getChannelMessages(channelId, {
      limit: MESSAGE_PAGE_SIZE,
      afterTimestamp: messageTimestamp(ends.newest),
      afterId: ends.newest.id,
    });
    const arrived = messageStore.takeArrivedWhileLoadingNewer(channelId);
    if (!stillCurrent(channelId, request)) return;
    const reachedLatest = res.items.length < MESSAGE_PAGE_SIZE;
    // what arrived live meanwhile is newer than a page that reached the end, and may not be in it;
    // short of the end it is further on, and the next page brings it
    const page = reachedLatest ? [...res.items, ...arrived] : res.items;
    const known = new Set(messageStore.get(channelId).items.map((message) => message.id));
    const fresh: IMessage[] = [];
    for (const message of page) {
      if (known.has(message.id)) continue;
      known.add(message.id);
      fresh.push(message);
    }
    messageStore.batch(() => {
      // what is cut off the oldest end to make room says there is more that way
      if (fresh.length > 0) messageStore.changeItems(channelId, (items) => [...items, ...fresh], "latest");
      messageStore.patch(
        channelId,
        reachedLatest ? { hasMoreNewer: false, contextWindow: false } : { hasMoreNewer: true },
      );
    });
  } catch (error) {
    console.error("failed to load newer messages:", error);
    throw error;
  } finally {
    if (messageStore.generation() === request.generation) messageStore.patch(channelId, { loadingNewer: false });
  }
}

/** show a message, fetching the history around it when it is not held */
async function jumpTo(channelId: number, messageId: number): Promise<void> {
  if (!messageStore.get(channelId).items.some((message) => message.id === messageId)) {
    const request = asked(channelId);
    const around = await api.message.getMessagesAround(channelId, messageId);
    if (!stillCurrent(channelId, request)) return;
    messageStore.batch(() => {
      messageStore.changeItems(channelId, () => around.items);
      messageStore.patch(channelId, {
        contextWindow: true,
        hasMoreNewer: true,
        hasMoreOlder: true,
        pendingJumpMessageId: messageId,
      });
    });
    return;
  }
  messageStore.patch(channelId, { pendingJumpMessageId: messageId });
}

/** back to the latest messages, read to the end */
async function jumpToLatest(channelId: number): Promise<void> {
  const request = asked(channelId);
  const latest = await api.message.getChannelMessages(channelId, { limit: MESSAGE_PAGE_SIZE });
  if (!stillCurrent(channelId, request)) return;
  messageStore.batch(() => {
    // with what our instance holds for this channel, which is in no page
    messageStore.changeItems(channelId, () => messageStore.foldQueued(latest.items, latest.queued));
    messageStore.patch(channelId, {
      loaded: true,
      contextWindow: false,
      hasMoreOlder: latest.items.length >= MESSAGE_PAGE_SIZE,
      hasMoreNewer: false,
      initialScrollTargetMessageId: null,
      pendingJumpMessageId: null,
    });
  });

  const newest = newestMessage(latest.items);
  if (newest) await unreadStore.markMessageAsRead(channelId, newest.id, newest.createdAt);
}

/** read a channel's history again after a failed load, and who can view it */
async function retry(channelId: number): Promise<void> {
  channelMemberStore.invalidate(channelId);
  await messageStore.reload(channelId);
}

// our own typing is only sent: lib/stores/typingStore never shows it
function startTyping(channelId: number, emit: Emit) {
  if (messageStore.selfId() !== null) emit(SocketEventType.TYPING_START, { channelId });
}

function stopTyping(channelId: number, emit: Emit) {
  if (messageStore.selfId() !== null) emit(SocketEventType.TYPING_STOP, { channelId });
}

export const messageActions = {
  send,
  resendQueued,
  discardQueued,
  createPoll,
  edit,
  remove,
  forward,
  addReaction: (channelId: number, messageId: number, reaction: IMessageReactionInput) =>
    changeReaction(channelId, messageId, reaction, false),
  toggleReaction: (channelId: number, messageId: number, reaction: IMessageReactionInput) =>
    changeReaction(channelId, messageId, reaction, true),
  pin,
  unpin,
  loadOlder,
  loadNewer,
  jumpTo,
  jumpToLatest,
  clearPendingJump: (channelId: number) => messageStore.patch(channelId, { pendingJumpMessageId: null }),
  retry,
  startTyping,
  stopTyping,
  applyInvite: messageStore.applyInvite,
  applyPoll: messageStore.applyPoll,
};

/** one channel's actions, as a view calls them; nothing happens without a channel */
export function bindChannelActions(channelId: number | null, emit: Emit) {
  const inChannel =
    <Args extends unknown[], R>(action: (channelId: number, ...args: Args) => Promise<R>) =>
    async (...args: Args): Promise<R | undefined> =>
      channelId === null ? undefined : action(channelId, ...args);

  return {
    sendMessage: (
      content: string,
      mediaIds?: number[],
      replyToMessageId?: number | null,
      options?: { urgent?: boolean },
    ): Promise<void> =>
      channelId === null ? Promise.resolve() : send(channelId, content, mediaIds, replyToMessageId, options, emit),
    createPoll: inChannel(createPoll),
    editMessage: inChannel(edit),
    deleteMessage: inChannel(remove),
    forwardMessage: inChannel(forward),
    addReaction: inChannel(messageActions.addReaction),
    toggleReaction: inChannel(messageActions.toggleReaction),
    pinMessage: inChannel(pin),
    unpinMessage: inChannel(unpin),
    loadOlderMessages: inChannel(loadOlder),
    loadNewerMessages: inChannel(loadNewer),
    jumpToMessage: inChannel(jumpTo),
    jumpToLatest: inChannel(jumpToLatest),
    retryLoad: inChannel(retry),
    clearPendingJumpMessageId: () => {
      if (channelId !== null) messageActions.clearPendingJump(channelId);
    },
    startTyping: () => {
      if (channelId !== null) startTyping(channelId, emit);
    },
    stopTyping: () => {
      if (channelId !== null) stopTyping(channelId, emit);
    },
  };
}

export type ChannelActions = ReturnType<typeof bindChannelActions>;
