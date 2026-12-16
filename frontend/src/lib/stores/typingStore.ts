import { createTypingTracker, SocketEventType, type IChannelTypingUser } from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";

/**
 * Who is typing in each channel, kept out of the data context: in a busy
 * channel it changes every few seconds, and only the line above the composer
 * shows it. Each channel's expiry runs in the SDK's typing tracker, as on
 * mobile.
 */
export const NO_TYPISTS: readonly number[] = [];

const sameIds = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

const typing = createKeyedStore<number, readonly number[]>(sameIds);
const details = createKeyedStore<number, readonly IChannelTypingUser[]>(
  (a, b) =>
    a.length === b.length &&
    a.every((user, index) => user.userId === b[index].userId && user.username === b[index].username),
);
const NO_TYPING_USERS: readonly IChannelTypingUser[] = [];
const trackers = new Map<number, ReturnType<typeof createTypingTracker>>();

function publish(channelId: number, users: IChannelTypingUser[]) {
  if (users.length) details.set(channelId, users);
  else details.delete(channelId);
  if (users.length > 0) {
    typing.set(
      channelId,
      users.map((user) => user.userId),
    );
    return;
  }
  typing.delete(channelId);
  // nobody is left with a timer running; the next typist starts a fresh tracker
  trackers.delete(channelId);
}

function trackerFor(channelId: number) {
  let tracker = trackers.get(channelId);
  if (!tracker) {
    const created = createTypingTracker((users) => {
      if (trackers.get(channelId) === created) publish(channelId, users);
    });
    trackers.set(channelId, created);
    tracker = created;
  }
  return tracker;
}

/** the channel's whole list of typists, as the server sent it */
function replace(channelId: number, users: IChannelTypingUser[], serverNow?: number) {
  if (users.length === 0 && !trackers.has(channelId)) return;
  trackerFor(channelId).replace(users, serverNow);
}

/** their message arrived: they have stopped typing it */
function remove(channelId: number, userId: number) {
  trackers.get(channelId)?.remove(userId);
}

function clear() {
  trackers.forEach((tracker) => tracker.dispose());
  trackers.clear();
  typing.clear();
  details.clear();
}

function events({ userId }: StoreSession) {
  return {
    // everyone typing in a channel, less this user, whose own typing is only sent
    [SocketEventType.CHANNEL_TYPING]: (data: {
      channelId?: number;
      typing?: IChannelTypingUser[];
      timestamp?: number;
    }) => {
      const channelId = Number(data?.channelId);
      if (!channelId) return;
      const typists = (Array.isArray(data.typing) ? data.typing : []).filter(
        (entry) => Number.isFinite(entry?.userId) && entry.userId !== userId,
      );
      replace(channelId, typists, typeof data.timestamp === "number" ? data.timestamp : undefined);
    },
    [SocketEventType.CHANNEL_MESSAGE_ADDED]: (data: { message?: { channelId?: number; createdBy?: number } }) => {
      const channelId = Number(data?.message?.channelId);
      const authorId = Number(data?.message?.createdBy);
      if (channelId && authorId) remove(channelId, authorId);
    },
  };
}

export const typingStore = {
  subscribe: typing.subscribe,
  /** the ids of the people typing in a channel, never including this user */
  get: (channelId: number): readonly number[] => typing.get(channelId) ?? NO_TYPISTS,
  replace,
  remove,
  events,
  /** on sign-out or account switch */
  clear,
};

/** Names arrive with live typing, sometimes before a federated member's profile. */
export const typingDetailsStore = {
  subscribe: details.subscribe,
  get: (channelId: number): readonly IChannelTypingUser[] => details.get(channelId) ?? NO_TYPING_USERS,
};
