import {
  SocketEventType,
  type IMobilePlatform,
  type IUserFull,
  type IUserOwn,
  type IUserProfileUpdatedEvent,
  type IUserSimple,
  type IUserStatus,
  type IUserStatusUpdate,
} from "@refract-chat/sdk";

import { mergeUserRecords, PROFILE_FIELDS } from "../userRecords.ts";
import { createKeyedStore } from "./dataStore.ts";

/**
 * Everyone this client knows of, by user id: who they are (names, pictures,
 * the instance they are from) and their status. Server member lists, friend
 * lists, conversations, channel member lists and profiles all add the people
 * they bring, and socket events keep them current, so a person is drawn the
 * same everywhere.
 *
 * Records and status are held apart: status changes all the time, names and
 * pictures rarely, and most places show only one of them. A status change
 * reaches only the readers of that person's status.
 *
 * What arrives can be older than what is held:
 * - A record's names and pictures come from whichever copy was updated last
 *   (`updatedAt`), so a list read again, or a profile change relayed late
 *   from another instance, cannot undo a newer one.
 * - A status from a live event wins over one in a list whose request was sent
 *   before it (`mark`), and an older status event is dropped (`timestamp`).
 *
 * People from other instances are local copies with local ids, their full
 * address as username and a GUID naming their home instance. Their status is
 * shared between instances only for accepted friends.
 */
export interface IUserPresence {
  activeStatus: IUserStatus;
  statusMessage: string | null;
  statusEmoji: string | null;
  mobilePlatform?: IMobilePlatform | null;
}

/** taken before a request: a status in its answer gives way to any live one since */
export interface UserMark {
  generation: number;
  seq: number;
}

type AnyUser = IUserSimple | IUserFull | IUserOwn;

const OFFLINE: IUserPresence = { activeStatus: "offline", statusMessage: null, statusEmoji: null };

/** compared to tell whether a record changed; pictures are objects, compared by content */
const PROFILE_KEYS = [...PROFILE_FIELDS, "guid", "instance", "isBot", "updatedAt"] as const;

function sameProfile(a: IUserSimple, b: IUserSimple) {
  return PROFILE_KEYS.every((key) =>
    key === "icon" || key === "banner"
      ? JSON.stringify(a[key] ?? null) === JSON.stringify(b[key] ?? null)
      : (a[key] ?? null) === (b[key] ?? null),
  );
}

const samePresence = (a: IUserPresence, b: IUserPresence) =>
  a.activeStatus === b.activeStatus &&
  a.statusMessage === b.statusMessage &&
  a.statusEmoji === b.statusEmoji &&
  (a.mobilePlatform ?? null) === (b.mobilePlatform ?? null);

const profiles = createKeyedStore<number, IUserSimple>(sameProfile);
const presence = createKeyedStore<number, IUserPresence>(samePresence);
/** voice identities and other instances name people by GUID */
const guids = new Map<string, number>();

/** counts live status changes; `mark` notes where it stood */
let seq = 0;
/** the count at each person's latest live status change */
const liveAt = new Map<number, number>();
/** the server's time of the latest status event taken for each person */
const statusAt = new Map<number, number>();

// bumped on every change, for the views that look people up by the list
let profileRevision = 0;
let presenceRevision = 0;
let everyone: readonly IUserSimple[] = [];
let everyoneAt = -1;
profiles.subscribe(() => profileRevision++);
presence.subscribe(() => presenceRevision++);

/** what is kept as their record: the person, not their status or account settings */
function profileOf(user: AnyUser): IUserSimple {
  const {
    activeStatus: _status,
    statusMessage: _message,
    statusEmoji: _emoji,
    mobilePlatform: _mobilePlatform,
    preferences: _preferences,
    authMethods: _methods,
    instanceRole: _role,
    searchVisibility: _searchVisibility,
    ...profile
  } = user as IUserSimple & Partial<IUserOwn>;
  return profile;
}

function presenceOf(user: AnyUser): IUserPresence | null {
  if (!("activeStatus" in user) || !user.activeStatus) return null;
  return {
    activeStatus: user.activeStatus,
    statusMessage: user.statusMessage ?? null,
    statusEmoji: user.statusEmoji ?? null,
    mobilePlatform: user.activeStatus === "offline" ? null : (user.mobilePlatform ?? null),
  };
}

