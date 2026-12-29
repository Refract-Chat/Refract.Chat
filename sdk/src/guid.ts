import punycode from "punycode.js";

import type { GUID } from "./types/global.js";

/**
 * GUIDs name an object across every instance: `type:instance:uuid`, where the
 * instance is the domain of the instance that minted it, e.g.
 * `user:chat.example.com:d479de4c-ad01-413e-bf47-5d85cfdb0ceb`.
 *
 * The instance part may carry a port (`localhost:8778`), so it is everything
 * between the first and the last colon. The id is always a version 4 UUID.
 */
export interface IParsedGuid {
  type: string;
  instance: string;
  id: string;
}

/** A user named by their handle on a particular instance, e.g. `alice@chat.example.com`. */
export interface IUserAddress {
  username: string;
  instance: string;
}

/**
 * The longest host name an instance may have: the DNS limit, measured on the
 * xn-- form. A GUID's type, port, UUID and colons take at most 60 more
 * characters, so every GUID fits the 320 characters stored for it.
 */
export const MAX_INSTANCE_HOST_LENGTH = 253;
export const MAX_GUID_LENGTH = 320;

const GUID_TYPE = /^[a-z][a-z0-9_]{0,15}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// a lowercase host name of dot-separated labels. instances are compared as strings, so
// they must already be normalised wherever they are stored
const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
const PORT = /^[1-9]\d{0,4}$/;

/** Usernames are unique within their own instance only. */
export const USERNAME_MAX_LENGTH = 32;
export const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{1,32}$/;

// combining accents (U+0300 to U+036F), built from char codes: React Native's
// engine may not parse Unicode property escapes in a regex literal
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, "g");

/**
 * A username suggested by a name such as "Rain Bot": spaces become underscores,
 * accents are dropped and other characters a username cannot hold are removed
 * ("Rain_Bot"). Empty when nothing usable is left. Not checked for being free.
 */
export function usernameFromName(name: string): string {
  let text = name;
  try {
    text = text.normalize("NFKD").replace(COMBINING_MARKS, "");
  } catch {
    // no normalisation here: accented letters are dropped below instead
  }
  return text
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9_.-]/g, "")
    .replace(/_{2,}/g, "_")
    .slice(0, USERNAME_MAX_LENGTH)
    .replace(/^[_.-]+|[_.-]+$/g, "");
}

/** Whether a string is a well-formed instance domain, as used in GUIDs and addresses: a host name, optionally with a port. */
export function isInstanceDomain(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const colon = value.lastIndexOf(":");
  const host = colon === -1 ? value : value.slice(0, colon);
  if (colon !== -1) {
    const port = value.slice(colon + 1);
    if (!PORT.test(port) || Number(port) > 65535) return false;
  }
  return host.length <= MAX_INSTANCE_HOST_LENGTH && HOST.test(host);
}

/** Apply a conversion to the host of a domain, leaving any port alone. */
function mapHost(domain: string, convert: (host: string) => string): string {
  const colon = domain.lastIndexOf(":");
  return colon === -1 ? convert(domain) : convert(domain.slice(0, colon)) + domain.slice(colon);
}

