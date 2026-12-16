import { api, SocketEventType, type IServerRole, type ServerRolesUpdatedEvent } from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";

/**
 * Each server's roles, by server id: names, colours, order and permission
 * masks, as the role settings and member lists show them. Read when a server
 * is opened (DataBootstrap's server load); after that every change arrives
 * whole with SERVER_ROLES_UPDATED, so nothing reads them again.
 *
 * The roles each member holds ride on the member lists
 * (lib/stores/serverMemberStore), not here.
 */
export const NO_ROLES: readonly IServerRole[] = [];

// a re-read that changed nothing keeps the array readers hold
const roles = createKeyedStore<number, readonly IServerRole[]>((a, b) => JSON.stringify(a) === JSON.stringify(b));
/** per server, a newer read drops an older one's answer */
const revisions = new Map<number, number>();

/** the roles as an answer listed them */
function replace(serverId: number, list: readonly IServerRole[] | undefined) {
  revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
  roles.set(serverId, list ?? NO_ROLES);
}

/** read a server's roles; a failed first read shows none, a failed re-read keeps what was shown */
async function load(serverId: number): Promise<void> {
  const requestGeneration = roles.generation;
  const revision = (revisions.get(serverId) ?? 0) + 1;
  revisions.set(serverId, revision);
  const isCurrent = () => requestGeneration === roles.generation && revisions.get(serverId) === revision;
  try {
    const res = await api.role.listServerRoles(serverId);
    if (isCurrent()) roles.set(serverId, res.roles as unknown as IServerRole[]);
  } catch (error) {
    console.debug("failed to load server roles:", error);
    if (isCurrent() && !roles.has(serverId)) roles.set(serverId, NO_ROLES);
  }
}

function events() {
  return {
    // a role was created, edited, deleted or moved: the event carries them all
    [SocketEventType.SERVER_ROLES_UPDATED]: (data: ServerRolesUpdatedEvent) => {
      const serverId = Number(data?.serverId);
      if (serverId && Array.isArray(data?.roles)) replace(serverId, data.roles);
    },
  };
}

export const roleStore = {
  subscribe: roles.subscribe,
  /** a server's roles, the same array until they change; none until loaded */
  get: (serverId: number): readonly IServerRole[] => roles.get(serverId) ?? NO_ROLES,
  has: (serverId: number) => roles.has(serverId),
  load,
  replace,
  /** a server this user is no longer in: its roles go, and a read still on its way with them */
  drop(serverId: number) {
    revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
    roles.delete(serverId);
  },
  events,

  /** on sign-out or account switch */
  clear() {
    roles.clear();
    revisions.clear();
  },
};
