import dns from "node:dns";
import { isIP, type LookupFunction } from "node:net";

import { Agent, fetch as undiciFetch } from "undici";

import { isPrivateAddress } from "../lib/ipAddress";
import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import FederationPolicy from "./policy";

/** How long a lookup may wait for its turn before it counts as a failure to connect. */
const LOOKUP_QUEUE_MS = 5_000;

type LookupEntry = {
  hostname: string;
  options: dns.LookupOptions;
  callbacks: Parameters<LookupFunction>[2][];
  timer: NodeJS.Timeout;
};

const lookups = new Map<string, LookupEntry>();
const queue: LookupEntry[] = [];
let lookingUp = false;

function runNextLookup(): void {
  if (lookingUp) return;
  const next = queue.shift();
  if (!next) return;
  lookingUp = true;
  clearTimeout(next.timer);
  dns.lookup(next.hostname, { ...next.options, all: true }, (lookupError, addresses) => {
    lookingUp = false;
    lookups.delete(lookupKey(next.hostname, next.options));
    const error = lookupError ?? privateAddressError(next.hostname, addresses);
    for (const callback of next.callbacks) {
      if (error) callback(error, "", 0);
      else if (next.options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    }
    runNextLookup();
  });
}

/**
 * Outside development, a name that leads to a private address is refused: whoever controls a
 * domain could point it at a service on our own network. Checked on the addresses connected to,
 * so a name can't pass a check and then resolve somewhere else.
 */
function privateAddressError(hostname: string, addresses: dns.LookupAddress[]): Error | null {
  if (FederationPolicy.isDevelopment() || !addresses.some(({ address }) => isPrivateAddress(address))) return null;
  return Object.assign(new Error(`${hostname} resolves to a private address`), { code: "EPRIVATEADDRESS" });
}

function lookupKey(hostname: string, options: dns.LookupOptions): string {
  return `${hostname}|${options.family ?? 0}|${!!options.all}`;
}

/**
 * Name resolution for other instances, one at a time.
 *
 * Node resolves names on a threadpool that gives DNS only two threads, shared
 * by the whole process, and aborting a request doesn't free its thread. A few
 * peers whose DNS hangs would otherwise queue every other lookup behind them:
 * new database connections, Redis reconnects, object storage. Keeping peers to
 * one thread leaves the other for those.
 */
const lookupOnePeerAtATime: LookupFunction = (hostname, options, callback) => {
  const key = lookupKey(hostname, options);
  const existing = lookups.get(key);
  if (existing) {
    existing.callbacks.push(callback);
    return;
  }
  const entry: LookupEntry = {
    hostname,
    options,
    callbacks: [callback],
    timer: setTimeout(() => {
      queue.splice(queue.indexOf(entry), 1);
      lookups.delete(key);
      const error = Object.assign(new Error(`lookup of ${hostname} waited too long`), { code: "EAI_AGAIN" });
      for (const waiting of entry.callbacks) waiting(error, "", 0);
    }, LOOKUP_QUEUE_MS),
  };
  entry.timer.unref();
  lookups.set(key, entry);
  queue.push(entry);
  runNextLookup();
};

const dispatcher = new Agent({ connect: { lookup: lookupOnePeerAtATime } });

let testFetch: typeof fetch | null = null;

/** The other instance failed recently, so it wasn't tried: nothing went over the network. */
export class PeerDownError extends Error {
  constructor(domain: string) {
    super(`${domain} failed recently; not trying it yet`);
  }
}

/** Failure bookkeeping must never be why a request fails, or the reason one does. */
async function bestEffort<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch (error: any) {
    appLogger.warn("[federation] could not read or record peer health", { error: error?.message });
    return fallback;
  }
}

/**
 * Every HTTP request to another instance goes through here. A peer that keeps
 * failing is left alone for a while, across every process, so people and
 * deliveries aren't each made to wait out its timeout. `evenIfDown` is for the
 * checks that find out it is back: they are made anyway, and one that gets an
 * answer ends the wait for everything else.
 */
export async function peerFetch(
  domain: string,
  url: URL | string,
  init: RequestInit,
  options: { evenIfDown?: boolean } = {},
): Promise<Response> {
  // an address in the URL is connected to without a lookup, so it is checked here
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isPrivateAddress(host) && !FederationPolicy.isDevelopment()) {
    throw new Error(`${domain} is at a private address`);
  }
  const store = redisStorage.federation;
  if (!options.evenIfDown && (await bestEffort(() => store.isPeerDown(domain), false))) throw new PeerDownError(domain);
  let response: Response;
  try {
    response = testFetch
      ? await testFetch(url, init)
      : ((await undiciFetch(url, { ...init, dispatcher } as any)) as unknown as Response);
  } catch (error) {
    await bestEffort(() => store.peerFailed(domain), undefined);
    throw error;
  }
  // any answer at all, even a refusal, means it is reachable
  await bestEffort(() => store.peerAnswered(domain), undefined);
  return response;
}

/** Tests answer in place of the network; null restores it. */
export function setPeerFetchForTests(replacement: typeof fetch | null): void {
  testFetch = replacement;
}

/** Tests: the lookup peers' connections use. */
export const lookupForTests = lookupOnePeerAtATime;
