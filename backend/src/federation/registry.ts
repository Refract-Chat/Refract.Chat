import { createPublicKey } from "node:crypto";

import {
  API_ERROR_MESSAGES,
  FEDERATION_PROTOCOL_VERSION,
  FEDERATION_WELL_KNOWN_PATH,
  IRefractWellKnown,
  isCompatibleFederationVersion,
} from "@refract-chat/sdk";

import database from "../../models";
const { Instance } = database;

import ConfigLibrary from "../lib/config";
import { ApplicationError } from "../lib/applicationError";
import redisStorage from "../redis/redis";
import { appLogger } from "../middleware/logging";
import { peerFetch } from "./http";
import FederationPolicy from "./policy";

/** How long another instance's well-known file is trusted before it is read again. */
const WELL_KNOWN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** At most one forced refetch per instance in this many seconds, however many bad signatures arrive. */
const REFRESH_THROTTLE_SECONDS = 60;
/** At most one look at an instance we don't know in this many seconds, however many requests name it. */
const DISCOVER_THROTTLE_SECONDS = 60;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_WELL_KNOWN_BYTES = 64 * 1024;

/** How often the file of an instance we already know is read again in the background while it can't be. */
const BACKGROUND_REFRESH_SECONDS = 5 * 60;

export class FederationUnreachableError extends ApplicationError {
  constructor(
    domain: string,
    public reason: string,
  ) {
    super("federation_instance_unreachable", API_ERROR_MESSAGES.federation_instance_unreachable, 502);
    appLogger.warn("[federation] instance unreachable", { domain, reason });
  }
}

/** Read at most `maxBytes` of a response body, so another instance can't make us buffer gigabytes. */
export async function readLimited(response: Response, maxBytes: number): Promise<string> {
  return (await readLimitedBytes(response, maxBytes)).toString("utf8");
}

export async function readLimitedBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("response too large");
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function isEd25519Key(publicKeyB64: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}

/** Check a fetched well-known file describes the instance we asked for, and only reaches back to it. */
export function validateWellKnown(domain: string, data: unknown): IRefractWellKnown {
  const value = data as Partial<IRefractWellKnown> | null;
  if (!value || typeof value !== "object") throw new Error("well-known is not an object");
  if (value.base_url !== domain) throw new Error(`well-known names ${String(value.base_url)}, not ${domain}`);
  // there is no compatibility mode: both sides must speak the same major version
  if (!isCompatibleFederationVersion(value.version)) {
    throw new Error(`speaks protocol ${String(value.version)}, not ${FEDERATION_PROTOCOL_VERSION}`);
  }
  if (typeof value.public_key !== "string" || !isEd25519Key(value.public_key)) {
    throw new Error("well-known has no usable Ed25519 public_key");
  }
  if (typeof value.federation_url !== "string") throw new Error("well-known has no federation_url");
  let url: URL;
  try {
    url = new URL(value.federation_url);
  } catch {
    throw new Error("federation_url is not a URL");
  }
  // its API lives on its own domain: an instance can't point us at someone else's server
  if (url.host !== domain) throw new Error("federation_url is not on the instance's own domain");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && FederationPolicy.scheme() === "http")) {
    throw new Error("federation_url must use https");
  }
  if (value.livekit_url !== null && value.livekit_url !== undefined) {
    if (typeof value.livekit_url !== "string") throw new Error("livekit_url must be a string");
    let livekit: URL;
    try {
      livekit = new URL(value.livekit_url);
    } catch {
      throw new Error("livekit_url is not a URL");
    }
    // clients connect there directly: only ever a secure LiveKit socket
    if (livekit.protocol !== "wss:" && !(livekit.protocol === "ws:" && FederationPolicy.scheme() === "http")) {
      throw new Error("livekit_url must use wss");
    }
  }
  return {
    version: value.version as string,
    base_url: domain,
    federation_url: url.toString().replace(/\/$/, ""),
    livekit_url: value.livekit_url ?? null,
    public_key: value.public_key,
  };
}

export type InstanceTrust = "approved" | "pending" | "rejected";

/** The well-known file naming a new key, waiting for an admin; null when there is none. */
export function pendingWellKnown(instance: any): IRefractWellKnown | null {
  if (!instance?.pendingWellKnown) return null;
  try {
    return JSON.parse(instance.pendingWellKnown);
  } catch {
    return null;
  }
}

/** How long the list of other instances' voice servers is served from memory. */
const LIVEKIT_URLS_TTL_MS = 60_000;
let livekitUrls: { urls: string[]; readAt: number } | null = null;
let readingLivekitUrls: Promise<void> | null = null;

/**
 * The instances this one knows: where to reach them, and the key they sign
 * with, from their well-known files.
 */
