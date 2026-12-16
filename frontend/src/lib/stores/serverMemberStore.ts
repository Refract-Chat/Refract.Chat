import {
  api,
  SocketEventType,
  type IServerMember,
  type IServerRole,
  type ServerMemberRolesUpdatedEvent,
  type ServerRolesUpdatedEvent,
} from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { userStore, type UserMark } from "./userStore.ts";

/**
 * Each server's members, by server id: who is in it, their nickname there,
 * the roles they hold and any timeout. The people themselves are
 * lib/stores/userStore's, which every list read here adds them to; a member
 * row keeps only their id.
 *
 * Member lists arrive with the server list (lib/stores/serverStore), and a
 * member joining re-reads that one server's. Held apart from the server
 * records, so someone joining a server renders only what lists its members.
 *
 * Two views are kept up to date for readers that are not member lists:
 * - nicknames, read for every name drawn, change their revision only when a
 *   nickname does;
 * - the signed-in user's own memberships, which permissions are worked out
 *   from, change only when their own roles or timeout do.
 */
export type ServerMember = Omit<IServerMember, "user">;

export const NO_MEMBERS: readonly ServerMember[] = [];
const NO_OWN: Readonly<Record<number, ServerMember>> = {};

const members = createKeyedStore<number, readonly ServerMember[]>();

let sessionUserId: number | null = null;
/** per server, a newer read of its members drops an older one's answer */
const revisions = new Map<number, number>();

let nicknameRevision = 0;
let ownRevision = 0;
let own: Readonly<Record<number, ServerMember>> = NO_OWN;
let ownAt = -1;

/** "id:nickname" for everyone with one, to tell whether any nickname changed */
const nicknameKey = (rows: readonly ServerMember[] | undefined) =>
  (rows ?? [])
    .filter((member) => member.nickname)
    .map((member) => `${member.userId}:${member.nickname}`)
    .join("\n");

/** what permissions are worked out from: the roles held, with their masks, and the timeout */
const ownKey = (member: ServerMember | undefined) =>
  member ? JSON.stringify([member.roles ?? [], member.timeoutUntil ?? null]) : "";

const ownRow = (rows: readonly ServerMember[] | undefined) =>
  sessionUserId === null ? undefined : rows?.find((member) => member.userId === sessionUserId);

/** a member without the copy of the person their list came with */
function rowOf(member: IServerMember | ServerMember): ServerMember {
  const { user: _user, ...row } = member as IServerMember;
  return row;
}

/**
 * `next`, with each row unchanged from `previous` kept as it was, and the
 * whole list when none changed: a re-read that changed nothing renders no one.
 */
function keepUnchanged(previous: readonly ServerMember[], next: readonly ServerMember[]): readonly ServerMember[] {
  const held = new Map(previous.map((row) => [row.userId, row]));
  let changed = previous.length !== next.length;
  const merged = next.map((row, index) => {
    const kept = held.get(row.userId);
    const same = kept && (kept === row || JSON.stringify(kept) === JSON.stringify(row)) ? kept : row;
    if (same !== previous[index]) changed = true;
    return same;
  });
  return changed ? merged : previous;
}

/** one server's members, from a list or a change; notes what readers of nicknames and permissions need to know */
function put(serverId: number, list: readonly ServerMember[] | undefined) {
  const previous = members.get(serverId);
  const next = previous && list ? keepUnchanged(previous, list) : list;
  if (previous === next) return;
  if (nicknameKey(previous) !== nicknameKey(next)) nicknameRevision++;
  if (ownKey(ownRow(previous)) !== ownKey(ownRow(next))) ownRevision++;
  if (next) members.set(serverId, next);
  else members.delete(serverId);
}

function change(serverId: number, update: (rows: readonly ServerMember[]) => readonly ServerMember[]) {
  const previous = members.get(serverId);
  if (!previous) return;
  const next = update(previous);
  if (next !== previous) put(serverId, next);
}

/**
 * Members as a list brought them, adding the people to lib/stores/userStore
 * with the `mark` taken before its request. Callers drop an answer from
 * before a sign-out themselves, as serverStore.load does.
 */
function replace(serverId: number, list: readonly IServerMember[] | undefined, since?: UserMark) {
  revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
  userStore.add(
    (list ?? []).map((member) => member.user),
    since,
  );
  put(serverId, (list ?? []).map(rowOf));
}

/** every server's members, from the server list; servers not in it are dropped */
function replaceAll(servers: readonly { id: number; members?: IServerMember[] }[], since?: UserMark) {
  members.batch(() => {
    const listed = new Set(servers.map((server) => server.id));
    members.keys().forEach((serverId) => {
      if (!listed.has(serverId)) remove(serverId);
    });
    servers.forEach((server) => replace(server.id, server.members, since));
  });
}

/** the server is gone from this user's list */
function remove(serverId: number) {
  revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
  put(serverId, undefined);
}

/** re-read one server's members, with their roles: someone joined it */
async function load(serverId: number): Promise<void> {
  const requestGeneration = members.generation;
  const revision = (revisions.get(serverId) ?? 0) + 1;
  revisions.set(serverId, revision);
  const since = userStore.mark();
  try {
    const { server } = await api.server.getServer(serverId);
    if (requestGeneration !== members.generation || revisions.get(serverId) !== revision) return;
    if (!server?.members || !members.has(serverId)) return;
    replace(serverId, server.members, since);
  } catch (error) {
    console.debug("failed to refresh server members:", error);
  }
}

