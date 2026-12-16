import { api, SocketEventType, type IServer } from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { fetchScheduler, RESOURCES } from "./fetchScheduler.ts";
import { serverMemberStore } from "./serverMemberStore.ts";
import { userStore } from "./userStore.ts";

/**
 * The servers this user is in, in the order the server list gives them: name,
 * pictures, owner and settings. Their members are
 * lib/stores/serverMemberStore's and their roles lib/stores/roleStore's, so a
 * member joining or a nickname changing renders only what shows those.
 *
 * The list is read on startup (DataBootstrap) and again only when a server
 * joins it: on joining one, or when one hidden by permissions shows again
 * (lib/stores/channelStore, which owns access changes). Each read brings every
 * server's members too, so nothing else reads it. A server leaving the list,
 * by leaving or deleting it or losing sight of it, is told to DataBootstrap
 * through `onLeave`, which steps out of it if it was open.
 */
export type ServerRecord = Omit<IServer, "members">;

export const NO_SERVERS: readonly ServerRecord[] = [];
const ALL = "all";

const servers = createKeyedStore<typeof ALL, readonly ServerRecord[]>();
let sessionUserId: number | null = null;
/** a newer read of the list, or a server leaving it, drops an older read's answer */
let requestVersion = 0;

/**
 * Which server is open is lib/stores/selectionStore's; DataBootstrap listens
 * here to step out of a server that left the list.
 */
type LeaveListener = (serverId: number) => void;
let leaveListener: LeaveListener | null = null;

const all = () => servers.get(ALL) ?? NO_SERVERS;

function recordOf(server: IServer | ServerRecord): ServerRecord {
  const { members: _members, ...record } = server as IServer;
  return record;
}

const sameRecord = (a: ServerRecord, b: ServerRecord) => JSON.stringify(a) === JSON.stringify(b);

/** the list as given; a server whose record did not change keeps its object, so readers of it do not render */
function setList(next: readonly ServerRecord[]) {
  const previous = all();
  const held = new Map(previous.map((server) => [server.id, server]));
  const merged = next.map((server) => {
    const kept = held.get(server.id);
    return kept && sameRecord(kept, server) ? kept : server;
  });
  const unchanged = merged.length === previous.length && merged.every((server, index) => server === previous[index]);
  if (!unchanged) servers.set(ALL, merged.length > 0 ? merged : NO_SERVERS);

  const listed = new Set(merged.map((server) => server.id));
  previous.forEach((server) => {
    if (!listed.has(server.id)) leaveListener?.(server.id);
  });
}

function update(serverId: number, change: (server: ServerRecord) => ServerRecord) {
  const list = all();
  const index = list.findIndex((server) => server.id === serverId);
  if (index === -1) return;
  const next = change(list[index]);
  if (next === list[index] || sameRecord(next, list[index])) return;
  servers.set(
    ALL,
    list.map((server, at) => (at === index ? next : server)),
  );
}

/**
 * Read the list, with every server's members, and resolve to it; null when a
 * newer read or a sign-out overtook this one. Throws when the request fails.
 */
async function load(): Promise<readonly ServerRecord[] | null> {
  const version = ++requestVersion;
  const requestGeneration = servers.generation;
  const since = userStore.mark();
  const res = await api.server.getUserServers();
  if (version !== requestVersion || requestGeneration !== servers.generation) return null;
  const list = res.servers as unknown as IServer[];
  serverMemberStore.replaceAll(list, since);
  setList(list.map(recordOf));
  return all();
}

/** read the list again; a failure leaves it as it was */
async function refresh(): Promise<void> {
  try {
    await load();
  } catch (error) {
    console.debug("failed to refresh servers:", error);
  }
}

// read again when the list may have grown (lib/stores/fetchScheduler)
fetchScheduler.register(RESOURCES.servers, refresh);

/** a server this user is no longer in, without waiting for a read of the list */
function forget(serverId: number) {
  // a read still in flight - one a transfer just set off, say - was answered
  // while this user was in it, and would put it back
  requestVersion++;
  serverMemberStore.remove(serverId);
  const list = all();
  if (!list.some((server) => server.id === serverId)) return;
  setList(list.filter((server) => server.id !== serverId));
}

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  return {
    // this user was added to a server. The list is read again rather than the
    // server in the event used: it comes back with the members, roles and
    // permissions this user sees
    [SocketEventType.SERVER_JOINED]: () => {
      void refresh();
    },
    // someone else joined a server this user is in: that server's members are
    // read again, with their roles (the event's own copy has none)
    [SocketEventType.SERVER_MEMBER_JOINED]: (data: {
      serverId?: number;
      user?: { id?: number };
      member?: { userId?: number };
    }) => {
      const joinedId = Number(data?.user?.id ?? data?.member?.userId);
      if (joinedId && joinedId === sessionUserId) return; // SERVER_JOINED covers it
      const serverId = Number(data?.serverId);
      if (serverId) void serverMemberStore.load(serverId);
      else void refresh();
    },
    // this user left a server, or was kicked or banned from it: it leaves
    // their list now rather than on the next read. Others leaving are
    // lib/stores/serverMemberStore's
    [SocketEventType.SERVER_MEMBER_LEFT]: (data: { serverId?: number; userId?: number }) => {
      const serverId = Number(data?.serverId);
      const leftId = Number(data?.userId);
      if (serverId && leftId && leftId === sessionUserId) forget(serverId);
    },
    // the owner deleted a server this user was in
    [SocketEventType.SERVER_DELETED]: (data: { serverId?: number }) => {
      const serverId = Number(data?.serverId);
      if (serverId) forget(serverId);
    },
    // a server's details changed, or its owner. Members and roles have their
    // own events, which a change of owner sends too
    [SocketEventType.SERVER_UPDATED]: (data: { server?: Partial<IServer> }) => {
      const updated = data?.server;
      if (!updated?.id) return;
      update(updated.id, (server) => ({
        ...server,
        name: updated.name ?? server.name,
        description: updated.description === undefined ? server.description : updated.description,
        color: updated.color === undefined ? server.color : updated.color,
        icon: updated.icon === undefined ? server.icon : updated.icon,
        banner: updated.banner === undefined ? server.banner : updated.banner,
        config: updated.config === undefined ? server.config : updated.config,
        createdBy: updated.createdBy ?? server.createdBy,
      }));
    },
  };
}

export const serverStore = {
  subscribe: servers.subscribe,
  /** every server, the same array until one of them changes */
  all,
  get: (serverId: number): ServerRecord | undefined => all().find((server) => server.id === serverId),
  load,
  refresh,
  forget,
  /** details this user just saved; SERVER_UPDATED brings the same to everyone else */
  update: (serverId: number, changes: Partial<ServerRecord>) =>
    update(serverId, (server) => ({ ...server, ...changes })),

  onLeave(listener: LeaveListener): () => void {
    leaveListener = listener;
    return () => {
      if (leaveListener === listener) leaveListener = null;
    };
  },
  events,

  /** on sign-out or account switch, or when the startup load fails */
  clear() {
    servers.clear();
    requestVersion++;
  },
};
