import { api, type IUserInstanceRole } from "@refract-chat/sdk";

/** Transport fixture for the real instance user-management page and dialogs. */
export function installAdminUsersFixture() {
  if (!new URLSearchParams(location.search).has("adminUsers")) return null;
  type FixtureUser = {
    id: number;
    username: string;
    instanceRole: IUserInstanceRole;
    instance?: string;
    serverCount: number;
    banCount: number;
    blockedByCount: number;
    lastSeenAt: number | null;
    guid: string;
    createdAt: string;
  };
  const seen = Date.UTC(2026, 9, 1);
  let users: FixtureUser[] = [
    { id: 1, username: "owner", instanceRole: "ADMIN", serverCount: 2 },
    { id: 2, username: "alice", instanceRole: "USER", serverCount: 3 },
    { id: 3, username: "nora", instanceRole: "USER", serverCount: 1, banCount: 2, blockedByCount: 3, lastSeenAt: seen },
    { id: 5, username: "other-admin", instanceRole: "ADMIN", serverCount: 1 },
    { id: 6, username: "bob@remote.example", instanceRole: "USER", instance: "remote.example", serverCount: 1 },
    { id: 7, username: "carol@far.example", instanceRole: "USER", instance: "far.example", serverCount: 1 },
    { id: 100, username: "applicant-1", instanceRole: "NEW" },
    { id: 101, username: "applicant-2", instanceRole: "NEW" },
  ].map((user) => ({
    serverCount: 0,
    banCount: 0,
    blockedByCount: 0,
    lastSeenAt: null,
    ...user,
    guid: `user-${user.id}`,
    createdAt: new Date(0).toISOString(),
  })) as FixtureUser[];
  // the API names people by GUID; calls are recorded by id, as the specs read them
  const idsOf = (guids: string[]) => guids.map((guid) => users.find((user) => user.guid === guid)?.id ?? Number.NaN);
  const calls: { method: string; ids: number[]; value?: string }[] = [];
  const reads = { users: 0, stats: 0, pending: 0, details: 0, addresses: 0 };
  let nextError: string | null = null;
  let nextRefreshFails = false;
  let hold = false;
  let release: (() => void) | null = null;
  const beforeMutation = async (method: string, ids: number[], value?: string) => {
    calls.push({ method, ids, ...(value === undefined ? {} : { value }) });
    if (hold) {
      hold = false;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      release = null;
    }
    if (nextError) {
      const message = nextError;
      nextError = null;
      throw { code: "invalid_parameters", message };
    }
  };
  const removeUsers = async (method: string, guids: string[]) => {
    const ids = idsOf(guids);
    await beforeMutation(method, ids);
    users = users.filter((user) => !ids.includes(user.id));
    return { success: true, deletedUserIds: ids };
  };
  Object.assign(api.admin, {
    getAdminUsers: async () => {
      reads.users++;
      if (nextRefreshFails) {
        nextRefreshFails = false;
        throw { code: "internal_server_error", message: "Couldn't refresh the user list." };
      }
      return { success: true, users: users.map((user) => ({ ...user })) };
    },
    getAdminStats: async () => {
      reads.stats++;
      return {
        success: true,
        stats: {
          totalUsers: users.length,
          totalServers: 2,
          totalChannels: 6,
          pendingApprovals: users.filter((user) => user.instanceRole === "NEW").length,
        },
      };
    },
    getPendingUsers: async () => {
      reads.pending++;
      return { success: true, users: users.filter((user) => user.instanceRole === "NEW").map((user) => ({ ...user })) };
    },
    getAdminUserDetails: async (guid: string) => {
      reads.details++;
      const user = users.find((candidate) => candidate.guid === guid);
      return {
        success: true,
        memberships: user
          ? [
              {
                serverId: 1,
                serverName: "Refract HQ",
                instance: null,
                isOwner: user.id === 1,
                nickname: "Nor",
                roles: ["Moderator", "Member"],
                joinedAt: seen,
                timeoutUntil: null,
              },
            ]
          : [],
        bans: user?.banCount
          ? [
              {
                serverId: 2,
                serverName: "Quiet Corner",
                reason: "spam",
                bannedByUsername: "owner",
                createdAt: seen,
                expiresAt: null,
              },
            ]
          : [],
      };
    },
    getUserIpAddresses: async () => {
      reads.addresses++;
      return {
        success: true,
        addresses: [
          { address: "203.0.113.7", firstSeenAt: seen, lastSeenAt: seen, banned: false },
          { address: "198.51.100.4", firstSeenAt: seen, lastSeenAt: seen, banned: true },
        ],
      };
    },
    updateUserRole: async (guid: string, role: IUserInstanceRole) => {
      await beforeMutation("role", idsOf([guid]), role);
      const user = users.find((user) => user.guid === guid)!;
      user.instanceRole = role;
      return { success: true, user: { ...user } };
    },
    updateUserRoles: async (guids: string[], role: IUserInstanceRole) => {
      await beforeMutation("roles", idsOf(guids), role);
      const updated = users.filter((user) => guids.includes(user.guid));
      updated.forEach((user) => {
        user.instanceRole = role;
      });
      return { success: true, users: updated.map((user) => ({ ...user })) };
    },
    deleteUser: (guid: string) => removeUsers("delete", [guid]),
    deleteUsers: (guids: string[]) => removeUsers("deleteMany", guids),
  });
  return {
    calls,
    reads,
    failNext: (message: string) => {
      nextError = message;
    },
    failRefresh: () => {
      nextRefreshFails = true;
    },
    holdNext: () => {
      hold = true;
    },
    release: () => release?.(),
    addUsers: (count: number) => {
      users.push(
        ...Array.from({ length: count }, (_, index): FixtureUser => {
          // padded, so the order they are listed in is the order they were made in
          const username = `extra-${String(index).padStart(3, "0")}`;
          return {
            id: 200 + index,
            username,
            instanceRole: "USER",
            serverCount: 0,
            banCount: 0,
            blockedByCount: 0,
            lastSeenAt: null,
            guid: username,
            createdAt: new Date(0).toISOString(),
          };
        }),
      );
    },
  };
}
