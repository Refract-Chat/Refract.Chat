import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import express from "express";

import ConfigLibrary from "../lib/config";
import { isDevelopment } from "../lib/const";
import { appLogger } from "./logging";

const defaultRateLimitOptions = {
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  statusCode: 429, // Status code to return when the limit is exceeded
  message: {
    success: false,
    error: { code: "rate_limited", message: "Too many requests. Wait a moment and try again." },
  },
  // the client address can be IPv6 even when this container isn't (it comes from the proxy's
  // forwarded header); ipKeyGenerator buckets IPv6 by /56 so one host can't rotate through its
  // prefix for fresh allowances. IPv4 passes through unchanged.
  keyGenerator: (req: express.Request) => {
    const ip = req.clientIp || req.ip;
    return ip ? ipKeyGenerator(ip) : "unknown";
  },
};

const MINUTE = 60 * 1000;

// each allowance is an instance setting; the windows are fixed
export const RATE_LIMITS = {
  read: { windowMs: MINUTE, configKey: "rateLimits.readsPerMinute" },
  write: { windowMs: MINUTE, configKey: "rateLimits.writesPerMinute" },
  auth: { windowMs: 15 * MINUTE, configKey: "rateLimits.signInsPer15Minutes" },
  // renewing a session proves a token rather than guessing a password, and shares an address with
  // everyone behind it; sharing `auth` would let their failed logins block it, and it them
  authRefresh: { windowMs: 15 * MINUTE, configKey: "rateLimits.sessionRefreshesPer15Minutes" },
  // the sign-in interstitial polls its status every few seconds while it waits for
  // verification or approval; sharing `auth` would exhaust that bucket within a minute
  authStatus: { windowMs: MINUTE, configKey: "rateLimits.signInStatusChecksPerMinute" },
  upload: { windowMs: MINUTE, configKey: "rateLimits.uploadsPerMinute" },
  admin: { windowMs: MINUTE, configKey: "rateLimits.adminRequestsPerMinute" },
  // verification emails: requesting a resend and opening the link. Each account also has its
  // own resend cooldown in the controller, so this only guards against abuse
  emailVerification: { windowMs: 15 * MINUTE, configKey: "rateLimits.emailVerificationsPer15Minutes" },
  // requests from other instances, counted per instance once their signature checks out
  federation: { windowMs: MINUTE, configKey: "federation.requestsPerMinute" },
  // files other instances fetch from us by GUID, for their people opening pictures and attachments
  federationMedia: { windowMs: MINUTE, configKey: "federation.mediaRequestsPerMinute" },
  // what pages open together in a call send each other, passed between instances: many small
  // requests while a call has an activity open, which must not use up what everything else is allowed
  federationActivity: { windowMs: MINUTE, configKey: "federation.activityRequestsPerMinute" },
  // used for both request-reset and reset endpoints; deliberately tighter
  passwordReset: { windowMs: 60 * MINUTE, configKey: "rateLimits.passwordResetsPerHour" },
};

export type RateLimitType = keyof typeof RATE_LIMITS;

export interface RateLimitOptions {
  type?: RateLimitType;
  windowMs?: number;
  max?: number;
  identifier?: string;
}

export const ensureRateLimit = (options: RateLimitOptions = {}) => {
  // skip rate limiting outside production
  if (isDevelopment()) {
    console.warn("Rate limiting is disabled in non-production environment");
    return (req, res, next) => next();
  }

  const preset = options.type ? RATE_LIMITS[options.type] : undefined;
  return rateLimit({
    ...defaultRateLimitOptions,
    // several instances can share an address, and one instance can have several
    ...(options.type === "federation" || options.type === "federationMedia" || options.type === "federationActivity"
      ? {
          keyGenerator: (req: express.Request) =>
            req.federation ? `instance:${req.federation.instance.baseUrl}` : defaultRateLimitOptions.keyGenerator(req),
        }
      : {}),
    windowMs: options.windowMs ?? preset?.windowMs ?? MINUTE,
    // read on each request so a saved setting applies at once
    max: () => options.max ?? (preset ? ConfigLibrary.getRequestLimit(preset.configKey) : 60),
    identifier: options.identifier || options.type || "default",
    // log every rejection so a throttled client is visible in the server log
    handler: (req: express.Request, res: express.Response, _next: express.NextFunction, optionsUsed) => {
      appLogger.warn("rate limited", {
        type: options.type || "default",
        method: req.method,
        path: req.originalUrl,
        key: defaultRateLimitOptions.keyGenerator(req),
      });
      res.status(optionsUsed.statusCode).send(optionsUsed.message);
    },
  });
};
