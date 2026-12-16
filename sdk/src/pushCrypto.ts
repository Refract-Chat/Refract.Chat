import { gcm } from "@noble/ciphers/aes.js";
import { randomBytes } from "@noble/ciphers/utils.js";

import { PUSH_PAYLOAD_TYPES, type IPushPayload, type IPushSender, type PushPayloadType } from "./types/push.js";

/**
 * End-to-end encryption for push notifications.
 *
 * Each phone makes a secret when it registers and gives it to its instance.
 * The backend seals every notification for that phone with it (AES-256-GCM),
 * and the phone opens it to build what it shows. The relay, Google and Apple
 * carry only ciphertext.
 *
 * The wire format is base64url(nonce ‖ ciphertext ‖ tag), which is also
 * CryptoKit's `AES.GCM.SealedBox.combined`: the iOS notification service
 * extension opens it natively. Pure JavaScript, so the same code runs in the
 * backend and in the app's background task.
 */

export const PUSH_PAYLOAD_VERSION = 1;

/** Additional authenticated data: binds a ciphertext to this format. Mirrored in the iOS extension. */
export const PUSH_PAYLOAD_AAD = "refract-push-v1";

export const PUSH_KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Largest plaintext, in UTF-8 bytes. Its ciphertext in base64url, wrapped by
 * the relay for FCM or APNs, stays under the providers' 4096-byte limit.
 */
export const PUSH_PAYLOAD_MAX_BYTES = 2700;

/** Longest ciphertext the relay accepts; PUSH_PAYLOAD_MAX_BYTES seals to under this. */
export const PUSH_CIPHERTEXT_MAX_LENGTH = 3800;

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = (bytes[index] << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const remaining = bytes.length - index;
    out += BASE64URL[(chunk >> 18) & 63] + BASE64URL[(chunk >> 12) & 63];
    if (remaining > 1) out += BASE64URL[(chunk >> 6) & 63];
    if (remaining > 2) out += BASE64URL[chunk & 63];
  }
  return out;
}

/** Strict: unpadded base64url only, and only its one spelling of each byte string. */
export function base64UrlToBytes(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const character of text) {
    value = (value << 6) | BASE64URL.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (value >> bits) & 255;
      value &= (1 << bits) - 1;
    }
  }
  // leftover bits must be zero, or two strings would decode to the same bytes
  return value === 0 ? bytes : null;
}

// Hermes has no TextDecoder everywhere the app runs, so UTF-8 is done by hand.
function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (point < 0x80) out.push(point);
    else if (point < 0x800) out.push(0xc0 | (point >> 6), 0x80 | (point & 63));
    else if (point < 0x10000) out.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
    else out.push(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 63), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
  }
  return Uint8Array.from(out);
}

function utf8Decode(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  while (index < bytes.length) {
    const lead = bytes[index++];
    let point: number;
    let extra: number;
    if (lead < 0x80) [point, extra] = [lead, 0];
    else if (lead >= 0xc2 && lead < 0xe0) [point, extra] = [lead & 0x1f, 1];
    else if (lead >= 0xe0 && lead < 0xf0) [point, extra] = [lead & 0x0f, 2];
    else if (lead >= 0xf0 && lead < 0xf5) [point, extra] = [lead & 0x07, 3];
    else throw new Error("invalid UTF-8");
    for (let count = 0; count < extra; count++) {
      const next = bytes[index++];
      if (next === undefined || (next & 0xc0) !== 0x80) throw new Error("invalid UTF-8");
      point = (point << 6) | (next & 0x3f);
    }
    if (
      (extra === 2 && point < 0x800) ||
      (extra === 3 && (point < 0x10000 || point > 0x10ffff)) ||
      (point >= 0xd800 && point <= 0xdfff)
    )
      throw new Error("invalid UTF-8");
    out += String.fromCodePoint(point);
  }
  return out;
}

/** A device secret as registered: 32 bytes in unpadded base64url. */
export function isValidPushKey(value: unknown): value is string {
  return typeof value === "string" && value.length === 43 && base64UrlToBytes(value)?.length === PUSH_KEY_BYTES;
}

export function encodePushKey(bytes: Uint8Array): string {
  if (bytes.length !== PUSH_KEY_BYTES) throw new Error(`A push key is ${PUSH_KEY_BYTES} bytes.`);
  return bytesToBase64Url(bytes);
}

const aad = () => utf8Encode(PUSH_PAYLOAD_AAD);

/** How many bytes a payload seals, to keep it under PUSH_PAYLOAD_MAX_BYTES before encrypting. */
export function pushPayloadSize(payload: IPushPayload): number {
  return utf8Encode(JSON.stringify(payload)).length;
}

/**
 * Seal a payload for the device whose secret `key` is. `nonce` exists for test
 * vectors only: a nonce must never be used twice with one key.
 */
export function encryptPushPayload(key: string, payload: IPushPayload, nonce?: Uint8Array): string {
  const keyBytes = isValidPushKey(key) ? base64UrlToBytes(key)! : null;
  if (!keyBytes) throw new Error("Invalid push key.");
  const plaintext = utf8Encode(JSON.stringify(payload));
  if (plaintext.length > PUSH_PAYLOAD_MAX_BYTES) throw new Error("Push payload is too large.");
  const iv = nonce ?? randomBytes(NONCE_BYTES);
  if (iv.length !== NONCE_BYTES) throw new Error(`A push nonce is ${NONCE_BYTES} bytes.`);
  const sealed = gcm(keyBytes, iv, aad()).encrypt(plaintext);
  const wire = new Uint8Array(iv.length + sealed.length);
  wire.set(iv);
  wire.set(sealed, iv.length);
  return bytesToBase64Url(wire);
}