export default class InstanceRegistry {
  /**
   * Other instances' LiveKit URLs, for the page's CSP: calls in their channels
   * connect there. Answered from memory so the header costs nothing; a stale
   * list is read again in the background, and learning of an instance reads
   * it at once. Empty while federation is off.
   */
  static cachedLivekitUrls(): string[] {
    if (!FederationPolicy.isEnabled()) return [];
    if (!livekitUrls || Date.now() - livekitUrls.readAt > LIVEKIT_URLS_TTL_MS) void this.refreshLivekitUrls();
    return livekitUrls?.urls ?? [];
  }

  static async refreshLivekitUrls(): Promise<void> {
    readingLivekitUrls ??= (async () => {
      try {
        const rows = await Instance.findAll();
        const trusted = rows.filter((row: any) => FederationPolicy.isAllowed(row.baseUrl) && this.isTrusted(row));
        const urls: string[] = trusted
          .filter((row: any) => row.livekitServerUrl)
          .map((row: any) => row.livekitServerUrl as string);
        livekitUrls = { urls: [...new Set(urls)].sort(), readAt: Date.now() };
      } catch {
        // the database being away keeps the last list rather than an empty one
      } finally {
        readingLivekitUrls = null;
      }
    })();
    return readingLivekitUrls;
  }

  /**
   * Have the page's CSP name a voice server before a token for it goes out. A web client given
   * that token may have to load its page again to reach the server (frontend/src/lib/voiceServerPolicy),
   * and the policy it is served then comes from this process's list, which otherwise only hears of
   * an instance another process met (the inbox worker's) up to a minute later.
   */
  static async ensureLivekitUrlListed(url: string): Promise<void> {
    if (!url || !FederationPolicy.isEnabled() || livekitUrls?.urls.includes(url)) return;
    await this.refreshLivekitUrls();
  }

  /**
   * The voice server an instance's own file names, when that is the one it gave with a call token:
   * clients connect wherever a token says, so only ever there. Null when it names another, or none.
   *
   * What we hold of its file can be a day old. An instance that has moved its voice server since,
   * or only set one up after we first read its file, would be refused every call until the next
   * reading; so a difference has the file read again first, at most once a minute.
   */
  static async voiceServerFor(domain: string, answered: string): Promise<string | null> {
    let instance = await this.getByDomain(domain);
    if (instance && instance.livekitServerUrl !== answered) instance = (await this.refresh(domain)) ?? instance;
    if (!instance?.livekitServerUrl || instance.livekitServerUrl !== answered) {
      appLogger.warn("[federation] a call token names a voice server its instance's file does not", {
        domain,
        named: instance?.livekitServerUrl || null,
      });
      return null;
    }
    await this.ensureLivekitUrlListed(instance.livekitServerUrl);
    return instance.livekitServerUrl;
  }

