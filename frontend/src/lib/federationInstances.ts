import { displayInstanceDomain, type IAdminFederatedInstance } from "@refract-chat/sdk";

type ListedInstance = Pick<
  IAdminFederatedInstance,
  "domain" | "trust" | "policy" | "status" | "pendingKey" | "lastSeenAt" | "copies"
>;

/** only an instance running on this machine, while developing, is reached without https */
const LOCAL_INSTANCE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Where another instance's site is, from its domain as servers and people from it carry it. */
export const instanceWebUrl = (instance: string) => `${LOCAL_INSTANCE.test(instance) ? "http" : "https"}://${instance}`;

/**
 * Whether an admin has something to decide about an instance: it waits to be
 * let in, or shows a new key that waits to be accepted or refused.
 */
export const needsDecision = (instance: Pick<IAdminFederatedInstance, "trust" | "pendingKey">) =>
  instance.trust === "pending" || !!instance.pendingKey;

/** every instance, those with a decision waiting, by trust, the ones that can't be reached, or those the config refuses */
export type InstanceState = "all" | "decision" | "approved" | "rejected" | "unavailable" | "refused";

export type InstanceSortKey = "domain" | "users" | "servers" | "lastSeen";

export type InstanceQuery = {
  search: string;
  state: InstanceState;
  sort: InstanceSortKey;
};

export const DEFAULT_INSTANCE_QUERY: InstanceQuery = { search: "", state: "all", sort: "domain" };

/** whether any of the filters (not the order) narrows the list */
export const isInstanceFiltered = (query: InstanceQuery) => query.search.trim() !== "" || query.state !== "all";

function matchesState(instance: ListedInstance, state: InstanceState) {
  switch (state) {
    case "all":
      return true;
    case "decision":
      return needsDecision(instance);
    case "approved":
    case "rejected":
      return instance.trust === state;
    case "unavailable":
      return instance.status === "unavailable";
    case "refused":
      return instance.policy !== "allowed";
  }
}

/** what an instance is ordered by; null when there is nothing to go on, which sorts last */
function sortValue(instance: ListedInstance, key: InstanceSortKey): string | number | null {
  switch (key) {
    case "domain":
      return instance.domain;
    case "users":
      return instance.copies.users;
    case "servers":
      return instance.copies.servers;
    case "lastSeen":
      return instance.lastSeenAt;
  }
}

/**
 * The instances that pass the filters, in the chosen order: domains A to Z,
 * counts and dates with the most first. The list given is left as it was.
 */
export function queryInstances<I extends ListedInstance>(instances: readonly I[], query: InstanceQuery): I[] {
  const needle = query.search.trim().toLowerCase();
  return instances
    .filter(
      (instance) =>
        matchesState(instance, query.state) &&
        (!needle || instance.domain.includes(needle) || displayInstanceDomain(instance.domain).includes(needle)),
    )
    .sort((a, b) => {
      const left = sortValue(a, query.sort);
      const right = sortValue(b, query.sort);
      if (left !== right && query.sort !== "domain") {
        if (left === null) return 1;
        if (right === null) return -1;
        const order = (right as number) - (left as number);
        if (order !== 0) return order;
      }
      return a.domain.localeCompare(b.domain);
    });
}