function putProfile(user: AnyUser) {
  const held = profiles.get(user.id);
  const next = profileOf(held ? mergeUserRecords(held, user as Partial<IUserSimple>) : user);
  profiles.set(user.id, next);
  if (next.guid) guids.set(next.guid, next.id);
}

/** a status as it happened: lists answered from before it no longer replace it */
function setPresence(userId: number, next: IUserPresence) {
  liveAt.set(userId, ++seq);
  presence.set(userId, next);
}

function mark(): UserMark {
  return { generation: profiles.generation, seq };
}

/**
 * People as a list or answer brought them. With the `mark` taken before its
 * request, a status in it is kept only for those whose status has not changed
 * live since, and nothing is kept at all after a sign-out. Without one, as
 * for records that came in a live event, it is taken as current.
 */
function add(users: readonly (AnyUser | null | undefined)[], since?: UserMark) {
  if (since && since.generation !== profiles.generation) return;
  profiles.batch(() =>
    presence.batch(() => {
      for (const user of users) {
        if (!user || !Number.isFinite(user.id)) continue;
        putProfile(user);
        const status = presenceOf(user);
        if (status && (!since || (liveAt.get(user.id) ?? 0) <= since.seq)) presence.set(user.id, status);
      }
    }),
  );
}

function events() {
  return {
    // someone's status, already masked if they mask it from this user
    [SocketEventType.USER_STATUS]: (data: Partial<IUserStatusUpdate>) => {
      const userId = Number(data?.userId);
      if (!userId || !data?.activeStatus) return;
      const at = Number(data.timestamp);
      if (Number.isFinite(at)) {
        if (at < (statusAt.get(userId) ?? -Infinity)) return;
        statusAt.set(userId, at);
      }
      setPresence(userId, {
        activeStatus: data.activeStatus,
        statusMessage: data.statusMessage ?? null,
        statusEmoji: data.statusEmoji ?? null,
        mobilePlatform: data.activeStatus === "offline" ? null : (data.mobilePlatform ?? null),
      });
    },
    // a whole record: an administrator changed it, or it is this user's own
    [SocketEventType.USER_UPDATE]: (data: { user?: IUserFull }) => {
      const user = data?.user;
      if (!user?.id) return;
      profiles.batch(() =>
        presence.batch(() => {
          putProfile(user);
          const status = presenceOf(user);
          if (status) setPresence(user.id, status);
        }),
      );
    },
    // names and pictures, here or relayed from their home instance; never their status
    [SocketEventType.USER_PROFILE_UPDATED]: (data: IUserProfileUpdatedEvent) => {
      const user = data?.user;
      if (!user?.id || user.id !== data.userId) return;
      putProfile(user);
    },
    // a message carries its author, who may not be known here yet
    [SocketEventType.CHANNEL_MESSAGE_ADDED]: (data: { message?: { author?: IUserSimple | null } }) => {
      const author = data?.message?.author;
      if (!author?.id || profiles.has(author.id)) return;
      putProfile(author);
      // a message has no status for its author; until one arrives they show as offline
      if (!presence.has(author.id)) presence.set(author.id, OFFLINE);
    },
  };
}

export const userStore = {
  subscribe: profiles.subscribe,
  /** someone's record, without their status */
  get: (userId: number): IUserSimple | undefined => profiles.get(userId),
  has: (userId: number) => profiles.has(userId),
  /** the local id of whoever a GUID names, from this instance or another */
  byGuid: (guid: string): number | undefined => guids.get(guid),
  /** changes whenever anyone's record does */
  revision: () => profileRevision,
  /** every record held, the same array until one of them changes */
  all(): readonly IUserSimple[] {
    if (everyoneAt !== profileRevision) {
      everyone = profiles.keys().flatMap((userId) => profiles.get(userId) ?? []);
      everyoneAt = profileRevision;
    }
    return everyone;
  },

  /** status, read and followed apart from records */
  presence: {
    subscribe: presence.subscribe,
    get: (userId: number): IUserPresence | undefined => presence.get(userId),
    /** changes whenever anyone's status does */
    revision: () => presenceRevision,
  },

  mark,
  add,
  /** this user set their own status; the server has saved it */
  setPresence,
  events,

  /** on sign-out or account switch: who is known, and how, is for one viewer */
  clear() {
    profiles.clear();
    presence.clear();
    guids.clear();
    liveAt.clear();
    statusAt.clear();
  },
};
