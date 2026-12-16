import { API_ERROR_MESSAGES, GUID, IErrorCode, displayInstanceDomain } from "@refract-chat/sdk";

import { ApplicationError } from "../lib/applicationError";
import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import { PeerDownError, peerFetch } from "./http";
import FederationPolicy from "./policy";
import InstanceRegistry, { readLimited, readLimitedBytes } from "./registry";
import { FederationResponse, FederationResponseOf, SchemaError, checkResponse } from "./schema";
import { signedHeaders } from "./signing";

const REQUEST_TIMEOUT_MS = 10_000;
/** A check that an instance is there asks nothing of it, so it is given less time to answer. */
const PING_TIMEOUT_MS = 5_000;
/** A proxy answering for an instance that isn't there. */
const GATEWAY_STATUSES = [502, 503, 504];
/** A server snapshot with its recent messages is the largest thing one instance sends another. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** How long an instance that just answered a signed request is taken to still accept us. */
const DELIVERABLE_SECONDS = 60;
/** How long another instance may look up one of our users after we sent it a request signed as them. */
const INTRODUCED_SECONDS = 10 * 60;

/**
 * Another instance refusing to deal with us, told as what it means here: its
 * own code would say "waiting for an administrator here", which is backwards
 * for the person on this side.
 */
const REMOTE_REFUSALS: Partial<Record<IErrorCode, { code: IErrorCode; message: (name: string) => string }>> = {
  instance_pending_approval: {
    code: "federation_remote_pending",
    message: (name) => `${name} hasn't approved this instance yet. Try again once its administrator has.`,
  },
  federation_instance_blocked: {
    code: "federation_remote_blocked",
    message: (name) => `${name} does not accept anything from this instance.`,
  },
  federation_signature_invalid: {
    code: "federation_remote_key_rejected",
    message: (name) => `${name} does not recognise this instance's signing key.`,
  },
  federation_disabled: {
    code: "federation_remote_disabled",
    message: (name) => `${name} does not connect to other instances.`,
  },
};

/** Why we won't talk to an instance ourselves, naming it. */
const LOCAL_REFUSALS: Record<"rejected" | "key" | "pending", { code: IErrorCode; message: (name: string) => string }> =
  {
    rejected: {
      code: "federation_instance_blocked",
      message: (name) => `This instance does not connect to ${name}.`,
    },
    key: {
      code: "federation_key_pending",
      message: (name) => `${name} changed its signing key. An administrator here must accept the new key.`,
    },
    pending: {
      code: "instance_pending_approval",
      message: (name) => `${name} is waiting for an administrator here to approve it.`,
    },
  };

/**
 * Another instance refused a request, or could not be reached.
 *
 * A refusal keeps the other instance's own error, so someone joining with an
 * expired invite on another instance is told the invite expired. `retryable`
 * says whether trying again later could work, for the outbox. `down` says the
 * instance itself gave no answer: no connection, no reply in time, or its
 * proxy answering for it. Anything else, a refusal or an error of its own
 * included, came from an instance that is there.
 */
export class FederationRequestError extends ApplicationError {
  constructor(
    public domain: string,
    status: number,
    code: IErrorCode,
    message: string,
    public retryable: boolean,
    public down = false,
    /** the status the other instance itself answered with, when it answered at all */
    public remoteStatus?: number,
  ) {
    super(code, message, status);
  }
}

// required when used: availability reaches back here to ask instances whether they are there
const availability = () => require("./availability").default as typeof import("./availability").default;

/** Bookkeeping about an instance must never be why a request fails, or the reason one does. */
async function quietly(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error: any) {
    appLogger.warn("[federation] could not record how an instance answered", { error: error?.message });
  }
}

