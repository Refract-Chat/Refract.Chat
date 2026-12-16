import { createHash } from "node:crypto";

import { FEDERATION_HEADERS } from "@refract-chat/sdk";

import FederationKeys from "./keys";
import FederationPolicy from "./policy";

/** How far apart two instances' clocks (and a request's delivery) may be. */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface ISigningParts {
  method: string;
  /** path and query, exactly as the receiver sees them */
  path: string;
  instance: string;
  target: string;
  date: string;
  digest: string;
  actor: string | null;
}

export function digestOf(body: Buffer | string): string {
  return `sha-256=${createHash("sha256").update(body).digest("base64")}`;
}

/**
 * What a signature covers. Every part that changes what the request means is
 * in it: who sent it, who it is for, when, the body, and the user it acts for.
 */
export function signingString(parts: ISigningParts): string {
  return [
    parts.method.toUpperCase(),
    parts.path,
    parts.instance,
    parts.target,
    parts.date,
    parts.digest,
    parts.actor ?? "",
  ].join("\n");
}

/** Headers for a request from this instance to `target`. */
export function signedHeaders(options: {
  method: string;
  path: string;
  target: string;
  body: string;
  actor?: string | null;
}): Record<string, string> {
  const parts: ISigningParts = {
    method: options.method,
    path: options.path,
    instance: FederationPolicy.localDomain(),
    target: options.target,
    date: new Date().toISOString(),
    digest: digestOf(options.body),
    actor: options.actor ?? null,
  };
  const headers: Record<string, string> = {
    [FEDERATION_HEADERS.instance]: parts.instance,
    [FEDERATION_HEADERS.target]: parts.target,
    [FEDERATION_HEADERS.date]: parts.date,
    [FEDERATION_HEADERS.digest]: parts.digest,
    [FEDERATION_HEADERS.signature]: FederationKeys.sign(signingString(parts)),
  };
  if (parts.actor) headers[FEDERATION_HEADERS.actor] = parts.actor;
  return headers;
}

/** Whether a signed date is close enough to now to accept. */
export function isFreshDate(date: string, now = Date.now()): boolean {
  const time = Date.parse(date);
  return Number.isFinite(time) && Math.abs(now - time) <= MAX_CLOCK_SKEW_MS;
}
