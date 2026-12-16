import { api, type IAdminFederatedInstance, type IFederationHeldDecision } from "@refract-chat/sdk";

/**
 * Transport fixture for the real Federation page and its dialog. Its domains
 * are the ones the admin-users fixture's remote people come from, so the two
 * pages can link to each other.
 */
export function installAdminInstancesFixture() {
  if (!new URLSearchParams(location.search).has("adminInstances")) return null;
  const seen = Date.UTC(2026, 9, 1);
  const instance = (domain: string, extra: Partial<IAdminFederatedInstance> = {}): IAdminFederatedInstance => ({
    id: 0,
    domain,
    policy: "allowed",
    trust: "approved",
    status: "available",
    unavailableSince: null,
    lastSeenAt: seen,
    lastErrorAt: null,
    keyFingerprint: "1111 2222 3333 4444",
    keyPinnedAt: seen,
    pendingKey: null,
    showsRefusedKey: false,
    held: 0,
    undelivered: 0,
    issues: 0,
    copies: { users: 0, servers: 0, conversations: 0 },
    ...extra,
  });
  let instances: IAdminFederatedInstance[] = [
    instance("remote.example", { id: 1, copies: { users: 1, servers: 2, conversations: 1 } }),
    instance("far.example", {
      id: 2,
      copies: { users: 1, servers: 0, conversations: 0 },
      pendingKey: { fingerprint: "beef 4444 5555 6666", seenAt: seen },
      held: 3,
    }),
    instance("new.example", { id: 3, trust: "pending", lastSeenAt: null, held: 2, undelivered: 1 }),
    instance("bad.example", { id: 4, policy: "blocked", trust: "rejected" }),
  ];
  const calls: { method: string; id: number; held?: IFederationHeldDecision }[] = [];
  const update = (id: number, patch: Partial<IAdminFederatedInstance>) => {
    instances = instances.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
    return { success: true, instance: { ...instances.find((entry) => entry.id === id)! } };
  };
  Object.assign(api.admin, {
    getFederation: async () => ({
      success: true,
      enabled: true,
      domain: "refract.test",
      keyFingerprint: "abcd ef01 2345 6789",
      approvalRequired: true,
      allowedInstances: [],
      blockedInstances: ["bad.example"],
      setAside: 0,
      instances: instances.map((entry) => ({ ...entry })),
    }),
    approveInstance: async (id: number, held: IFederationHeldDecision) => {
      calls.push({ method: "approve", id, held });
      return update(id, { trust: "approved", held: 0, undelivered: 0 });
    },
    rejectInstance: async (id: number) => {
      calls.push({ method: "reject", id });
      return update(id, { trust: "rejected", held: 0, undelivered: 0 });
    },
    acceptInstanceKey: async (id: number, held: IFederationHeldDecision) => {
      calls.push({ method: "acceptKey", id, held });
      const pending = instances.find((entry) => entry.id === id)!.pendingKey!;
      return update(id, { keyFingerprint: pending.fingerprint, pendingKey: null, held: 0 });
    },
    rejectInstanceKey: async (id: number) => {
      calls.push({ method: "rejectKey", id });
      return update(id, { pendingKey: null, showsRefusedKey: true, held: 0 });
    },
    getInstanceIssues: async () => ({ success: true, issues: [], total: 0 }),
    checkInstance: async (id: number) => {
      calls.push({ method: "check", id });
      return update(id, { status: "available", unavailableSince: null });
    },
  });
  return { calls };
}