/** Open a push with this device's secret. null when it was not sealed with it, was altered, or is not a payload. */
export function decryptPushPayload(key: string, wire: unknown): IPushPayload | null {
  if (!isValidPushKey(key) || typeof wire !== "string" || wire.length > PUSH_CIPHERTEXT_MAX_LENGTH) return null;
  const bytes = base64UrlToBytes(wire);
  if (!bytes || bytes.length < NONCE_BYTES + TAG_BYTES) return null;
  try {
    const plaintext = gcm(base64UrlToBytes(key)!, bytes.subarray(0, NONCE_BYTES), aad()).decrypt(
      bytes.subarray(NONCE_BYTES),
    );
    return parsePushPayload(JSON.parse(utf8Decode(plaintext)));
  } catch {
    return null;
  }
}

function positiveId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Optional presentation data never prevents an otherwise valid message from arriving. */
function parseSender(value: unknown): IPushSender | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { id, name, avatarUrl } = value as Record<string, unknown>;
  const senderId = positiveId(id);
  if (!senderId || typeof name !== "string" || !name.trim() || Array.from(name).length > 120) return undefined;
  const sender: IPushSender = { id: senderId, name: name.trim() };
  if (typeof avatarUrl === "string" && avatarUrl.length <= 2048) {
    try {
      const url = new URL(avatarUrl);
      if (url.protocol === "https:" && !url.username && !url.password && !url.hash) sender.avatarUrl = url.href;
    } catch {
      // A missing or invalid picture falls back to the app icon.
    }
  }
  return sender;
}

/** Check an opened payload's shape. Never follows a URL from it: the instance is only compared. */
export function parsePushPayload(value: unknown): IPushPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const {
    v,
    type,
    instanceUrl,
    userId,
    channelId,
    serverId,
    messageId,
    title,
    body,
    sentAt,
    sender,
    conversationTitle,
    preview,
    eventId,
    invitationId,
    reminderId,
    canSnooze,
    startsAt,
    allDay,
  } = value as Record<string, unknown>;
  if (v !== PUSH_PAYLOAD_VERSION || !PUSH_PAYLOAD_TYPES.includes(type as PushPayloadType)) return null;
  if (typeof instanceUrl !== "string" || instanceUrl.length > 2048) return null;
  try {
    const url = new URL(instanceUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      return null;
  } catch {
    return null;
  }
  const user = positiveId(userId);
  const channel = channelId === undefined ? undefined : positiveId(channelId);
  const server = serverId == null ? null : positiveId(serverId);
  const message = messageId === undefined ? undefined : positiveId(messageId);
  if (!user || channel === null || (serverId != null && !server) || message === null) return null;
  // a push about an event leads to the event in its server, not to a channel
  const aboutEvent = type === "event_invitation" || type === "event_reminder";
  const event = eventId === undefined ? undefined : positiveId(eventId);
  const invitation = invitationId === undefined ? undefined : positiveId(invitationId);
  const reminder = reminderId === undefined ? undefined : positiveId(reminderId);
  if (event === null || invitation === null || reminder === null) return null;
  if (aboutEvent ? !server || !event : type !== "test" && channel === undefined) return null;
  if ((type === "event_invitation" && !invitation) || (type === "event_reminder" && !reminder)) return null;
  const starts =
    aboutEvent && typeof startsAt === "string" && startsAt.length <= 40 && Number.isFinite(Date.parse(startsAt))
      ? startsAt
      : undefined;
  if (typeof title !== "string" || typeof body !== "string" || typeof sentAt !== "number" || !Number.isFinite(sentAt))
    return null;
  const previewMode = preview === "full" || preview === "sender" || preview === "none" ? preview : undefined;
  const person = previewMode !== "none" && (type === "message" || type === "mention") ? parseSender(sender) : undefined;
  const conversation =
    previewMode !== "none" &&
    (type === "message" || type === "mention") &&
    typeof conversationTitle === "string" &&
    conversationTitle.trim() &&
    Array.from(conversationTitle).length <= 120
      ? conversationTitle.trim()
      : undefined;
  return {
    v: PUSH_PAYLOAD_VERSION,
    type: type as PushPayloadType,
    instanceUrl,
    userId: user,
    ...(channel === undefined ? {} : { channelId: channel }),
    serverId: server,
    ...(message === undefined ? {} : { messageId: message }),
    ...(aboutEvent && event ? { eventId: event } : {}),
    ...(type === "event_invitation" && invitation ? { invitationId: invitation } : {}),
    ...(type === "event_reminder" && reminder ? { reminderId: reminder, canSnooze: canSnooze === true } : {}),
    ...(starts ? { startsAt: starts, allDay: allDay === true } : {}),
    title,
    body,
    sentAt,
    ...(previewMode ? { preview: previewMode } : {}),
    ...(person ? { sender: person } : {}),
    ...(conversation ? { conversationTitle: conversation } : {}),
  };
}
