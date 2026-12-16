import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  api,
  createTypingTracker,
  foldQueuedMessages,
  MESSAGE_PAGE_SIZE,
  parseMessageEvent,
  queuedMessageRow,
  SocketEventType,
  toApiErrorResponse,
  withInvite,
  withQueuedMessage,
  withQueuedMessageUpdate,
  withReactionViewer,
  type ChannelMessagesVisibilityChangedEvent,
  type IChannelTypingUser,
  type IMedia,
  type IMessage,
  type IMessageReaction,
  type IQueuedMessageUpdate,
  type QueuedRow,
} from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { jsonCache } from "../lib/diskCache";
import { newSendNonce } from "../lib/sendNonce";
import { useCacheOwner } from "./useCacheOwner";

// the server's page, as the desktop app pages
const PAGE_SIZE = MESSAGE_PAGE_SIZE;
// typing:start is repeated while someone keeps typing, and stopped after a pause
const TYPING_REPEAT_MS = 4_000;
const TYPING_IDLE_MS = 5_000;

// newest first, which is the order an inverted list draws bottom-up
const newestFirst = (a: IMessage, b: IMessage) => b.createdAt - a.createdAt || b.id - a.id;

function upsert(list: IMessage[], message: IMessage): IMessage[] {
  const index = list.findIndex((item) => item.id === message.id);
  if (index !== -1) return list.map((item, at) => (at === index ? message : item));
  return [message, ...list].sort(newestFirst);
}