function remoteError(domain: string, status: number, body: any): FederationRequestError {
  const remote = body?.error;
  const known = typeof remote?.code === "string" && remote.code in API_ERROR_MESSAGES;
  // a 5xx or a 429 may pass; anything else is the other instance saying no
  const retryable = status >= 500 || status === 429;
  const refusal = known && status < 500 ? REMOTE_REFUSALS[remote.code as IErrorCode] : undefined;
  if (refusal) {
    return new FederationRequestError(
      domain,
      status,
      refusal.code,
      refusal.message(displayInstanceDomain(domain)),
      false,
    );
  }
  if (known && status < 500) {
    const message = typeof remote.message === "string" ? remote.message.slice(0, 500) : undefined;
    return new FederationRequestError(
      domain,
      status,
      remote.code,
      message || API_ERROR_MESSAGES[remote.code as IErrorCode],
      retryable,
    );
  }
  return new FederationRequestError(
    domain,
    502,
    "federation_instance_unreachable",
    `${displayInstanceDomain(domain)} could not be reached. Please try again later.`,
    retryable,
    GATEWAY_STATUSES.includes(status),
    status,
  );
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type RequestOptions = { body?: unknown; actor?: string | null; bytes?: true };
type Requester = (domain: string, method: Method, path: string, options: RequestOptions) => Promise<any>;
/** `expect` names the schema the answer must pass; it comes back checked, with unknown fields dropped. */
type CheckedRequestOptions<K extends FederationResponse> = RequestOptions & { expect: K };

let testRequester: Requester | null = null;

/**
 * Signed requests from this instance to another, for things a person is
 * waiting on: looking someone up, joining a server, sending a message to a
 * channel that lives elsewhere. Events that can wait go through the outbox.
 */
export default class FederationClient {
  static async request<K extends FederationResponse>(
    domain: string,
    method: Method,
    path: string,
    options: CheckedRequestOptions<K>,
  ): Promise<FederationResponseOf<K>>;
  static async request<T = any>(domain: string, method: Method, path: string, options?: RequestOptions): Promise<T>;
  static async request(
    domain: string,
    method: Method,
    path: string,
    options: RequestOptions & { expect?: FederationResponse } = {},
  ): Promise<unknown> {
    const { expect, ...sent } = options;
    const data = await this.send(domain, method, path, sent);
    if (!expect) return data;
    const dropped: string[] = [];
    try {
      const checked = checkResponse(expect, domain, FederationPolicy.localDomain(), data, dropped);
      if (dropped.length)
        appLogger.warn("[federation] left out unusable items of an answer", { domain, method, path, dropped });
      return checked;
    } catch (error) {
      if (!(error instanceof SchemaError)) throw error;
      appLogger.warn("[federation] unusable answer", { domain, method, path, reason: error.message });
      throw new FederationRequestError(
        domain,
        502,
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        false,
      );
    }
  }

  /**
   * Fetch a file another instance holds, by a signed GET: at most `maxBytes`
   * of it, or a refusal. For media, which it serves by GUID to instances it
   * trusts.
   */
  static async fetchBytes(
    domain: string,
    path: string,
    options: { maxBytes: number; timeoutMs?: number },
  ): Promise<Buffer> {
    const tooLarge = () =>
      new FederationRequestError(
        domain,
        502,
        "federation_instance_unreachable",
        "That file is larger than this instance accepts.",
        false,
      );
    if (testRequester) {
      const data = await testRequester(domain, "GET", path, { bytes: true });
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (bytes.length > options.maxBytes) throw tooLarge();
      return bytes;
    }
    const instance = await this.trusted(domain);
    const url = new URL(`${instance.federationUrl}${path}`);
    let response: Response;
    try {
      response = await peerFetch(domain, url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
        headers: signedHeaders({ method: "GET", path: url.pathname + url.search, target: domain, body: "" }),
      });
    } catch (error: any) {
      if (!(error instanceof PeerDownError)) await InstanceRegistry.markSeen(instance.id, false);
      await this.gaveNoAnswer(domain);
      appLogger.warn("[federation] file fetch failed", { domain, path, error: error?.message });
      throw new FederationRequestError(
        domain,
        502,
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        true,
        true,
      );
    }
    if (!response.ok) {
      let data: any = null;
      try {
        data = JSON.parse(await readLimited(response, 64 * 1024));
      } catch {
        data = null;
      }
      await this.answered(instance, response.status);
      throw remoteError(domain, response.status, data);
    }
    let bytes: Buffer;
    try {
      bytes = await readLimitedBytes(response, options.maxBytes);
    } catch {
      throw tooLarge();
    }
    await InstanceRegistry.markSeen(instance.id, true);
    await this.answered(instance, response.status);
    return bytes;
  }

  /** It gave no answer: it is checked again soon, and what waits for it goes once it does. */
  private static gaveNoAnswer(domain: string): Promise<void> {
    return quietly(() => redisStorage.federation.armProbe(domain));
  }

  /**
   * It answered with this status. Its proxy answering for it is no answer.
   * Taking the request, or refusing it, shows it is there and working, and
   * what waits for it goes. An error of its own, or being told to slow down,
   * shows neither: sending it more at once would only fail the same way.
   */
  private static answered(instance: any, status: number): Promise<void> {
    if (GATEWAY_STATUSES.includes(status)) return this.gaveNoAnswer(instance.baseUrl);
    if (status >= 500 || status === 429) return Promise.resolve();
    return quietly(() => availability().reached(instance));
  }

  /**
   * Whether an instance's federation API is there and working: a signed
   * request that asks nothing of it, made even while the instance is being
   * left alone after failures. A refusal counts (an older instance has no such
   * route, and says so); no answer, its proxy answering for it, or an error of
   * its own does not. False too for one we won't talk to. What follows from
   * the answer is the caller's (FederationAvailability).
   */
  static async ping(domain: string): Promise<boolean> {
    const refused = (error: unknown) => error instanceof FederationRequestError && !error.down && !error.retryable;
    if (testRequester) {
      try {
        await testRequester(domain, "GET", "/ping", {});
        return true;
      } catch (error) {
        return refused(error);
      }
    }
    try {
      await this.trusted(domain);
    } catch {
      return false;
    }
    try {
      await this.send(domain, "GET", "/ping", {}, { probe: true });
      return true;
    } catch (error) {
      return refused(error);
    }
  }

  /** An instance we may send to now, or the reason we may not. */
  private static async trusted(domain: string) {
    const instance = await InstanceRegistry.resolve(domain);
    if (!InstanceRegistry.isTrusted(instance)) {
      const refusal =
        LOCAL_REFUSALS[
          instance.trust === "rejected" || instance.rejectedPublicKey
            ? "rejected"
            : instance.pendingWellKnown
              ? "key"
              : "pending"
        ];
      throw new FederationRequestError(
        domain,
        403,
        refusal.code,
        refusal.message(displayInstanceDomain(domain)),
        false,
      );
    }
    return instance;
  }

  /**
   * Check, before something is made here for someone elsewhere, that their
   * instance will take it: that we trust it, that it answers a signed request
   * for them, and that their own settings let `actorGuid` do it. A friend
   * request (`search`) follows who can find them; a conversation or a message
   * (`message`) follows who can message them. Otherwise it throws why, with
   * their instance's reason, rather than the outbox quietly parking or losing
   * it. A pass is remembered for a minute.
   */
  static async assertDeliverable(
    domain: string,
    userGuid: GUID,
    actorGuid: GUID,
    purpose: "search" | "message",
  ): Promise<void> {
    const key = `deliverable:${domain}:${purpose}:${actorGuid}:${userGuid}`;
    if (!testRequester) {
      const instance = await this.trusted(domain);
      // marked unreachable: what we sent would only wait, so it isn't made at all
      if (instance.status === "unavailable") {
        throw new FederationRequestError(
          domain,
          502,
          "federation_instance_unreachable",
          `${displayInstanceDomain(domain)} is unreachable right now. Please try again later.`,
          true,
        );
      }
    }
    if (!(await redisStorage.federation.throttle(key, DELIVERABLE_SECONDS))) return;
    try {
      await this.request(domain, "GET", `/users/${encodeURIComponent(userGuid)}?${purpose}=1`, { actor: actorGuid });
    } catch (error) {
      await redisStorage.federation.releaseThrottle(key);
      throw error;
    }
  }

  /**
   * `probe` is a check that the instance is there: made even while it is being
   * left alone after failures, and what follows from its answer is the caller's.
   */
  private static async send(
    domain: string,
    method: Method,
    path: string,
    options: RequestOptions,
    how: { probe?: boolean } = {},
  ): Promise<any> {
    // signed as one of ours: the other instance may look them up to know who asks
    if (options.actor) await redisStorage.federation.markIntroduced(domain, options.actor, INTRODUCED_SECONDS);
    if (testRequester) return testRequester(domain, method, path, options);
    const instance = await this.trusted(domain);
    const url = new URL(`${instance.federationUrl}${path}`);
    const body = options.body === undefined ? "" : JSON.stringify(options.body);

    let response: Response;
    try {
      response = await peerFetch(
        domain,
        url,
        {
          method,
          body: body || undefined,
          redirect: "error",
          signal: AbortSignal.timeout(how.probe ? PING_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
          headers: {
            accept: "application/json",
            ...(body ? { "content-type": "application/json" } : {}),
            ...signedHeaders({ method, path: url.pathname + url.search, target: domain, body, actor: options.actor }),
          },
        },
        { evenIfDown: how.probe },
      );
    } catch (error: any) {
      if (!(error instanceof PeerDownError)) await InstanceRegistry.markSeen(instance.id, false);
      if (!how.probe) await this.gaveNoAnswer(domain);
      appLogger.warn("[federation] request failed", { domain, method, path, error: error?.message });
      throw new FederationRequestError(
        domain,
        502,
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        true,
        true,
      );
    }

    let data: any = null;
    try {
      const text = await readLimited(response, MAX_RESPONSE_BYTES);
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (!response.ok) {
      if (response.status >= 500) await InstanceRegistry.markSeen(instance.id, false);
      if (!how.probe) await this.answered(instance, response.status);
      throw remoteError(domain, response.status, data);
    }
    if (!data || typeof data !== "object") {
      // something other than the instance answered for it
      if (!how.probe) await this.gaveNoAnswer(domain);
      throw remoteError(domain, 502, null);
    }
    await InstanceRegistry.markSeen(instance.id, true);
    if (!how.probe) await this.answered(instance, response.status);
    return data;
  }

  /** Tests answer for the other instance instead of reaching one over HTTP. */
  static setRequesterForTests(requester: Requester | null): void {
    testRequester = requester;
  }
}
