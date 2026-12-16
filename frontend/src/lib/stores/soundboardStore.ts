import {
  api,
  SocketEventType,
  toApiErrorResponse,
  type ISoundboardSound,
  type ISoundboardCategory,
  type ISoundboardUpdatedEvent,
} from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";

/**
 * Each server's soundboard sounds, one list per server for everything that
 * needs them: the popover, the server menu and settings show them, and the
 * call's soundboard and entrance bridges look up a clip's sound in them.
 *
 * Every change to a server's sounds arrives over the socket with the whole new
 * list, so a list once fetched stays current without asking again. It is
 * fetched when first needed, again after the socket was away, and on demand
 * after this user changes the sounds themselves.
 */
export interface SoundboardEntry {
  /** null until the first answer */
  sounds: ISoundboardSound[] | null;
  /** in the server's order */
  categories: ISoundboardCategory[];
  /** where Uncategorized sits among the categories; undefined: last */
  uncategorizedPosition?: number;
  error: string | null;
  loading: boolean;
  /** may have missed a change: whatever shows it should load it again */
  stale: boolean;
}

const entries = createKeyedStore<number, SoundboardEntry>();
const inFlight = new Map<number, Promise<void>>();
/** the newest request or update per server; an answer from before it is dropped */
const revisions = new Map<number, number>();

const nextRevision = (serverId: number) => {
  const revision = (revisions.get(serverId) ?? 0) + 1;
  revisions.set(serverId, revision);
  return revision;
};

/** whether a server's list should be fetched (again) before it is trusted */
function needsLoad(entry: SoundboardEntry | undefined): boolean {
  return !entry || entry.stale;
}

/**
 * Fetch a server's list. A request already out is shared, unless the list may
 * have changed since it was sent: then this one replaces it.
 */
function load(serverId: number): Promise<void> {
  const previous = entries.get(serverId);
  const pending = inFlight.get(serverId);
  if (pending && previous && !previous.stale) return pending;

  const revision = nextRevision(serverId);
  entries.set(serverId, {
    sounds: previous?.sounds ?? null,
    categories: previous?.categories ?? [],
    uncategorizedPosition: previous?.uncategorizedPosition,
    error: null,
    loading: true,
    stale: false,
  });

  const requestGeneration = entries.generation;
  const current = () => requestGeneration === entries.generation && revisions.get(serverId) === revision;
  const request = api.soundboard
    .list(serverId)
    .then(
      ({ sounds, categories = [], uncategorizedPosition }) => {
        if (!current()) return;
        entries.set(serverId, {
          sounds,
          categories,
          uncategorizedPosition,
          error: null,
          loading: false,
          stale: entries.get(serverId)?.stale ?? false,
        });
      },
      (error) => {
        if (!current()) return;
        const entry = entries.get(serverId);
        entries.set(serverId, {
          sounds: entry?.sounds ?? null,
          categories: entry?.categories ?? [],
          uncategorizedPosition: entry?.uncategorizedPosition,
          error: toApiErrorResponse(error).message || "Sounds could not be loaded.",
          loading: false,
          stale: entry?.stale ?? false,
        });
      },
    )
    .finally(() => {
      if (inFlight.get(serverId) === request) inFlight.delete(serverId);
    });

  inFlight.set(serverId, request);
  return request;
}

/** fetch again now, after this user changed the sounds: an answer already on its way may predate the change */
function reload(serverId: number): Promise<void> {
  let request!: Promise<void>;
  entries.batch(() => {
    const entry = entries.get(serverId);
    if (entry) entries.set(serverId, { ...entry, stale: true });
    request = load(serverId);
  });
  return request;
}

/** the whole list as the server now has it, newer than any answer still on its way */
function replace(
  serverId: number,
  sounds: ISoundboardSound[],
  categories: ISoundboardCategory[] = [],
  uncategorizedPosition?: number,
) {
  nextRevision(serverId);
  entries.set(serverId, { sounds, categories, uncategorizedPosition, error: null, loading: false, stale: false });
}

/**
 * Show a change this user just asked for before the server confirms it. The
 * server's next list replaces it; if the request fails, `reload` puts it back.
 */
function arrange(
  serverId: number,
  changes: Partial<Pick<SoundboardEntry, "sounds" | "categories" | "uncategorizedPosition">>,
) {
  const entry = entries.get(serverId);
  if (!entry) return;
  nextRevision(serverId);
  entries.set(serverId, { ...entry, ...changes });
}

function invalidateAll() {
  entries.batch(() => {
    for (const serverId of entries.keys()) {
      const entry = entries.get(serverId)!;
      if (!entry.stale) entries.set(serverId, { ...entry, stale: true });
    }
  });
}

/**
 * A server's sounds, to play one: the list held while it is current, else
 * fetched. Rejects when there is none to be had, as the request itself would.
 */
async function soundsFor(serverId: number): Promise<ISoundboardSound[]> {
  const entry = entries.get(serverId);
  if (entry?.sounds && !entry.stale && !entry.error) return entry.sounds;
  await load(serverId);
  const loaded = entries.get(serverId);
  if (loaded?.sounds && !loaded.error) return loaded.sounds;
  throw new Error(loaded?.error ?? "Sounds could not be loaded.");
}

function events({ userId }: StoreSession) {
  return {
    // each change comes with the whole list
    [SocketEventType.SOUNDBOARD_UPDATED]: (data: ISoundboardUpdatedEvent) => {
      const serverId = Number(data?.serverId);
      if (userId === null || !serverId || !Array.isArray(data?.sounds)) return;
      replace(serverId, data.sounds, data.categories, data.uncategorizedPosition);
    },
    // changes made while the socket was away never arrived
    connect: invalidateAll,
  };
}

export const soundboardStore = {
  subscribe: entries.subscribe,
  get: entries.get,
  needsLoad,
  load,
  reload,
  arrange,
  sounds: soundsFor,
  events,

  /** on sign-out or account switch */
  clear() {
    entries.clear();
    inFlight.clear();
    revisions.clear();
  },
};