/**
 * The roles were edited: each member's copies are replaced with the new ones,
 * and a role deleted leaves everyone's list. Only rows that changed change.
 */
function applyRoles(serverId: number, list: readonly IServerRole[]) {
  const byId = new Map(list.map((role) => [role.id, role]));
  change(serverId, (rows) => {
    let changed = false;
    const next = rows.map((member) => {
      const held = member.roles ?? [];
      // only the fields a member's copy carries, so a role list with more of them is no change in itself
      const roles = held.flatMap((role) => {
        const updated = byId.get(role.id) as Record<string, unknown> | undefined;
        if (!updated) return [];
        const fields = Object.entries(role).map(([key, value]) => [key, key in updated ? updated[key] : value]);
        return [Object.fromEntries(fields) as IServerRole];
      });
      if (roles.length === held.length && JSON.stringify(roles) === JSON.stringify(held)) return member;
      changed = true;
      return { ...member, roles };
    });
    return changed ? next : rows;
  });
}

/** these members were given or lost roles: their roles as they now stand */
function setRoles(serverId: number, changes: ServerMemberRolesUpdatedEvent["members"]) {
  const byUser = new Map(changes.map((entry) => [entry.userId, entry.roles]));
  change(serverId, (rows) =>
    rows.some((member) => byUser.has(member.userId))
      ? rows.map((member) => (byUser.has(member.userId) ? { ...member, roles: byUser.get(member.userId)! } : member))
      : rows,
  );
}

/** someone's nickname here, set by them or a moderator; null goes back to their name */
function setNickname(serverId: number, userId: number, nickname: string | null) {
  change(serverId, (rows) =>
    rows.some((member) => member.userId === userId && member.nickname !== nickname)
      ? rows.map((member) => (member.userId === userId ? { ...member, nickname } : member))
      : rows,
  );
}

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  ownRevision++;
  return {
    // someone else left a server, or was kicked or banned from it; this
    // user leaving takes the whole server (lib/stores/serverStore)
    [SocketEventType.SERVER_MEMBER_LEFT]: (data: { serverId?: number; userId?: number }) => {
      const serverId = Number(data?.serverId);
      const leftId = Number(data?.userId);
      if (!serverId || !leftId || leftId === sessionUserId) return;
      change(serverId, (rows) =>
        rows.some((member) => member.userId === leftId) ? rows.filter((member) => member.userId !== leftId) : rows,
      );
    },
    // someone's nickname in a server changed
    [SocketEventType.SERVER_MEMBER_UPDATED]: (data: { serverId?: number; userId?: number; nickname?: unknown }) => {
      const serverId = Number(data?.serverId);
      const memberId = Number(data?.userId);
      if (!serverId || !memberId) return;
      setNickname(serverId, memberId, typeof data?.nickname === "string" ? data.nickname : null);
    },
    // roles were edited, which every member holding one shows
    [SocketEventType.SERVER_ROLES_UPDATED]: (data: ServerRolesUpdatedEvent) => {
      const serverId = Number(data?.serverId);
      if (serverId && Array.isArray(data?.roles)) applyRoles(serverId, data.roles);
    },
    // members were given or lost roles, this user among them perhaps: their
    // own permissions are worked out from these
    [SocketEventType.SERVER_MEMBER_ROLES_UPDATED]: (data: ServerMemberRolesUpdatedEvent) => {
      const serverId = Number(data?.serverId);
      if (serverId && Array.isArray(data?.members)) setRoles(serverId, data.members);
    },
    [SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED]: (data: {
      serverId?: number;
      userId?: number;
      timeoutUntil?: unknown;
    }) => {
      const serverId = Number(data?.serverId);
      const memberId = Number(data?.userId);
      if (!serverId || !memberId) return;
      const timeoutUntil = typeof data?.timeoutUntil === "string" ? data.timeoutUntil : null;
      change(serverId, (rows) =>
        rows.some((member) => member.userId === memberId && (member.timeoutUntil ?? null) !== timeoutUntil)
          ? rows.map((member) => (member.userId === memberId ? { ...member, timeoutUntil } : member))
          : rows,
      );
    },
  };
}

const get = (serverId: number): readonly ServerMember[] => members.get(serverId) ?? NO_MEMBERS;

export const serverMemberStore = {
  subscribe: members.subscribe,
  /** a server's members, the same array until one of them changes */
  get,
  member: (serverId: number, userId: number): ServerMember | undefined =>
    members.get(serverId)?.find((member) => member.userId === userId),
  /** their nickname in that server, if they set one */
  nickname: (serverId: number, userId: number): string | undefined =>
    members.get(serverId)?.find((member) => member.userId === userId)?.nickname ?? undefined,
  /** changes whenever anyone's nickname in any server does */
  nicknameRevision: () => nicknameRevision,
  /** the signed-in user's membership of each server they are in, the same object until their roles or a timeout change */
  own(): Readonly<Record<number, ServerMember>> {
    if (ownAt !== ownRevision) {
      const next: Record<number, ServerMember> = {};
      if (sessionUserId !== null) {
        members.keys().forEach((serverId) => {
          const row = ownRow(members.get(serverId));
          if (row) next[serverId] = row;
        });
      }
      own = Object.keys(next).length > 0 ? next : NO_OWN;
      ownAt = ownRevision;
    }
    return own;
  },
  replaceAll,
  remove,
  load,
  setNickname,
  events,

  /** on sign-out or account switch: the servers belong to the account */
  clear() {
    members.clear();
    revisions.clear();
    nicknameRevision++;
    ownRevision++;
  },
};
