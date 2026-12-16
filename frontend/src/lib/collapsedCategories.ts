import type { Account } from "./lastPlace.ts";

/**
 * Which channel categories someone has collapsed in the sidebar, by server.
 * Kept on this device only, per account and instance like lastPlace; storage
 * that is blocked or full only means every category starts open.
 */

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function localStore(): Store | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

const key = (account: Account) => `refract:collapsed-categories:${account.instance}:${account.userId}`;

function readAll(store: Store | null, account: Account): Record<string, number[]> {
  try {
    const value = JSON.parse(store?.getItem(key(account)) ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** the categories collapsed in a server */
export function readCollapsedCategories(account: Account, serverId: number, store = localStore()): number[] {
  const ids = readAll(store, account)[serverId];
  return Array.isArray(ids) ? ids.filter((id) => Number.isSafeInteger(id) && id > 0) : [];
}

/** keep the categories collapsed in a server; none forgets the server */
export function writeCollapsedCategories(account: Account, serverId: number, ids: number[], store = localStore()) {
  const all = readAll(store, account);
  if (ids.length > 0) all[serverId] = ids;
  else delete all[serverId];
  try {
    if (Object.keys(all).length > 0) store?.setItem(key(account), JSON.stringify(all));
    else store?.removeItem(key(account));
  } catch {
    // a convenience: without storage the categories just start open
  }
}
