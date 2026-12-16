import express from "express";
import { BlockList, isIP } from "node:net";
import { sendError } from "../lib/responseHelper";
import { normalizeIp } from "../lib/ipAddress";
import { appLogger } from "./logging";
import { buildContentSecurityPolicy } from "../lib/contentSecurityPolicy";
import ActivityService from "../services/activity";
import ConfigLibrary from "../lib/config";
import InstanceRegistry from "../federation/registry";
import {
  SECURITY_HEADERS_ENABLED,
  REFERRER_POLICY,
  X_DOWNLOAD_OPTIONS,
  X_CONTENT_TYPE_OPTIONS,
  CSP_DIRECTIVES_OVERRIDE,
  LIVEKIT_PUBLIC_URL,
  TRUST_PROXY,
  TRUST_PROXY_IPS,
  TRUST_PROXY_HEADER,
  isDevelopment,
  BASE_DOMAIN,
  BASE_URL,
} from "../lib/const";

/**
 * Calls need the camera, microphone and screen share, so those stay open to this origin. Every
 * other feature the app does not use is switched off, for the page and any frame it holds.
 */
const PERMISSIONS_POLICY =
  "camera=(self), microphone=(self), display-capture=(self), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), payment=(), accelerometer=(), gyroscope=(), magnetometer=(), browsing-topics=()";

/**
 * middleware to set security headers in production
 * default CSP includes the LiveKit domain (livekit.${BASE_DOMAIN})
 */
export async function securityHeaders(req: express.Request, res: express.Response, next: express.NextFunction) {
  // only apply security headers in production or if explicitly enabled
  if (!SECURITY_HEADERS_ENABLED && isDevelopment()) {
    return next();
  }

  // set default security headers
  res.set("X-Content-Type-Options", X_CONTENT_TYPE_OPTIONS);
  res.set("X-Download-Options", X_DOWNLOAD_OPTIONS);
  res.set("Referrer-Policy", REFERRER_POLICY);
  res.set("X-Frame-Options", "DENY");
  res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // the browsers' old XSS filter could itself be abused; the CSP does this job now
  res.set("X-XSS-Protection", "0");
  res.set("Permissions-Policy", PERMISSIONS_POLICY);

  const { gifgooderOrigin } = ConfigLibrary.getGifConfig();

  // the operator's policy as given, or ours with the registered activities' frames
  res.set(
    "Content-Security-Policy",
    CSP_DIRECTIVES_OVERRIDE ||
      buildContentSecurityPolicy(
        LIVEKIT_PUBLIC_URL,
        ActivityService.cachedFrameOrigins(),
        InstanceRegistry.cachedLivekitUrls(),
        gifgooderOrigin ? [gifgooderOrigin] : [],
      ),
  );

  next();
}

const familyOf = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

/**
 * Trusted proxies as a BlockList, so an entry can be a single address or a CIDR
 * range (e.g. the reverse proxy's Docker network, whose container address can
 * change when it is recreated). Entries that don't parse are skipped.
 */
function trustedProxyList(entries: readonly string[], onInvalid?: (entry: string) => void): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    // an address with an optional prefix length; a stray "/" must not become a /0 range that trusts every address
    const [, rawIp, prefix] = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(entry.trim()) ?? [];
    const address = normalizeIp(rawIp || "");
    try {
      if (!isIP(address)) throw new Error("not an address");
      if (prefix === undefined) list.addAddress(address, familyOf(address));
      else list.addSubnet(address, Number(prefix), familyOf(address));
    } catch {
      onInvalid?.(entry);
    }
  }
  return list;
}

const configuredProxies = trustedProxyList(TRUST_PROXY ? TRUST_PROXY_IPS : []);

/**
 * The forwarded client address on a request: the configured header first, then
 * whichever of X-Forwarded-For / X-Real-IP the proxy sent instead. Both are
 * only believed from a trusted proxy (see resolveClientIp).
 */
export function forwardedClientHeader(get: (name: string) => string | string[] | undefined): string | undefined {
  for (const name of [TRUST_PROXY_HEADER, "X-Forwarded-For", "X-Real-IP"]) {
    const value = get(name.toLowerCase());
    const first = Array.isArray(value) ? value[0] : value;
    if (first) return first;
  }
  return undefined;
}

// peers already warned about, so a misconfigured proxy is reported once rather than per request;
// capped, after which new peers go unreported rather than growing the set or flooding the log
const warnedUntrustedPeers = new Set<string>();

/**
 * The address a connection really came from.
 *
 * The forwarded header is only believed when the direct peer is an allowlisted
 * proxy; anyone else could put any address there. Shared by HTTP requests and
 * socket handshakes so both see the same address for the same client.
 */