function merge(list: IMessage[], incoming: IMessage[]): IMessage[] {
  const byId = new Map(list.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort(newestFirst);
}

/** a changed list back in order; one that didn't change is left as it is, for React to see so */
const inOrder = (next: IMessage[], previous: IMessage[]) =>
  next === previous ? previous : [...next].sort(newestFirst);

/** What is kept of a channel for its next opening: its newest page of sent messages. */
const keptMessages = (messages: IMessage[]) =>
  messages
    .filter((message) => message.id > 0 && !message.isPending && !message.isFailed && !message.queued)
    .slice(0, PAGE_SIZE);

/** a file already uploaded and waiting to go out with a message */
export interface PendingAttachment {
  id: number;
  media: IMedia;
}

export interface SendOptions {
  replyTo?: IMessage | null;
  attachments?: PendingAttachment[];
}

export interface SendResult {
  // why it didn't send, or null once sent
  error: string | null;
  // whether the text should go back in the composer rather than show as a failed message
  restoreDraft?: boolean;
}

interface SlowMode {
  seconds: number;
  // manage_messages skips it
  exempt: boolean;
}

export interface ChannelMessages {
  /** newest first */
  messages: IMessage[];
  /** Current fetched messages, including updates React has not rendered yet. */
  getMessages: () => readonly IMessage[];
  loading: boolean;
  loadingOlder: boolean;
  hasOlder: boolean;
  error: string | null;
  typing: IChannelTypingUser[];
  pinnedIds: ReadonlySet<number>;
  // when slow mode next lets you send, if it's holding you back
  slowModeUntil: number | null;
  /** load the page before the oldest message; resolves to what came back */
  loadOlder: () => Promise<IMessage[]>;
  /** Refresh the newest page, propagating errors to a message jump's caller. */
  loadLatest: () => Promise<IMessage[]>;
  reload: () => Promise<void>;
  send: (content: string, options?: SendOptions) => Promise<SendResult>;
  edit: (message: IMessage, content: string) => Promise<string | null>;
  remove: (message: IMessage) => Promise<string | null>;
  discardFailed: (messageId: number) => void;
  /**
   * Send again a message our instance gave up on holding for another (see IQueuedMessage). It is
   * the same message: sent now if it can be, held again if not. Resolves to why it couldn't.
   */
  resendQueued: (message: IMessage) => Promise<string | null>;
  /** Discard a message our instance holds, or gave up on: it is never sent. Resolves to why it couldn't. */
  discardQueued: (message: IMessage) => Promise<string | null>;
  toggleReaction: (message: IMessage, reaction: IMessageReaction) => Promise<void>;
  react: (message: IMessage, reaction: { emoji: string } | { customEmojiId: number }) => Promise<void>;
  setPinned: (message: IMessage, pinned: boolean) => Promise<string | null>;
  notifyTyping: () => void;
  stopTyping: () => void;
}

export function useChannelMessages(
  channelId: number,
  slowMode: SlowMode = { seconds: 0, exempt: true },
): ChannelMessages {
  const { user } = useSession();
  const { socket } = useSocket();
  const cacheOwner = useCacheOwner();
  // what was last seen here, shown while the newest page loads (lib/diskCache)
  const cache = useMemo(() => (cacheOwner ? jsonCache<IMessage[]>("messages", cacheOwner) : null), [cacheOwner]);
  // the channel the instance's newest page has been loaded for, which is what may be kept
  const answeredFor = useRef<number | null>(null);
  // so reconnecting tries again after a load that failed, such as opening the channel offline
  const lastLoadFailed = useRef(false);

  const [messages, setMessages] = useState<IMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState<IChannelTypingUser[]>([]);
  const [pinnedIds, setPinnedIds] = useState<ReadonlySet<number>>(new Set());
  const [slowModeUntil, setSlowModeUntil] = useState<number | null>(null);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const getMessages = useCallback(() => messagesRef.current, []);
  const userRef = useRef(user);
  userRef.current = user;
  const slowModeRef = useRef(slowMode);
  slowModeRef.current = slowMode;

  // The row for a message our instance holds for a channel on another that can't be reached: the
  // one already shown for it, which keeps its place, attachments and reply, or one of its own
  // for a message held from another device or before this screen opened
  const heldRows = useRef(0);
  const queuedRow = useCallback<QueuedRow>((queued, existing) => {
    const me = userRef.current;
    const id = existing?.id ?? -(Date.now() * 1000 + (heldRows.current++ % 1000));
    return {
      ...existing,
      ...queuedMessageRow(queued, id, me?.id ?? 0),
      author: existing?.author ?? me ?? undefined,
      ...(existing ? { createdAt: existing.createdAt, updatedAt: existing.createdAt } : {}),
    };
  }, []);

  const latestRequest = useRef<Promise<IMessage[]> | null>(null);
  const loadingOlderRef = useRef<Promise<IMessage[]> | null>(null);
  const historyVersion = useRef(0);
  const hasOlderRef = useRef(hasOlder);
  hasOlderRef.current = hasOlder;
  const loadLatest = useCallback((): Promise<IMessage[]> => {
    // A notification tap and the reconnect event can ask for the same page together.
    if (latestRequest.current) return latestRequest.current;
    // Pagination from the old cache must not append a disconnected page to the refreshed window.
    historyVersion.current += 1;
    loadingOlderRef.current = null;
    setLoadingOlder(false);
    const request = api.message
      .getChannelMessages(channelId, { limit: PAGE_SIZE })
      .then((response) => {
        // with what our instance holds for this channel as it now stands: it comes with the latest page
        const replace = (previous: IMessage[]) => {
          const page = merge(
            previous.filter((message) => message.isPending || message.isFailed),
            response.items,
          );
          return inOrder(foldQueuedMessages(page, response.queued, queuedRow), page);
        };
        // A jump continues as soon as this resolves, before React necessarily renders.
        messagesRef.current = replace(messagesRef.current);
        setMessages(replace);
        hasOlderRef.current = response.items.length >= PAGE_SIZE;
        setHasOlder(hasOlderRef.current);
        setError(null);
        answeredFor.current = channelId;
        return response.items;
      })
      .finally(() => {
        latestRequest.current = null;
      });
    latestRequest.current = request;
    return request;
  }, [channelId, queuedRow]);

  const reload = useCallback(async () => {
    setError(null);
    try {
      await loadLatest();
      lastLoadFailed.current = false;
    } catch (caught) {
      lastLoadFailed.current = true;
      setError(toApiErrorResponse(caught).message ?? "Couldn't load messages.");
    } finally {
      setLoading(false);
    }
  }, [loadLatest]);

  const loadPins = useCallback(async () => {
    try {
      const response = await api.message.getChannelPins(channelId);
      setPinnedIds(new Set(response.pins.map((pin) => pin.messageId)));
    } catch {
      // pins are a nicety here; the channel info screen shows its own error
    }
  }, [channelId]);

  useEffect(() => {
    // what was kept from last time shows while the newest page loads, which then replaces it
    const key = String(channelId);
    const held = cache?.peek(key);
    answeredFor.current = null;
    messagesRef.current = held ?? [];
    setMessages(messagesRef.current);
    setLoading(true);
    setHasOlder(true);
    setTyping([]);
    setPinnedIds(new Set());
    setSlowModeUntil(null);
    if (!held) {
      void cache?.get(key).then((saved) => {
        // only into an empty list: the newest page, or a message that arrived, is newer
        if (!saved || answeredFor.current === channelId || messagesRef.current.length > 0) return;
        messagesRef.current = saved;
        setMessages((previous) => (previous.length === 0 ? saved : previous));
      });
    }
    void reload();
    void loadPins();
  }, [cache, channelId, reload, loadPins]);

  // kept once the instance has answered, so a stale copy is never saved again
  useEffect(() => {
    if (cache && answeredFor.current === channelId) cache.set(String(channelId), keptMessages(messages));
  }, [cache, channelId, messages]);

  // a cooldown that has run out stops holding the composer
  useEffect(() => {
    if (slowModeUntil === null) return;
    const left = slowModeUntil - Date.now();
    if (left <= 0) {
      setSlowModeUntil(null);
      return;
    }
    const timer = setTimeout(() => setSlowModeUntil(null), left);
    return () => clearTimeout(timer);
  }, [slowModeUntil]);

  const loadOlder = useCallback((): Promise<IMessage[]> => {
    if (latestRequest.current) return latestRequest.current.then(() => loadOlder());
    if (loadingOlderRef.current) return loadingOlderRef.current;
    // sent messages only: pending and failed ones have negative ids and are not the server's
    const oldest = [...messagesRef.current]
      .reverse()
      .find((message) => message.id > 0 && !message.isPending && !message.isFailed);
    if (!hasOlderRef.current || !oldest) return Promise.resolve([]);

    setLoadingOlder(true);
    const version = historyVersion.current;
    const loading = api.message
      .getChannelMessages(channelId, { limit: PAGE_SIZE, beforeTimestamp: oldest.createdAt, beforeId: oldest.id })
      .then(
        (response) => {
          // Continue from the refreshed cursor; an obsolete empty page is not the end of this window.
          if (version !== historyVersion.current) return loadOlder();
          // kept current straight away, so a caller paging back again starts from here
          messagesRef.current = merge(messagesRef.current, response.items);
          setMessages((previous) => merge(previous, response.items));
          const more = response.items.length >= PAGE_SIZE;
          hasOlderRef.current = more;
          setHasOlder(more);
          return response.items;
        },
        (caught) => {
          if (version !== historyVersion.current) return loadOlder();
          console.warn("failed to load older messages", toApiErrorResponse(caught).code);
          // A failed request is not evidence that a notification's message was deleted.
          throw caught;
        },
      )
      .finally(() => {
        if (loadingOlderRef.current === loading) {
          loadingOlderRef.current = null;
          setLoadingOlder(false);
        }
      });
    loadingOlderRef.current = loading;
    return loading;
  }, [channelId]);

  useEffect(() => {
    const here = (value: unknown) => Number(value) === channelId;
    const typingTracker = createTypingTracker(setTyping);

    const refreshReactions = (payload: { channelId?: number; messageId?: number }) => {
      const messageId = Number(payload?.messageId);
      if (!here(payload?.channelId) || !messageId) return;
      api.message
        .getReactions(channelId, messageId)
        .then((response) =>
          setMessages((previous) =>
            previous.map((message) =>
              message.id === messageId ? { ...message, reactions: response.reactions } : message,
            ),
          ),
        )
        .catch(() => undefined);
    };

    let connectedBefore = socket.isConnected;
    const unsubscribe = [
      // catch up on whatever was said while the socket was down
      socket.on("connect", () => {
        if (connectedBefore || lastLoadFailed.current) {
          void reload();
          void loadPins();
        }
        connectedBefore = true;
      }),

      socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (payload: { message?: IMessage }) => {
        if (!payload?.message || !here(payload.message.channelId)) return;
        const message = withReactionViewer(payload.message, userRef.current?.id);
        setMessages((previous) => {
          if (previous.some((item) => item.id === message.id)) return upsert(previous, message);
          // our own message: the row our instance held for it, or one coming back before the send request answered
          const held = previous.findIndex((item) => item.id < 0 && item.guid === message.guid);
          const pending =
            held !== -1
              ? held
              : previous.findIndex(
                  (item) => item.isPending && item.createdBy === message.createdBy && item.content === message.content,
                );
          const rest = pending === -1 ? previous : previous.filter((_, index) => index !== pending);
          return upsert(rest, message);
        });
        if (message.createdBy !== null) typingTracker.remove(message.createdBy);
      }),

      // a message our instance held for this channel was queued (on another device), sent, given up
      // on or discarded; sent only to its writer's own devices
      socket.on(SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED, (payload: IQueuedMessageUpdate) => {
        if (!payload || typeof payload.guid !== "string" || !here(payload.channelId)) return;
        const told = payload.message
          ? { ...payload, message: withReactionViewer(payload.message, userRef.current?.id) }
          : payload;
        setMessages((previous) => inOrder(withQueuedMessageUpdate(previous, told, queuedRow), previous));
      }),

      socket.on(
        SocketEventType.CHANNEL_MESSAGE_UPDATED,
        (payload: { messageId?: number; content?: string; isEdited?: boolean }) => {
          const messageId = Number(payload?.messageId);
          if (!messageId || typeof payload.content !== "string") return;
          setMessages((previous) =>
            previous.map((message) =>
              message.id === messageId
                ? { ...message, content: payload.content!, isEdited: payload.isEdited ?? true }
                : message,
            ),
          );
        },
      ),

      socket.on(SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, (payload: unknown) => {
        const event = parseMessageEvent("inviteUpdated", payload);
        if (!event || (event.channelId !== null && !here(event.channelId))) return;
        setMessages((previous) =>
          previous.map((message) => (message.id === event.messageId ? withInvite(message, event.invite) : message)),
        );
      }),

      socket.on(SocketEventType.CHANNEL_MESSAGE_DELETED, (payload: { channelId?: number; messageId?: number }) => {
        if (payload?.channelId !== undefined && !here(payload.channelId)) return;
        const messageId = Number(payload?.messageId);
        setMessages((previous) => previous.filter((message) => message.id !== messageId));
      }),

      socket.on(
        SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED,
        (payload: ChannelMessagesVisibilityChangedEvent) => {
          if (!here(payload?.channelId)) return;
          setMessages((previous) =>
            previous.map((message) =>
              message.createdBy === payload.authorId && (payload.since === null || message.createdAt >= payload.since)
                ? { ...message, hiddenReason: payload.hiddenReason }
                : message,
            ),
          );
        },
      ),

      socket.on(SocketEventType.CHANNEL_MESSAGE_PINNED, (payload: { channelId?: number; messageId?: number }) => {
        const messageId = Number(payload?.messageId);
        if (here(payload?.channelId) && messageId) setPinnedIds((previous) => new Set(previous).add(messageId));
      }),
      socket.on(SocketEventType.CHANNEL_MESSAGE_UNPINNED, (payload: { channelId?: number; messageId?: number }) => {
        const messageId = Number(payload?.messageId);
        if (!here(payload?.channelId) || !messageId) return;
        setPinnedIds((previous) => {
          const next = new Set(previous);
          next.delete(messageId);
          return next;
        });
      }),

      socket.on(SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED, refreshReactions),
      socket.on(SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED, refreshReactions),

      socket.on(
        SocketEventType.CHANNEL_TYPING,
        (payload: { channelId?: number; typing?: IChannelTypingUser[]; timestamp?: number }) => {
          if (!here(payload?.channelId)) return;
          typingTracker.replace(
            (payload.typing ?? []).filter((entry) => entry.userId !== userRef.current?.id),
            payload.timestamp,
          );
        },
      ),
    ];

    return () => {
      typingTracker.dispose();
      unsubscribe.forEach((off) => off());
    };
  }, [socket, channelId, reload, loadPins, queuedRow]);

  // typing indicators
  const lastTypingSentRef = useRef(0);
  const typingIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopTyping = useCallback(() => {
    if (typingIdleTimerRef.current) clearTimeout(typingIdleTimerRef.current);
    typingIdleTimerRef.current = null;
    if (lastTypingSentRef.current === 0) return;
    lastTypingSentRef.current = 0;
    socket.emit(SocketEventType.TYPING_STOP, { channelId });
  }, [socket, channelId]);

  const notifyTyping = useCallback(() => {
    const now = Date.now();
    if (now - lastTypingSentRef.current > TYPING_REPEAT_MS) {
      lastTypingSentRef.current = now;
      socket.emit(SocketEventType.TYPING_START, { channelId });
    }
    if (typingIdleTimerRef.current) clearTimeout(typingIdleTimerRef.current);
    typingIdleTimerRef.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  }, [socket, channelId, stopTyping]);

  useEffect(() => stopTyping, [stopTyping]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") stopTyping();
    });
    return () => subscription.remove();
  }, [stopTyping]);

  const send = useCallback(
    async (content: string, options: SendOptions = {}): Promise<SendResult> => {
      const text = content.trim();
      const attachments = options.attachments ?? [];
      const me = userRef.current;
      if ((!text && attachments.length === 0) || !me) return { error: null };
      stopTyping();

      const now = Date.now();
      const tempId = -now;
      const replyTo = options.replyTo ?? null;
      // what the server calls this send, should it hold the message or speak of it before answering
      const nonce = newSendNonce();
      const pending: IMessage = {
        id: tempId,
        nonce,
        guid: `pending-${now}`,
        channelId,
        createdBy: me.id,
        content: text,
        createdAt: now,
        updatedAt: now,
        author: me,
        media: attachments.map((attachment) => attachment.media),
        replyToMessageId: replyTo?.id ?? null,
        replyTo: replyTo
          ? {
              id: replyTo.id,
              channelId,
              channelName: null,
              author: replyTo.author ?? null,
              content: replyTo.content,
              hasAttachments: (replyTo.media?.length ?? 0) > 0,
              unavailable: false,
            }
          : null,
        isPending: true,
      };
      setMessages((previous) => [pending, ...previous]);

      try {
        const response = await api.message.sendMessage({
          channelId,
          content: text,
          mediaIds: attachments.length > 0 ? attachments.map((attachment) => attachment.id) : undefined,
          replyToMessageId: replyTo?.id ?? null,
          nonce,
          // one for a channel on an instance that can't be reached is held by ours rather than failing
          queueIfUnreachable: true,
        });
        if (response.queued) {
          // Ours keeps it and sends it when it can. The row stays, waiting; what becomes of it comes
          // over the socket. Nothing was said in the channel yet, so slow mode hasn't started
          const { queued } = response;
          setMessages((previous) => inOrder(withQueuedMessage(previous, queued, queuedRow, tempId), previous));
          return { error: null };
        }
        const sent = response.message;
        setMessages((previous) =>
          upsert(
            previous.filter((message) => message.id !== tempId),
            sent,
          ),
        );
        const { seconds, exempt } = slowModeRef.current;
        if (seconds > 0 && !exempt) setSlowModeUntil(Date.now() + seconds * 1000);
        return { error: null };
      } catch (caught) {
        const { code, message } = toApiErrorResponse(caught);
        if (code === "slow_mode") {
          // sent from another device, or slow mode came on meanwhile: hand the text back and wait as told
          setMessages((previous) => previous.filter((item) => item.id !== tempId));
          const wait = Number(/wait (\d+)s/.exec(message ?? "")?.[1] ?? slowModeRef.current.seconds);
          setSlowModeUntil(Date.now() + wait * 1000);
          return { error: `Slow mode is on. Wait ${wait}s before sending again.`, restoreDraft: true };
        }
        setMessages((previous) =>
          previous.map((item) => (item.id === tempId ? { ...item, isPending: false, isFailed: true } : item)),
        );
        return { error: message ?? "Your message couldn't be sent." };
      }
    },
    [channelId, stopTyping, queuedRow],
  );

  const resendQueued = useCallback(
    async (message: IMessage): Promise<string | null> => {
      const queued = message.queued;
      if (!queued?.nonce) return null;
      const waiting = (pending: boolean) =>
        setMessages((previous) =>
          previous.map((item) => (item.id === message.id ? { ...item, isPending: pending, isFailed: !pending } : item)),
        );
      waiting(true);
      try {
        // with the nonce it always had, so it is the same message wherever it got to
        const response = await api.message.sendMessage({
          channelId,
          content: queued.content,
          mediaIds: queued.mediaIds.length > 0 ? queued.mediaIds : undefined,
          replyToMessageId: queued.replyToMessageId,
          urgent: queued.isUrgent || undefined,
          nonce: queued.nonce,
          queueIfUnreachable: true,
        });
        if (response.queued) {
          const held = response.queued;
          setMessages((previous) => inOrder(withQueuedMessage(previous, held, queuedRow, message.id), previous));
        } else {
          const sent = response.message;
          setMessages((previous) =>
            upsert(
              previous.filter((item) => item.id !== message.id),
              sent,
            ),
          );
        }
        return null;
      } catch (caught) {
        waiting(false);
        return toApiErrorResponse(caught).message ?? "Your message couldn't be sent.";
      }
    },
    [channelId, queuedRow],
  );

  const discardQueued = useCallback(
    async (message: IMessage): Promise<string | null> => {
      if (!message.queued) return null;
      try {
        await api.message.discardQueuedMessage(channelId, message.queued.guid);
      } catch (caught) {
        // already gone there (sent, or discarded from another device): nothing is left to discard
        const { code, message: reason } = toApiErrorResponse(caught);
        if (code !== "message_not_found") return reason ?? "That message couldn't be discarded.";
      }
      setMessages((previous) => previous.filter((item) => item.id !== message.id));
      return null;
    },
    [channelId],
  );

  const edit = useCallback(
    async (message: IMessage, content: string): Promise<string | null> => {
      const text = content.trim();
      if (!text || text === message.content) return null;
      const before = message;
      setMessages((previous) =>
        previous.map((item) => (item.id === message.id ? { ...item, content: text, isEdited: true } : item)),
      );
      try {
        const response = await api.message.editMessage(channelId, message.id, { content: text });
        setMessages((previous) => previous.map((item) => (item.id === message.id ? response.message : item)));
        return null;
      } catch (caught) {
        setMessages((previous) => previous.map((item) => (item.id === message.id ? before : item)));
        return toApiErrorResponse(caught).message ?? "Your edit couldn't be saved.";
      }
    },
    [channelId],
  );

  const remove = useCallback(
    async (message: IMessage): Promise<string | null> => {
      try {
        await api.message.deleteMessage(channelId, message.id);
        setMessages((previous) => previous.filter((item) => item.id !== message.id));
        return null;
      } catch (caught) {
        return toApiErrorResponse(caught).message ?? "That message couldn't be deleted.";
      }
    },
    [channelId],
  );

  const discardFailed = useCallback((messageId: number) => {
    setMessages((previous) => previous.filter((message) => !(message.id === messageId && message.isFailed)));
  }, []);

  const applyReactions = useCallback((messageId: number, reactions: IMessageReaction[]) => {
    setMessages((previous) => previous.map((item) => (item.id === messageId ? { ...item, reactions } : item)));
  }, []);

  const toggleReaction = useCallback(
    async (message: IMessage, reaction: IMessageReaction) => {
      try {
        const response = reaction.me
          ? await api.message.removeReaction(channelId, message.id, reaction.emojiKey)
          : await api.message.addReaction(
              channelId,
              message.id,
              reaction.customEmoji
                ? { customEmojiId: reaction.customEmoji.id }
                : { emoji: reaction.emoji ?? reaction.emojiKey },
            );
        applyReactions(message.id, response.reactions);
      } catch (caught) {
        console.warn("failed to change reaction", toApiErrorResponse(caught).code);
      }
    },
    [channelId, applyReactions],
  );

  const react = useCallback(
    async (message: IMessage, reaction: { emoji: string } | { customEmojiId: number }) => {
      // picking one you've already used takes it back off, as tapping its chip does
      const existing = message.reactions?.find((entry) =>
        "emoji" in reaction ? entry.emoji === reaction.emoji : entry.customEmoji?.id === reaction.customEmojiId,
      );
      if (existing?.me) return toggleReaction(message, existing);
      try {
        const response = await api.message.addReaction(channelId, message.id, reaction);
        applyReactions(message.id, response.reactions);
      } catch (caught) {
        console.warn("failed to add reaction", toApiErrorResponse(caught).code);
      }
    },
    [channelId, toggleReaction, applyReactions],
  );

  const setPinned = useCallback(
    async (message: IMessage, pinned: boolean): Promise<string | null> => {
      try {
        if (pinned) await api.message.pinMessage(channelId, message.id);
        else await api.message.unpinMessage(channelId, message.id);
        setPinnedIds((previous) => {
          const next = new Set(previous);
          if (pinned) next.add(message.id);
          else next.delete(message.id);
          return next;
        });
        return null;
      } catch (caught) {
        return toApiErrorResponse(caught).message ?? (pinned ? "Couldn't pin that." : "Couldn't unpin that.");
      }
    },
    [channelId],
  );

  return {
    messages,
    getMessages,
    loading,
    loadingOlder,
    hasOlder,
    error,
    typing,
    pinnedIds,
    slowModeUntil,
    loadOlder,
    loadLatest,
    reload,
    send,
    edit,
    remove,
    discardFailed,
    resendQueued,
    discardQueued,
    toggleReaction,
    react,
    setPinned,
    notifyTyping,
    stopTyping,
  };
}
