import { api, SocketEventType, type IUserFull } from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";
import { ALL, fetchScheduler, RESOURCES } from "./fetchScheduler.ts";
import { userStore } from "./userStore.ts";

/**
 * The users the server says can view a channel, per channel.
 *
 * Shared by the open channel and the split view's second pane, so both read
 * one copy and one request. A refresh keeps showing the list it replaces:
 * only a channel never loaded starts empty, and a failed load (access may
 * have been revoked) empties it. Socket events mark entries stale, and
 * whatever is showing one fetches it again; a load started after a change
 * replaces one still answering from before it. A channel shown again is
 * checked again too, since not every change sends an event, while the list
 * it had stays on screen.
 */
export interface ChannelMembersEntry {
  members: IUserFull[];
  /** answered at least once; until then there is nothing to show */
  loaded: boolean;
  loading: boolean;
  /** changed since it was asked for: whatever shows it should load it again */
  stale: boolean;
}

const EMPTY_MEMBERS: IUserFull[] = [];
/** channels kept once nothing shows them; ones on screen are never dropped */
const MAX_ENTRIES = 30;

const entries = createKeyedStore<number, ChannelMembersEntry>();
const inFlight = new Map<number, Promise<void>>();
/** the newest request per channel; only its answer is kept */
const revisions = new Map<number, number>();
/** the server each channel belongs to, for changes that reach every channel in one */
const serverOf = new Map<number, number>();
/** how many views show each channel */
const retained = new Map<number, number>();
/**
 * People listed only while they are in the call: moved into a voice channel
 * they could not otherwise see. Their leaving changes the list; nobody else's does.
 */
const temporary = new Map<number, Set<number>>();

function set(channelId: number, entry: ChannelMembersEntry) {
  entries.batch(() => {
    entries.set(channelId, entry);
    const ids = entries.keys();
    let size = ids.length;
    for (const id of ids) {
      if (size <= MAX_ENTRIES) break;
      if (retained.has(id) || inFlight.has(id)) continue;
      entries.delete(id);
      serverOf.delete(id);
      temporary.delete(id);
      size--;
    }
  });
}

function invalidate(channelId: number) {
  const entry = entries.get(channelId);
  if (entry && !entry.stale) set(channelId, { ...entry, stale: true });
}

function invalidateServer(serverId: number) {
  for (const [channelId, owner] of serverOf) {
    if (owner === serverId) invalidate(channelId);
  }
}

function invalidateAll() {
  entries.batch(() => {
    for (const channelId of entries.keys()) invalidate(channelId);
  });
}

