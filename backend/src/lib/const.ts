import "dotenv/config";

import path from "node:path";

import { normalizeInstanceDomain } from "@refract-chat/sdk";

// Core

// unset means production, so a deployment that forgets it gets the safe behaviour
export const NODE_ENV = process.env.NODE_ENV || "production";

/**
 * Whether this is a development instance: anything but production. The one switch for what
 * production never allows: federation over plain http and to private addresses, activity pages
 * on localhost, the audio test panel, and no rate limits or security headers. Read when asked,
 * so tests can change NODE_ENV.
 */
export const isDevelopment = (): boolean => (process.env.NODE_ENV || "production") !== "production";

export const BASE_DOMAIN = process.env.BASE_DOMAIN || undefined;
export const BASE_URL = process.env.BASE_URL || undefined;

// This instance's identity: the domain inside every GUID and user@instance
// address. Other instances refer to our objects by it, so it must never change
// once anything exists. Only development and tests fall back to localhost
// BASE_DOMAIN must already be xn-- for an international name: the URLs built from it aren't converted
export const INSTANCE_DOMAIN: string | undefined = BASE_DOMAIN
  ? (/^[\0-\x7f]*$/.test(BASE_DOMAIN) && normalizeInstanceDomain(BASE_DOMAIN)) || undefined
  : isDevelopment()
    ? "localhost"
    : undefined;

export const SERVER_PORT = process.env.SERVER_PORT || 8778;
export const SERVER_HOST = process.env.SERVER_HOST || undefined;
// the status process (-w status) answers on loopback here, inside the container only
export const STATUS_PORT = Number(process.env.STATUS_PORT || 8781);
export const LOG_LEVEL = process.env.LOG_LEVEL || "warn";
// json: one JSON object per line, for whatever hosts the instance; pretty: text, for reading in a terminal
export const LOG_FORMAT = process.env.LOG_FORMAT || (isDevelopment() ? "pretty" : "json");

// Everything the server keeps on disk (local media, its keys, push relay state) sits under one directory.
// Read on each call, as tests switch it
export const dataPath = (...parts: string[]) => path.join(process.env.DATA_DIR?.trim() || "./.data", ...parts);

// Security

export const JWT_SECRET = process.env.JWT_SECRET || undefined;
export const CORS_ORIGIN_VALUE = process.env.CORS_ORIGIN_VALUE || `https://${BASE_DOMAIN}`;

// Security Headers
export const SECURITY_HEADERS_ENABLED = process.env.SECURITY_HEADERS_ENABLED !== "false";
export const REFERRER_POLICY = process.env.REFERRER_POLICY || "strict-origin-when-cross-origin";
export const X_DOWNLOAD_OPTIONS = process.env.X_DOWNLOAD_OPTIONS || "noopen";
export const X_CONTENT_TYPE_OPTIONS = process.env.X_CONTENT_TYPE_OPTIONS || "nosniff";

// Proxy Trust Configuration
export const TRUST_PROXY = process.env.TRUST_PROXY === "true";
export const TRUST_PROXY_IPS = (process.env.TRUST_PROXY_IPS || "127.0.0.1,::1").split(",").map((ip) => ip.trim());
export const TRUST_PROXY_HEADER = process.env.TRUST_PROXY_HEADER || "X-Forwarded-For";

// Redis

export const REDIS_URL = process.env.REDIS_URL || undefined;

// MeiliSearch - required outside tests. It only holds a rebuildable index of
// message ids, so it needs no backup

export const MEILI_URL = process.env.MEILI_URL || undefined;
export const MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || undefined;
// lets several instances (or a test run) share one Meilisearch without colliding
export const MEILI_INDEX_PREFIX = process.env.MEILI_INDEX_PREFIX || "refract_";

// LiveKit

export const LIVEKIT_PUBLIC_URL =
  process.env.LIVEKIT_PUBLIC_URL || (BASE_DOMAIN ? `wss://livekit.${BASE_DOMAIN}` : undefined);
export const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || undefined;

// Content Security Policy: the app's own origin and the voice server; see contentSecurityPolicy.ts
// Set, it replaces the policy outright - activities' frames included
export const CSP_DIRECTIVES_OVERRIDE = process.env.CSP_DIRECTIVES || null;
export const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || undefined;

// where the backend calls LiveKit's server API (grants, kicks, room listing).
// In docker this should be the internal address: going out through the public
// domain and back in via the proxy can fail, and every voice join waits on it
export const LIVEKIT_API_URL = process.env.LIVEKIT_API_URL || LIVEKIT_PUBLIC_URL;

export const LIVEKIT_WEBHOOK_PORT = process.env.LIVEKIT_WEBHOOK_PORT || 8779;
export const LIVEKIT_WEBHOOK_API_KEY = process.env.LIVEKIT_WEBHOOK_API_KEY || undefined;
export const LIVEKIT_WEBHOOK_API_SECRET = process.env.LIVEKIT_WEBHOOK_API_SECRET || undefined;

// media is end-to-end encrypted unless an operator explicitly opts out, so a
// deployment whose .env predates this variable keeps E2EE
export const LIVEKIT_ENABLE_ENCRYPTION = process.env.LIVEKIT_ENABLE_ENCRYPTION !== "false";

// Email provider selection and configuration (ses for AWS SES)
export const EMAIL_PROVIDER = (process.env.EMAIL_PROVIDER || "smtp") as "smtp" | "ses";

// SMTP settings for sending emails (password reset, verification, etc.)
export const SMTP_HOST = process.env.SMTP_HOST || undefined;
export const SMTP_PORT = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : undefined;
export const SMTP_USER = process.env.SMTP_USER || undefined;
export const SMTP_PASSWORD = process.env.SMTP_PASSWORD || undefined;
export const SMTP_FROM = process.env.SMTP_FROM || undefined;

// AWS SES settings for email delivery
export const AWS_SES_ACCESS_KEY_ID = process.env.AWS_SES_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || undefined;
export const AWS_SES_SECRET_ACCESS_KEY =
  process.env.AWS_SES_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || undefined;
export const AWS_SES_REGION = process.env.AWS_SES_REGION || "us-east-1";