export function resolveClientIp(
  remoteAddress: string | undefined,
  forwardedHeader: string | undefined,
  trustedProxyIps?: readonly string[],
): string {
  appLogger.debug(`Resolving client IP for remote address: ${remoteAddress}, forwarded header: ${forwardedHeader}`);

  let client = normalizeIp(remoteAddress || "");
  const trusted = trustedProxyIps ? trustedProxyList(trustedProxyIps) : configuredProxies;
  const isTrusted = (address: string) => isIP(address) > 0 && trusted.check(address, familyOf(address));

  // a forwarded header from a peer we don't trust is ignored; when that peer is really the
  // reverse proxy, every client shares its address, so say so (once per peer)
  if (
    forwardedHeader &&
    !trustedProxyIps &&
    !isTrusted(client) &&
    !warnedUntrustedPeers.has(client) &&
    warnedUntrustedPeers.size < 50
  ) {
    warnedUntrustedPeers.add(client);
    appLogger.warn(
      "ignoring forwarded client address from an untrusted peer; if this is your reverse proxy, " +
        "set TRUST_PROXY=true and add it (or its network, e.g. 10.5.0.0/24) to TRUST_PROXY_IPS",
      { peer: client, trustProxy: TRUST_PROXY, trustedProxyIps: TRUST_PROXY_IPS },
    );
  }

  // A proxy may append to a header supplied by the client. Walk from the direct
  // peer back to the first untrusted hop; anything before that hop is untrusted.
  for (const hop of (forwardedHeader?.split(",") ?? []).reverse()) {
    if (!isTrusted(client)) break;
    const address = normalizeIp(hop);
    if (!isIP(address) || address.includes("%")) break;
    client = address;
  }
  return client;
}

/** Log once at boot how client addresses are resolved, so a proxy misconfiguration is visible. */
export function logProxyConfiguration() {
  if (!TRUST_PROXY) {
    appLogger.info("Client IPs: TRUST_PROXY is off, using each connection's direct address");
    return;
  }
  appLogger.info(
    `Client IPs: trusting ${TRUST_PROXY_HEADER} (then X-Forwarded-For / X-Real-IP) from ${TRUST_PROXY_IPS.join(", ")}`,
  );
  trustedProxyList(TRUST_PROXY_IPS, (entry) =>
    appLogger.warn(`TRUST_PROXY_IPS entry "${entry}" is not an IP address or CIDR range and is ignored`),
  );
}

/**
 * middleware to configure trust proxy with IP allowlist
 * extracts and normalizes the real client IP from forwarded headers
 * trusts X-Forwarded-For and other proxy headers from allowed IPs only
 * handles multiple upstream proxies by allowlisting trusted proxy IPs
 *
 * set TRUST_PROXY=true and TRUST_PROXY_IPS=ip1,ip2,... to enable
 * injects normalized client IP into req.clientIp - the direct peer's address
 * when the request did not come through a trusted proxy
 */
export function trustProxyMiddleware(req: express.Request, res: express.Response, next: express.NextFunction) {
  // always capture the user agent on the request object; other code can
  // rely on this instead of reaching back into headers repeatedly.
  req.userAgent = req.get("user-agent") || "";

  const remoteIp = req.socket.remoteAddress || "";
  if (TRUST_PROXY) {
    // configure express to trust proxy headers
    req.app.set("trust proxy", (addr: string) => {
      const address = normalizeIp(addr);
      return isIP(address) > 0 && configuredProxies.check(address, familyOf(address));
    });
  }

  req.clientIp = resolveClientIp(
    remoteIp,
    forwardedClientHeader((name) => req.get(name)),
  );

  next();
}

/**
 * middleware to set additional production security settings
 */
export function productionSecurityMiddleware(req: express.Request, res: express.Response, next: express.NextFunction) {
  // hide Express version
  res.removeHeader("X-Powered-By");

  // set no-cache headers for sensitive endpoints
  if (req.path.includes("/api/") || req.path.includes("/auth")) {
    res.set("Cache-Control", "private, no-cache, no-store, must-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }

  next();
}

/**
 * middleware to prevent hotlinking of media files
 * allows requests from same domain or direct file access (no referer)
 * blocks requests from external domains
 */

export function preventMediaHotlinking(req: express.Request, res: express.Response, next: express.NextFunction) {
  // allow requests without referer (direct access, command line, etc.)
  const referer = req.get("referer");
  if (!referer) {
    return next();
  }

  // extract domain from configured BASE_DOMAIN or BASE_URL
  const allowedDomain = BASE_DOMAIN ? BASE_DOMAIN.toLowerCase() : undefined;
  const baseUrlHost = BASE_URL ? new URL(BASE_URL).hostname.toLowerCase() : undefined;

  let refererDomain: string | null = null;
  try {
    refererDomain = new URL(referer).hostname.toLowerCase();
  } catch {
    // an invalid referer is denied below
  }
  if (refererDomain && (refererDomain === allowedDomain || refererDomain === baseUrlHost)) {
    return next();
  }

  // deny hotlinking from other domains, naming both so a page on another name (e.g. an internal one) is clear
  sendError(
    res,
    "insufficient_permissions",
    `Media hotlinking blocked: this media is only served to pages on ${baseUrlHost ?? allowedDomain ?? "this instance's domain"}, not ${refererDomain ?? "an unreadable referrer"}.`,
    403,
  );
}