/** the same people with the same details: the list on screen can stay as it is */
function sameMembers(a: IUserFull[], b: IUserFull[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((user, index) => JSON.stringify(user) === JSON.stringify(b[index]));
}

/**
 * Fetch a channel's list. A request already out is shared, unless the list
 * changed after it was sent: then this one replaces it.
 */
function load(channelId: number): Promise<void> {
  const previous = entries.get(channelId);
  const pending = inFlight.get(channelId);
  if (pending && previous && !previous.stale) return pending;

  const revision = (revisions.get(channelId) ?? 0) + 1;
  revisions.set(channelId, revision);
  set(channelId, {
    members: previous?.members ?? EMPTY_MEMBERS,
    loaded: previous?.loaded ?? false,
    loading: true,
    stale: false,
  });

  const requestGeneration = entries.generation;
  const since = userStore.mark();
  const current = () => requestGeneration === entries.generation && revisions.get(channelId) === revision;
  const request = api.channel
    .getChannelMembers(channelId)
    .then(({ members }) => {
      if (!current()) return;
      // everyone listed joins the known users, so names and status resolve for them anywhere
      userStore.add(members, since);
      const entry = entries.get(channelId);
      const shown = entry?.members ?? EMPTY_MEMBERS;
      set(channelId, {
        members: sameMembers(shown, members) ? shown : members,
        loaded: true,
        loading: false,
        // changed while this was answered, and nothing has asked again yet
        stale: entry?.stale ?? false,
      });
    })
    .catch((error) => {
      if (!current()) return;
      // access may have been revoked: the list is not left showing
      set(channelId, {
        members: EMPTY_MEMBERS,
        loaded: true,
        loading: false,
        stale: entries.get(channelId)?.stale ?? false,
      });
      console.debug("failed to load channel members:", error);
    })
    .finally(() => {
      if (inFlight.get(channelId) === request) inFlight.delete(channelId);
    });

  inFlight.set(channelId, request);
  return request;
}

// a list on screen that went stale waits a moment, so a burst of changes is answered by one request
fetchScheduler.register(
  RESOURCES.channelMembers,
  async (channelId) => {
    // not awaited: a change during a slow answer must start a newer read now, which load() lets replace it
    if (channelId !== ALL && channelMemberStore.needsLoad(entries.get(channelId))) void load(channelId);
  },
  { delay: 200 },
);

/**
 * Someone joined the channel's call. Only a person missing from the list
 * changes it: they were let in for the call alone, by a move.
 */
function participantJoined(channelId: number, userId: number) {
  const entry = entries.get(channelId);
  if (!entry) return;
  if (entry.loaded && !entry.loading && entry.members.some((member) => member.id === userId)) return;
  const people = temporary.get(channelId) ?? new Set<number>();
  people.add(userId);
  temporary.set(channelId, people);
  invalidate(channelId);
}

/** someone left the call; it changes the list only if they were there for the call alone */
function participantLeft(channelId: number, userId: number) {
  const people = temporary.get(channelId);
  if (!people?.delete(userId)) return;
  if (people.size === 0) temporary.delete(channelId);
  invalidate(channelId);
}

/** the call ended, and with it every access given only for the call */
function roomFinished(channelId: number) {
  if (!temporary.has(channelId)) return;
  temporary.delete(channelId);
  invalidate(channelId);
}

interface MembershipChange {
  serverId?: number;
  channelId?: number;
  server?: { id?: number };
  channel?: { id?: number; serverId?: number };
  member?: { serverId?: number };
}

/**
 * A change to who belongs to a server, who holds which role, or this user's
 * access marks every list in that server stale, and a change to one channel
 * marks its own. A call's joins and leaves touch the list only for someone let
 * in for the call alone.
 */
function events() {
  const serverChanged = (event: MembershipChange) => {
    const serverId = Number(
      event?.serverId ?? event?.server?.id ?? event?.channel?.serverId ?? event?.member?.serverId,
    );
    if (serverId) invalidateServer(serverId);
  };
  const channelChanged = (event: MembershipChange) => {
    const channelId = Number(event?.channelId ?? event?.channel?.id);
    if (channelId) invalidate(channelId);
  };
  return {
    // events missed while away could have changed any list
    connect: invalidateAll,
    [SocketEventType.USER_PERMISSIONS_CHANGED]: serverChanged,
    [SocketEventType.SERVER_MEMBER_ROLES_UPDATED]: serverChanged,
    [SocketEventType.SERVER_MEMBER_JOINED]: serverChanged,
    [SocketEventType.SERVER_MEMBER_LEFT]: serverChanged,
    [SocketEventType.SERVER_CHANNELS_UPDATED]: serverChanged,
    [SocketEventType.CHANNEL_MEMBER_LEFT]: channelChanged,
    // sent with the whole conversation when someone is added to it
    [SocketEventType.CHANNEL_PRIVATE_CREATED]: channelChanged,
    [SocketEventType.CHANNEL_PARTICIPANT_JOINED]: (event: { channelId?: number; user?: { id?: number } }) => {
      const channelId = Number(event?.channelId);
      const joinedId = Number(event?.user?.id);
      if (channelId && joinedId) participantJoined(channelId, joinedId);
    },
    [SocketEventType.CHANNEL_PARTICIPANT_LEFT]: (event: { channelId?: number; userId?: number }) => {
      const channelId = Number(event?.channelId);
      const leftId = Number(event?.userId);
      if (channelId && leftId) participantLeft(channelId, leftId);
    },
    [SocketEventType.CHANNEL_ROOM_FINISHED]: (event: { channelId?: number }) => {
      const channelId = Number(event?.channelId);
      if (channelId) roomFinished(channelId);
    },
  };
}

export const channelMemberStore = {
  subscribe: entries.subscribe,
  get: entries.get,

  /** whether an entry should be fetched (again) before it is trusted */
  needsLoad(entry: ChannelMembersEntry | undefined): boolean {
    return !entry || entry.stale;
  },

  /**
   * A view shows this channel: its entry is kept while it does. Coming back
   * on screen, a list loaded earlier is checked again behind the copy shown.
   */
  retain(channelId: number): () => void {
    const count = retained.get(channelId) ?? 0;
    retained.set(channelId, count + 1);
    if (count === 0) invalidate(channelId);
    return () => {
      const remaining = (retained.get(channelId) ?? 1) - 1;
      if (remaining > 0) retained.set(channelId, remaining);
      else retained.delete(channelId);
    };
  },

  /** the server a channel belongs to, for changes that reach every channel in one */
  setServer(channelId: number, serverId: number) {
    serverOf.set(channelId, serverId);
  },

  load,
  /** who can view this channel may have changed; anything showing it fetches it again */
  invalidate,
  /** membership, roles or overrides changed somewhere in a server */
  invalidateServer,
  /** the socket was away and may have missed any change */
  invalidateAll,
  participantJoined,
  participantLeft,
  roomFinished,
  events,

  /** on sign-out or account switch: nothing cached belongs to the next session */
  clear() {
    fetchScheduler.cancel(RESOURCES.channelMembers);
    entries.clear();
    inFlight.clear();
    revisions.clear();
    serverOf.clear();
    temporary.clear();
  },
};