  /** `evenIfDown` reads it although the instance is being left alone after failures: it has just been in touch. */
  static async fetchWellKnown(domain: string, options: { evenIfDown?: boolean } = {}): Promise<IRefractWellKnown> {
    let response: Response;
    try {
      response = await peerFetch(
        domain,
        `${FederationPolicy.scheme()}://${domain}${FEDERATION_WELL_KNOWN_PATH}`,
        {
          headers: { accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
        options,
      );
    } catch (error: any) {
      throw new FederationUnreachableError(domain, error?.message || "could not connect");
    }
    if (!response.ok) throw new FederationUnreachableError(domain, `well-known answered ${response.status}`);
    try {
      return validateWellKnown(domain, JSON.parse(await readLimited(response, MAX_WELL_KNOWN_BYTES)));
    } catch (error: any) {
      throw new FederationUnreachableError(domain, error?.message || "unusable well-known");
    }
  }

  /**
   * Whether we talk to an instance: approved by an admin (or needing no
   * approval), with no new key waiting to be accepted, and not now showing a
   * key an admin refused. Requests it signs with its pinned key are still
   * heard while a new key waits; see federationAuth.
   */
  static isTrusted(instance: any): boolean {
    return instance?.trust === "approved" && !instance.pendingWellKnown && !instance.rejectedPublicKey;
  }

  /** A new instance waits for an admin when approvals are required, unless the allow list names it. */
  private static initialTrust(domain: string): InstanceTrust {
    const { approvalRequired, allowedInstances } = ConfigLibrary.getFederationConfig();
    return approvalRequired && !allowedInstances.includes(domain) ? "pending" : "approved";
  }

  /** The row for a domain, made bare (no key yet) the first time we hear of it. */
  static async ensure(domain: string) {
    const existing = await Instance.findOne({ where: { baseUrl: domain } });
    if (existing) return existing;
    try {
      return await Instance.create({ baseUrl: domain, livekitServerUrl: "", trust: this.initialTrust(domain) });
    } catch {
      // made by a concurrent request in the meantime
      return Instance.findOne({ where: { baseUrl: domain } });
    }
  }

  /**
   * Save what an instance's well-known file says about it. The first key we
   * see is pinned; a different one later is kept aside for an admin to accept
   * or refuse, and until then nothing else in the file is taken either.
   */
  static async upsert(domain: string, wellKnown: IRefractWellKnown) {
    const row = await this.ensure(domain);
    const now = new Date();
    const addresses = {
      federationUrl: wellKnown.federation_url,
      livekitServerUrl: wellKnown.livekit_url ?? "",
      lastFetchedAt: now,
    };
    if (!row.publicKey) {
      await row.update({ ...addresses, publicKey: wellKnown.public_key, keyPinnedAt: now });
    } else if (row.publicKey === wellKnown.public_key) {
      // the key we know: its addresses may have moved, and any other key it showed is gone again
      await row.update({ ...addresses, pendingWellKnown: null, pendingKeySeenAt: null, rejectedPublicKey: null });
    } else if (wellKnown.public_key === row.rejectedPublicKey) {
      await row.update({ lastFetchedAt: now });
    } else if (pendingWellKnown(row)?.public_key !== wellKnown.public_key) {
      appLogger.warn("[federation] instance shows a new signing key; it waits for an admin", { domain });
      await row.update({ pendingWellKnown: JSON.stringify(wellKnown), pendingKeySeenAt: now, lastFetchedAt: now });
    } else {
      await row.update({ lastFetchedAt: now });
    }
    // its voice server may be new to the page's CSP
    await this.refreshLivekitUrls();
    return row;
  }

  /**
   * The Instance row for a domain we may federate with, reading its well-known
   * file when we have none. Throws for a domain that policy refuses, or one we
   * have never read that can't be reached.
   *
   * One we already know is answered from what we hold, however old: what we
   * trust is its key, and nothing a person is waiting on should wait for its
   * file, or fail because the file can't be read just then. A file older than
   * a day is read again in the background, for a new address or key.
   * `refresh` reads it now; `evenIfDown` as for `fetchWellKnown`.
   */
  static async resolve(domain: string, options: { refresh?: boolean; evenIfDown?: boolean } = {}) {
    FederationPolicy.assertAllowed(domain);
    const existing = await Instance.findOne({ where: { baseUrl: domain } });
    const known = !!existing?.publicKey && !!existing.federationUrl;
    if (known && !options.refresh) {
      const age = existing.lastFetchedAt ? Date.now() - new Date(existing.lastFetchedAt).getTime() : Infinity;
      if (age >= WELL_KNOWN_MAX_AGE_MS) void this.refreshInBackground(domain);
      return existing;
    }
    return this.upsert(domain, await this.fetchWellKnown(domain, { evenIfDown: options.evenIfDown }));
  }

  /** Read a known instance's file again without anyone waiting on it; tried again in a while if it can't be. */
  private static async refreshInBackground(domain: string): Promise<void> {
    try {
      if (!(await redisStorage.federation.throttle(`wellknown-stale:${domain}`, BACKGROUND_REFRESH_SECONDS))) return;
      await this.upsert(domain, await this.fetchWellKnown(domain));
    } catch (error: any) {
      appLogger.debug("[federation] could not read an instance's file again; using what is held", {
        domain,
        error: error?.message,
      });
    }
  }

  /**
   * Read the well-known file of an instance a request claims to be from, when
   * we have never read it. Throttled per domain, so unsigned requests naming
   * domains can't make us fetch from them at will. Null when throttled or
   * unreachable.
   */
  static async discover(domain: string) {
    if (!(await redisStorage.federation.throttle(`discover:${domain}`, DISCOVER_THROTTLE_SECONDS))) return null;
    try {
      // it has just been in touch, so it is read even if our own requests to it failed lately
      return await this.resolve(domain, { refresh: true, evenIfDown: true });
    } catch (error: any) {
      appLogger.warn("[federation] could not discover instance", { domain, error: error?.message });
      return null;
    }
  }

  /**
   * Read an instance's well-known file again after one of its signatures
   * failed, in case it rotated its key: a new key is set aside for an admin,
   * never used to verify the request that prompted it. Throttled, so a stream
   * of bad requests can't turn into a stream of fetches. Null when throttled
   * or unreachable.
   */
  static async refresh(domain: string) {
    if (!(await redisStorage.federation.throttle(`wellknown:${domain}`, REFRESH_THROTTLE_SECONDS))) return null;
    try {
      return await this.resolve(domain, { refresh: true, evenIfDown: true });
    } catch (error: any) {
      appLogger.warn("[federation] could not refresh instance", { domain, error: error?.message });
      return null;
    }
  }

  static async getById(instanceId: number) {
    return Instance.findByPk(instanceId);
  }

  static async getByDomain(domain: string) {
    return Instance.findOne({ where: { baseUrl: domain } });
  }

  static async markSeen(instanceId: number, ok: boolean): Promise<void> {
    await Instance.update(ok ? { lastSeenAt: new Date() } : { lastErrorAt: new Date() }, {
      where: { id: instanceId },
    });
    // what follows from it answering, or being heard from, is FederationAvailability's
  }
}
