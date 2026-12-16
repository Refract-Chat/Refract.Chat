import {
  api,
  SocketEventType,
  type ChannelPrivateVisibilityChangedEvent,
  type IChannel,
  type IUserFull,
  type IUserProfileUpdatedEvent,
} from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { userStore } from "./userStore.ts";

/**
 * This user's direct messages and group conversations, as one list: who is
 * in each, when it was last written in, whether they hid it, and whether a
 * block closes it for writing. Read on startup (DataBootstrap); the socket
 * brings new conversations, people joining and leaving, hiding on another
 * device, blocks and new messages.
 *
 * Each conversation's members carry a copy of the person, which titles and
 * avatars are drawn from; every list read adds them to lib/stores/userStore,
 * and a change to someone's name or picture redraws the copies here. Their
 * status is never taken from a copy.
 *
 * Which conversation is open is lib/stores/selectionStore's: `onLeave` tells
 * DataBootstrap when this user left one, to close it if it was open.
 */
interface State {
  channels: readonly IChannel[];
  /** the startup read is on its way */
  loading: boolean;
}

export const NO_CONVERSATIONS: readonly IChannel[] = [];
const NO_IDS: readonly number[] = [];
const ALL = "all";
const INITIAL: State = { channels: NO_CONVERSATIONS, loading: false };

const state = createKeyedStore<typeof ALL, State>((a, b) => a.channels === b.channels && a.loading === b.loading);
let sessionUserId: number | null = null;

type LeaveListener = (channelId: number) => void;
let leaveListener: LeaveListener | null = null;

const current = () => state.get(ALL) ?? INITIAL;
const all = () => current().channels;
const get = (channelId: number): IChannel | undefined => all().find((channel) => channel.id === channelId);

// the ids alone, the same array until a conversation joins or leaves the list:
// a new message in one moves its activity on, not which there are
let idsOf: { channels: readonly IChannel[]; ids: readonly number[] } = { channels: NO_CONVERSATIONS, ids: NO_IDS };
function ids(): readonly number[] {
  const channels = all();
  if (idsOf.channels === channels) return idsOf.ids;
  const next = channels.map((channel) => channel.id);
  const same = next.length === idsOf.ids.length && next.every((id, index) => id === idsOf.ids[index]);
  idsOf = { channels, ids: same ? idsOf.ids : next.length > 0 ? next : NO_IDS };
  return idsOf.ids;
}

/** the people conversations bring with them, for lib/stores/userStore */
const usersIn = (channels: readonly IChannel[]) =>
  channels.flatMap((channel) => (channel.members ?? []).map((member) => member.user));

function change(update: (channels: readonly IChannel[]) => readonly IChannel[]) {
  const held = current();
  const next = update(held.channels);
  if (next !== held.channels) state.set(ALL, { ...held, channels: next.length > 0 ? next : NO_CONVERSATIONS });
}

/** one conversation, changed; the list keeps its order */
function update(channelId: number, edit: (channel: IChannel) => IChannel) {
  change((channels) => {
    let changed = false;
    const next = channels.map((channel) => {
      if (channel.id !== channelId) return channel;
      const edited = edit(channel);
      if (edited !== channel) changed = true;
      return edited;
    });
    return changed ? next : channels;
  });
}

/** a conversation this user is now in, or one whose members changed: it keeps what the list knew of it */
function add(channel: IChannel) {
  if (Array.isArray(channel.members)) userStore.add(usersIn([channel]));
  change((channels) =>
    channels.some((item) => item.id === channel.id)
      ? channels.map((item) =>
          item.id === channel.id && channel.members ? { ...item, name: channel.name, members: channel.members } : item,
        )
      : [...channels, channel],
  );
}

/** this user is no longer in it */
function remove(channelId: number) {
  if (get(channelId)) change((channels) => channels.filter((channel) => channel.id !== channelId));
  leaveListener?.(channelId);
}

/** read the list; throws when the request fails */
async function load(): Promise<void> {
  const requestGeneration = state.generation;
  const since = userStore.mark();
  state.set(ALL, { ...current(), loading: true });
  try {
    const res = await api.channel.getPrivateChannels();
    if (requestGeneration !== state.generation) return;
    const channels = res.channels as unknown as IChannel[];
    userStore.add(usersIn(channels), since);
    state.set(ALL, { channels: channels.length > 0 ? channels : NO_CONVERSATIONS, loading: false });
  } catch (error) {
    if (requestGeneration === state.generation) state.set(ALL, { ...current(), loading: false });
    throw error;
  }
}

/**
 * Whether each one-to-one conversation is open to this user, read again after a
 * friendship or a block changes, since the other person's "Who can message me"
 * is theirs alone to know. Only that changes here.
 */
async function refreshRefusals(): Promise<void> {
  const requestGeneration = state.generation;
  const res = await api.channel.getPrivateChannels();
  if (requestGeneration !== state.generation) return;
  const refusals = new Map((res.channels as unknown as IChannel[]).map((c) => [c.id, c.messagingRefusal ?? null]));
  change((channels) => {
    let changed = false;
    const next = channels.map((channel) => {
      const refusal = refusals.get(channel.id);
      if (refusal === undefined || refusal === (channel.messagingRefusal ?? null)) return channel;
      changed = true;
      return { ...channel, messagingRefusal: refusal };
    });
    return changed ? next : channels;
  });
}

const refreshRefusalsQuietly = () => void refreshRefusals().catch(() => undefined);

