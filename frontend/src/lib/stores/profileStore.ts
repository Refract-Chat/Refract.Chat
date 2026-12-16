import {
  api,
  SocketEventType,
  toApiErrorResponse,
  type IBadgeUpdatedEvent,
  type IUserBadgesChangedEvent,
  type IUserProfile,
  type IUserProfileUpdatedEvent,
} from "@refract-chat/sdk";

import type { Person } from "../conversationActions.ts";
import { createKeyedStore } from "./dataStore.ts";
import { userStore } from "./userStore.ts";

/**
 * Full profiles (bio, CSS, badges, mutuals), fetched when a profile is opened.
 *
 * Kept apart from the people in userStore: nothing else needs them, and they change on their
 * own schedule. Socket events mark entries stale, and whatever is showing one
 * fetches it again; an open profile keeps showing the old copy until the new
 * one arrives. Signing out, or in as someone else, empties it: mutual servers
 * and friends are answers for one viewer.
 */
export interface ProfileEntry {
  profile: IUserProfile | null;
  error: string | null;
  loading: boolean;
  stale: boolean;
  fetchedAt: number;
}

/** a cached profile older than this is fetched again the next time it is shown */
const MAX_AGE_MS = 5 * 60 * 1000;

const entries = createKeyedStore<number, ProfileEntry>();
const inFlight = new Map<number, Promise<void>>();
/** changed while a fetch was already under way, so that fetch's answer is out of date */
const invalidatedInFlight = new Set<number>();

/** whether an entry should be fetched (again) before it is trusted */
function needsLoad(entry: ProfileEntry | undefined): boolean {
  if (!entry) return true;
  if (entry.loading) return false;
  return entry.stale || Date.now() - entry.fetchedAt > MAX_AGE_MS;
}

/** fetched by GUID, as the API names people, and held under their local id */
function load({ id: userId, guid }: Person): Promise<void> {
  const pending = inFlight.get(userId);
  if (pending) return pending;

  const previous = entries.get(userId);
  entries.set(userId, {
    profile: previous?.profile ?? null,
    error: null,
    loading: true,
    stale: false,
    fetchedAt: previous?.fetchedAt ?? 0,
  });

  const requestGeneration = entries.generation;
  const since = userStore.mark();
  const request = api.user
    .getProfile(guid)
    .then(({ profile }) => {
      if (requestGeneration !== entries.generation) return;
      // its record is at least as new as the one held; its status only when this viewer may see it
      userStore.add([profile?.user], since);
      const stale = invalidatedInFlight.delete(userId);
      entries.set(userId, { profile, error: null, loading: false, stale, fetchedAt: Date.now() });
    })
    .catch((error) => {
      if (requestGeneration !== entries.generation) return;
      entries.set(userId, {
        profile: previous?.profile ?? null,
        error: toApiErrorResponse(error).message || "This profile could not be loaded.",
        loading: false,
        stale: invalidatedInFlight.delete(userId),
        fetchedAt: Date.now(),
      });
    })
    .finally(() => {
      if (inFlight.get(userId) === request) inFlight.delete(userId);
    });

  inFlight.set(userId, request);
  return request;
}

/** this profile changed; anything showing it fetches it again */
function invalidate(userId: number) {
  // a fetch under way may have been answered before the change
  if (inFlight.has(userId)) invalidatedInFlight.add(userId);
  const entry = entries.get(userId);
  if (entry) entries.set(userId, { ...entry, stale: true });
}

/** a badge changed and could be on anyone's profile */
function invalidateAll() {
  for (const userId of inFlight.keys()) invalidatedInFlight.add(userId);
  entries.batch(() => {
    for (const userId of entries.keys()) entries.set(userId, { ...entries.get(userId)!, stale: true });
  });
}

/**
 * A badge given, taken away or hidden marks its holder's profile stale, and a
 * badge redrawn or deleted marks every profile stale, since any of them might
 * show it. A public profile change marks the owner's. Names and pictures in
 * user records follow the same change in lib/stores/userStore.
 */
function events() {
  return {
    [SocketEventType.USER_BADGES_CHANGED]: (data: IUserBadgesChangedEvent) => {
      if (data?.userId) invalidate(data.userId);
    },
    [SocketEventType.BADGE_UPDATED]: (_data: IBadgeUpdatedEvent) => invalidateAll(),
    [SocketEventType.USER_PROFILE_UPDATED]: (data: IUserProfileUpdatedEvent) => {
      if (data?.user?.id && data.user.id === data.userId) invalidate(data.userId);
    },
  };
}

export const profileStore = {
  subscribe: entries.subscribe,
  get: entries.get,
  needsLoad,
  load,
  invalidate,
  invalidateAll,
  events,

  /** on sign-out or account switch: nothing cached belongs to the next session */
  clear() {
    entries.clear();
    inFlight.clear();
    invalidatedInFlight.clear();
  },
};