// characters a label can decode to that nobody can see: controls, spaces, zero-width and direction marks
const INVISIBLE = /[\0-\x20\x7f-\xa0\xad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;

function decodeLabel(label: string): string {
  try {
    const decoded = punycode.toUnicode(label);
    // a label that doesn't encode back is not what it decodes to: xn--example- would read as example
    return punycode.toASCII(decoded) === label && !INVISIBLE.test(decoded) ? decoded : label;
  } catch {
    return label;
  }
}

/**
 * An instance domain as people read it (xn--bdk.xn--q9jyb4c is ツ.みんな), for
 * rendering only: GUIDs, addresses and requests always carry the xn-- form.
 */
export function displayInstanceDomain(domain: string): string {
  return mapHost(domain, (host) => host.split(".").map(decodeLabel).join("."));
}

/** only an instance running on this machine, while developing, is reached without https */
const LOCAL_INSTANCE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Where another instance's site is, from its domain as servers and people from it carry it. */
export const instanceWebUrl = (instance: string) => `${LOCAL_INSTANCE.test(instance) ? "http" : "https"}://${instance}`;

/**
 * Turn what someone typed or configured into an instance domain: lowercased, and
 * without a scheme, path or trailing dot, international names as xn--. Accepts
 * `https://Chat.Example.com/invite/x` and `ツ.みんな`.
 */
export function normalizeInstanceDomain(value: string): string | null {
  let text = value.trim().toLowerCase();
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(text)) {
    try {
      text = new URL(text).host;
    } catch {
      return null;
    }
  } else {
    text = text.split(/[/?#]/)[0];
  }
  text = text.replace(/\.(?=:|$)/, "");
  if (/[^\0-\x7f]/.test(text)) {
    try {
      // not left to URL above: React Native's doesn't convert international names
      text = mapHost(text.normalize("NFC"), punycode.toASCII);
    } catch {
      return null;
    }
  }
  return isInstanceDomain(text) ? text : null;
}

export function formatGuid(type: string, instance: string, id: string): GUID {
  if (!GUID_TYPE.test(type)) throw new Error(`Invalid GUID type: ${type}`);
  if (!isInstanceDomain(instance)) throw new Error(`Invalid GUID instance: ${instance}`);
  if (!UUID_V4.test(id)) throw new Error(`Invalid GUID id: ${id}`);
  return `${type}:${instance}:${id}`;
}

/** Split a GUID into its parts; null for anything that is not a well-formed GUID. */
export function parseGuid(guid: unknown): IParsedGuid | null {
  if (typeof guid !== "string" || guid.length > MAX_GUID_LENGTH) return null;
  const first = guid.indexOf(":");
  const last = guid.lastIndexOf(":");
  if (first <= 0 || last <= first) return null;
  const type = guid.slice(0, first);
  const instance = guid.slice(first + 1, last);
  const id = guid.slice(last + 1);
  if (!GUID_TYPE.test(type) || !isInstanceDomain(instance) || !UUID_V4.test(id)) return null;
  return { type, instance, id };
}

/** The domain of the instance that minted the GUID, or null for a malformed one. */
export function guidInstance(guid: unknown): string | null {
  return parseGuid(guid)?.instance ?? null;
}

/** Whether a GUID is of the given type, e.g. `isGuidOfType(guid, "user")`. */
export function isGuidOfType(guid: unknown, type: string): boolean {
  return parseGuid(guid)?.type === type;
}

export function isLocalGuid(guid: unknown, localInstance: string): boolean {
  return guidInstance(guid) === localInstance;
}

/**
 * Read `alice@chat.example.com` (a leading `@` is allowed) as a user address.
 * Null when it is not one, including a bare local username.
 */
export function parseUserAddress(value: unknown): IUserAddress | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^@/, "");
  const at = text.indexOf("@");
  if (at <= 0 || at !== text.lastIndexOf("@")) return null;
  const username = text.slice(0, at);
  const instance = normalizeInstanceDomain(text.slice(at + 1));
  if (!USERNAME_PATTERN.test(username) || !instance) return null;
  return { username, instance };
}

export function formatUserAddress(username: string, instance: string): string {
  return `${username}@${instance}`;
}

/**
 * A user address as people read it, for rendering only: `dom@xn--bdk.xn--q9jyb4c` is
 * `dom@ツ.みんな`. With `showAscii`, an international domain is followed by its xn-- form in
 * brackets, so a look-alike name can be told apart where it matters (adding a friend).
 */
export function displayUserAddress(address: string, options: { showAscii?: boolean } = {}): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return address;
  const domain = address.slice(at + 1);
  const shown = displayInstanceDomain(domain);
  const readable = `${address.slice(0, at)}@${shown}`;
  return options.showAscii && shown !== domain ? `${readable} (${domain})` : readable;
}
