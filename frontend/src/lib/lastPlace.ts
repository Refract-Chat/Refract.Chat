import { getCurrentServerUrl } from "./storage.ts";

/**
 * Where someone was, kept on this device so that starting the app again picks
 * up there: the server they last had open, the channel they last had open in
 * each server, and the call they were in when the app went away, which it
 * offers to rejoin for a while afterwards (VoiceRejoinBridge).
 *
 * Kept per account and per instance in local storage, so signing out and back
 * in finds it again, and nothing here leaves the device. Storage that is
 * blocked or full only means nothing is remembered.
 */

/** how long after the app went away mid-call it still offers to rejoin the call */
export const REJOIN_OFFER_MS = 10 * 60_000;
/** how often a call in progress is marked as still going, so a crash leaves a recent time behind */
export const CALL_HEARTBEAT_MS = 30_000;
// how many servers' last channels are kept, the most recently opened first
const MAX_SERVERS = 50;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** whose memory it is: an account on an instance */
export interface Account {
  userId: number;
  /** the instance's address, empty for the one the page is served from */
  instance: string;
}

export interface LastPlace {
  /** the server open last, if a server was */
  serverId: number | null;
  /** the channel open last in each server, by server, the most recent first */
  channels: [serverId: number, channelId: number][];
}

/** the call someone was in when the app last went away */
export interface LastCall {
  channelId: number;
  /** the server it is in; null for a private call */
  serverId: number | null;
  /** what it was called, for the offer: "General", or who the call was with */
  name: string;
  /** when it was last known to be going, epoch milliseconds */
  at: number;
}

const id = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function localStore(): Store | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** the signed-in account on this instance */
export function currentAccount(userId: number): Account {
  return { userId, instance: getCurrentServerUrl() ?? "" };
}

const placeKey = (account: Account) => `refract:last-place:${account.instance}:${account.userId}`;
const callKey = (account: Account) => `refract:last-call:${account.instance}:${account.userId}`;

function read(store: Store | null, key: string): unknown {
  try {
    const raw = store?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(store: Store | null, key: string, value: unknown) {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(value));
  } catch {
    // remembering is a convenience: without storage the app opens where it always did
  }
}

/** what is kept for an account, with anything malformed left out */
export function readLastPlace(account: Account, store = localStore()): LastPlace {
  const value = read(store, placeKey(account)) as Partial<LastPlace> | null;
  const channels = Array.isArray(value?.channels)
    ? value.channels.filter((entry): entry is [number, number] => Array.isArray(entry) && id(entry[0]) && id(entry[1]))
    : [];
  return { serverId: id(value?.serverId) ? value.serverId : null, channels };
}

/** keep the server just opened, and the channel open in it once there is one */
export function rememberServerPlace(
  account: Account,
  serverId: number,
  channelId: number | null,
  store = localStore(),
) {
  const place = readLastPlace(account, store);
  const [latest] = place.channels;
  const known = channelId === null || (latest?.[0] === serverId && latest[1] === channelId);
  if (place.serverId === serverId && known) return;
  const channels = channelId === null ? place.channels : place.channels.filter(([server]) => server !== serverId);
  if (channelId !== null) channels.unshift([serverId, channelId]);
  write(store, placeKey(account), { serverId, channels: channels.slice(0, MAX_SERVERS) });
}

/** the channel to open in a server: the one open there last, if it is still one of `available` */
export function rememberedChannel(place: LastPlace, serverId: number, available: { id: number }[]): number | null {
  const channelId = place.channels.find(([server]) => server === serverId)?.[1];
  return channelId !== undefined && available.some((channel) => channel.id === channelId) ? channelId : null;
}

/** the server to open at the start: the one open last, if they are still in it */
export function rememberedServer(place: LastPlace, servers: readonly { id: number }[]): number | null {
  return place.serverId !== null && servers.some((server) => server.id === place.serverId) ? place.serverId : null;
}

/** note the call as going, now; null once it is over, so nothing is offered */
export function rememberCall(account: Account, call: LastCall | null, store = localStore()) {
  write(store, callKey(account), call);
}

/**
 * The call to offer rejoining, read once: it is forgotten as it is read, so
 * the offer is made at one start only. Null when there is none, or it went
 * away longer ago than REJOIN_OFFER_MS (or in the future, by a clock change).
 */
export function takeRecentCall(account: Account, now = Date.now(), store = localStore()): LastCall | null {
  const value = read(store, callKey(account)) as Partial<LastCall> | null;
  write(store, callKey(account), null);
  if (!value || !id(value.channelId) || typeof value.at !== "number") return null;
  if (value.serverId != null && !id(value.serverId)) return null;
  const age = now - value.at;
  if (!(age >= 0 && age <= REJOIN_OFFER_MS)) return null;
  return {
    channelId: value.channelId,
    serverId: value.serverId ?? null,
    name: typeof value.name === "string" && value.name.trim() ? value.name : "the call",
    at: value.at,
  };
}