/** names and pictures in the members' copies of a person; never their status */
function redrawPerson(userId: number, updates: Partial<IUserFull>) {
  change((channels) => {
    let changed = false;
    const next = channels.map((channel) => {
      if (!channel.members?.some((member) => member.user?.id === userId)) return channel;
      changed = true;
      return {
        ...channel,
        members: channel.members.map((member) =>
          member.user?.id === userId ? { ...member, user: { ...member.user, ...updates } } : member,
        ),
      };
    });
    return changed ? next : channels;
  });
}

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  return {
    // a new conversation, or one people were added to - broadcast to all its members
    [SocketEventType.CHANNEL_PRIVATE_CREATED]: (data: { channel?: IChannel }) => {
      if (data?.channel?.id) add(data.channel);
    },
    // someone left a group conversation, or was taken out of it - perhaps this user
    [SocketEventType.CHANNEL_MEMBER_LEFT]: (data: { channelId?: number; userId?: number }) => {
      const channelId = Number(data?.channelId);
      const leftId = Number(data?.userId);
      if (!channelId || !leftId) return;
      if (leftId === sessionUserId) {
        remove(channelId);
        return;
      }
      update(channelId, (channel) =>
        channel.members
          ? { ...channel, members: channel.members.filter((member) => member.userId !== leftId) }
          : channel,
      );
    },
    // this user hid or showed a direct message, here or on another of their devices
    [SocketEventType.CHANNEL_PRIVATE_VISIBILITY_CHANGED]: (data: ChannelPrivateVisibilityChangedEvent) => {
      const channelId = Number(data?.channelId);
      if (!channelId) return;
      update(channelId, (channel) => ({
        ...channel,
        hiddenAt: data.hiddenAt ?? null,
        clearedAt: data.clearedAt ?? null,
      }));
    },
    // a block between this user and someone else was added or lifted. `userId`
    // is the other person; `blocked` is whether any block now stands between them
    [SocketEventType.USER_BLOCK_CHANGED]: (data: { userId?: number; blocked?: boolean }) => {
      const otherUserId = Number(data?.userId);
      if (!Number.isFinite(otherUserId) || !otherUserId) return;
      // lifted: the block took the place of any friendship, so whether they can
      // message each other now is the server's to say
      if (!data?.blocked) return refreshRefusalsQuietly();
      change((channels) => {
        let changed = false;
        const next = channels.map((channel) => {
          const others = (channel.members ?? []).filter((member) => member.userId !== sessionUserId);
          // only a one-to-one conversation with that person is affected
          const isThatConversation = others.length === 1 && others[0].userId === otherUserId;
          if (!isThatConversation || channel.messagingRefusal === "messaging_blocked") return channel;
          changed = true;
          return { ...channel, messagingRefusal: "messaging_blocked" as const };
        });
        return changed ? next : channels;
      });
    },
    // a friendship began or ended, which opens or may close a one-to-one conversation
    [SocketEventType.FRIEND_ACCEPT]: refreshRefusalsQuietly,
    [SocketEventType.FRIEND_REMOVE]: refreshRefusalsQuietly,
    // Keep recent conversations ordered after navigating away from the view
    // which received the message. Late socket delivery never moves a chat back.
    [SocketEventType.CHANNEL_MESSAGE_ADDED]: (data: {
      message?: { channelId?: number; createdAt?: number | string };
    }) => {
      const channelId = Number(data?.message?.channelId);
      if (!channelId || !get(channelId)) return;
      const createdAt = data?.message?.createdAt;
      const activityAt = typeof createdAt === "number" ? createdAt : Date.parse(createdAt ?? "");
      update(channelId, (channel) => {
        // a new message brings a hidden conversation back to the list, as it does on the server
        const shown = channel.hiddenAt ? { ...channel, hiddenAt: null } : channel;
        if (!Number.isFinite(activityAt) || activityAt <= (Date.parse(channel.lastMessageAt ?? "") || 0)) return shown;
        return { ...shown, lastMessageAt: new Date(activityAt).toISOString() };
      });
    },
    // People's records follow these in lib/stores/userStore; here they redraw the members' copies
    [SocketEventType.USER_UPDATE]: (data: { user?: IUserFull }) => {
      const user = data?.user;
      if (!user?.id) return;
      redrawPerson(user.id, { username: user.username, icon: user.icon, banner: user.banner });
    },
    [SocketEventType.USER_PROFILE_UPDATED]: (data: IUserProfileUpdatedEvent) => {
      const user = data?.user;
      if (!user?.id || user.id !== data.userId) return;
      redrawPerson(user.id, {
        username: user.username,
        displayName: user.displayName ?? null,
        avatarShape: user.avatarShape ?? null,
        ...(user.turbo !== undefined ? { turbo: user.turbo } : {}),
        icon: user.icon,
        banner: user.banner,
        updatedAt: user.updatedAt,
      });
    },
  };
}

export const conversationStore = {
  subscribe: state.subscribe,
  /** every conversation, the same array until one of them changes */
  all,
  /** every conversation's id, the same array until one joins or leaves the list */
  ids,
  get,
  /** whether the startup read is on its way */
  isLoading: () => current().loading,
  /** the signed-in user, whom conversations are looked up for */
  selfId: () => sessionUserId,
  load,
  add,
  update,
  remove,

  onLeave(listener: LeaveListener): () => void {
    leaveListener = listener;
    return () => {
      if (leaveListener === listener) leaveListener = null;
    };
  },
  events,

  /** on sign-out or account switch, or when the startup load fails */
  clear() {
    state.clear();
  },
};
