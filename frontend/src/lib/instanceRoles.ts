import { REMOTE_USER_INSTANCE_ROLES, type IUserInstanceRole } from "@refract-chat/sdk";

/** what each instance role is called wherever it is shown or picked */
export const INSTANCE_ROLE_LABELS: Record<IUserInstanceRole, string> = {
  ADMIN: "Instance admin",
  MOD: "Moderator",
  USER: "User",
  NEW: "Awaiting approval",
  DENIED: "Denied",
};

type ListedUser = {
  username: string;
  displayName?: string | null;
  instanceRole?: IUserInstanceRole | null;
  /** the domain of their home instance when that is another one */
  instance?: string | null;
  createdAt?: string;
  serverCount?: number;
  banCount?: number;
  blockedByCount?: number;
  lastSeenAt?: number | null;
};

/** An account that lives on another instance: what is held here is a copy, which that instance manages. */
export const isRemoteUser = (user: { instance?: string | null }) => !!user.instance;

/**
 * The roles that can be given to all of these accounts at once. People from
 * other instances can only be allowed or denied, so one of them in the group
 * narrows it to that. Handing out ADMIN is left out unless `includeAdmin`.
 */
export function assignableRoles(
  targets: readonly { instance?: string | null }[],
  includeAdmin: boolean,
): IUserInstanceRole[] {
  const roles = (Object.keys(INSTANCE_ROLE_LABELS) as IUserInstanceRole[]).filter(
    (role) => includeAdmin || role !== "ADMIN",
  );
  return targets.some(isRemoteUser) ? roles.filter((role) => REMOTE_USER_INSTANCE_ROLES.includes(role)) : roles;
}

const matchesRole = (user: ListedUser, role: IUserInstanceRole | "all") =>
  role === "all" || (user.instanceRole ?? "USER") === role;

const matchesSearch = (user: ListedUser, needle: string) =>
  !needle ||
  user.username.toLowerCase().includes(needle) ||
  !!user.displayName?.toLowerCase().includes(needle) ||
  !!user.instance?.toLowerCase().includes(needle);

/** "all", only this instance's own accounts, only copies of other instances', or those of one instance */
export type UserOrigin = "all" | "local" | "remote" | `instance:${string}`;

/** any account, only those with a server ban in force, or only those somebody has blocked */
export type UserFlag = "any" | "bans" | "blocked";

export type UserSortKey = "joined" | "name" | "servers" | "bans" | "blockedBy" | "lastSeen";
export type UserSortDirection = "asc" | "desc";

/** the order each sort starts in: names run A to Z, counts and dates start with the most */
export const DEFAULT_SORT_DIRECTION: Record<UserSortKey, UserSortDirection> = {
  joined: "desc",
  name: "asc",
  servers: "desc",
  bans: "desc",
  blockedBy: "desc",
  lastSeen: "desc",
};

export type InstanceUserQuery = {
  search: string;
  role: IUserInstanceRole | "all";
  origin: UserOrigin;
  flag: UserFlag;
  sort: UserSortKey;
  direction: UserSortDirection;
};

export const DEFAULT_USER_QUERY: InstanceUserQuery = {
  search: "",
  role: "all",
  origin: "all",
  flag: "any",
  sort: "joined",
  direction: DEFAULT_SORT_DIRECTION.joined,
};

/** whether any of the filters (not the order) narrows the list */
export const isFiltered = (query: InstanceUserQuery) =>
  query.search.trim() !== "" || query.role !== "all" || query.origin !== "all" || query.flag !== "any";

const matchesOrigin = (user: ListedUser, origin: UserOrigin) => {
  if (origin === "all") return true;
  if (origin === "local") return !isRemoteUser(user);
  if (origin === "remote") return isRemoteUser(user);
  return user.instance === origin.slice("instance:".length);
};

/** what an account is ordered by; null when there is nothing to go on, which sorts last either way */
function sortValue(user: ListedUser, key: UserSortKey): string | number | null {
  switch (key) {
    case "name":
      return (user.displayName || user.username).toLowerCase();
    case "joined": {
      const time = user.createdAt ? Date.parse(user.createdAt) : NaN;
      return Number.isFinite(time) ? time : null;
    }
    case "servers":
      return user.serverCount ?? 0;
    case "bans":
      return user.banCount ?? 0;
    case "blockedBy":
      return user.blockedByCount ?? 0;
    case "lastSeen":
      return user.lastSeenAt ?? null;
  }
}

/** The users that pass every filter, in the chosen order; the list it was given is left as it was. */
export function queryInstanceUsers<U extends ListedUser>(users: readonly U[], query: InstanceUserQuery): U[] {
  const needle = query.search.trim().toLowerCase();
  const direction = query.direction === "asc" ? 1 : -1;
  return users
    .filter(
      (user) =>
        matchesRole(user, query.role) &&
        matchesOrigin(user, query.origin) &&
        (query.flag !== "bans" || (user.banCount ?? 0) > 0) &&
        (query.flag !== "blocked" || (user.blockedByCount ?? 0) > 0) &&
        matchesSearch(user, needle),
    )
    .sort((a, b) => {
      const left = sortValue(a, query.sort);
      const right = sortValue(b, query.sort);
      if (left !== right) {
        if (left === null) return 1;
        if (right === null) return -1;
        const order = typeof left === "string" ? left.localeCompare(String(right)) : left - (right as number);
        if (order !== 0) return order * direction;
      }
      // ties read the same in either direction
      return a.username.toLowerCase().localeCompare(b.username.toLowerCase());
    });
}

/** the other instances the accounts come from, for the origin filter, in alphabetical order */
export function remoteInstancesOf(users: readonly { instance?: string | null }[]): string[] {
  return [...new Set(users.map((user) => user.instance).filter((instance): instance is string => !!instance))].sort();
}
