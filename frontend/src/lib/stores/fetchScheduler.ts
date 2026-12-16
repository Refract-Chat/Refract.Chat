/**
 * The one place stores ask for something to be read again. A store registers
 * each thing it reads (a resource, such as "unread" or "calendar"), and
 * anything that changes it - a socket event, another store - invalidates it
 * by name instead of fetching. See website/src/docs/internals/frontend/data-stores.md.
 *
 * Invalidations are coalesced: however many arrive for one resource and key
 * while it waits, it is read once, and one that arrives while it is being read
 * reads it once more afterwards. So a burst of events, or several events that
 * all touch the same data, costs one request per resource.
 *
 * Each store keeps its own guards on the answers (a newer read, or a sign-out,
 * drops an older one); this only decides when to ask.
 */

export const ALL = "all";

/**
 * Every resource a store registers, so a store can invalidate another's
 * without importing it.
 */
export const RESOURCES = {
  /** the server list, with every server's members (serverStore) */
  servers: "servers",
  /** one server's members, by server id (serverMemberStore) */
  serverMembers: "serverMembers",
  /** unread and mention counts for every channel (unreadStore) */
  unread: "unread",
  /** a server's calendar badge, by server id (calendarStore) */
  calendar: "calendar",
  /** this user's event invitations (calendarInvitationStore) */
  calendarInvitations: "calendarInvitations",
  /** who can view a channel, by channel id (channelMemberStore) */
  channelMembers: "channelMembers",
  /** who is in every call this user can see, after the socket was away (liveChannelStore) */
  liveCalls: "liveCalls",
} as const;
export type ResourceName = (typeof RESOURCES)[keyof typeof RESOURCES];
/** one entry of a resource: a server or channel id, or ALL for the whole of it */
export type FetchKey = number | typeof ALL;

/** coalesce invalidations over about a frame by default; a resource may wait longer */
const DEFAULT_DELAY_MS = 50;

interface Resource {
  load: (key: FetchKey) => Promise<unknown>;
  delay: number;
}

interface Entry {
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  /** invalidated while being read: read once more when it finishes */
  again: boolean;
}

const resources = new Map<string, Resource>();
const entries = new Map<string, Entry>();
/** bumped by clear(): a read under an older generation schedules nothing more */
let generation = 0;

const entryId = (name: string, key: FetchKey) => `${name}:${key}`;

async function run(name: string, key: FetchKey, entry: Entry, runGeneration: number) {
  entry.timer = null;
  const resource = resources.get(name);
  if (!resource || runGeneration !== generation) return;
  entry.running = true;
  try {
    await resource.load(key);
  } catch (error) {
    console.debug(`failed to read ${name} again:`, error);
  } finally {
    entry.running = false;
    if (runGeneration === generation) {
      if (entry.again) {
        entry.again = false;
        schedule(name, key, entry);
      } else if (entries.get(entryId(name, key)) === entry) {
        entries.delete(entryId(name, key));
      }
    }
  }
}

function schedule(name: string, key: FetchKey, entry: Entry) {
  const resource = resources.get(name);
  if (!resource) return;
  const runGeneration = generation;
  entry.timer = setTimeout(() => void run(name, key, entry, runGeneration), resource.delay);
}

export const fetchScheduler = {
  /** what reading a resource again means; registered once, when its store loads */
  register(name: ResourceName, load: (key: FetchKey) => Promise<unknown>, options: { delay?: number } = {}) {
    resources.set(name, { load, delay: options.delay ?? DEFAULT_DELAY_MS });
  },

  /** this has changed: read it again soon, once however often it is asked for */
  invalidate(name: ResourceName, key: FetchKey = ALL) {
    if (!resources.has(name)) return;
    const id = entryId(name, key);
    let entry = entries.get(id);
    if (!entry) {
      entry = { timer: null, running: false, again: false };
      entries.set(id, entry);
    }
    if (entry.running) entry.again = true;
    else if (entry.timer === null) schedule(name, key, entry);
  },

  /** whether a read of it is waiting or under way */
  isPending: (name: ResourceName, key: FetchKey = ALL) => entries.has(entryId(name, key)),

  /** a store cleared on its own: none of its reads waiting happen, nor any again after one under way */
  cancel(name: ResourceName) {
    entries.forEach((entry, id) => {
      if (!id.startsWith(`${name}:`)) return;
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.timer = null;
      entry.again = false;
      if (!entry.running) entries.delete(id);
    });
  },

  /** sign-out or account switch: nothing waiting is read, and nothing being read is read again */
  clear() {
    generation++;
    entries.forEach((entry) => {
      if (entry.timer !== null) clearTimeout(entry.timer);
    });
    entries.clear();
  },
};
