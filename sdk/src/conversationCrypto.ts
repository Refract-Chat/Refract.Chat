// Encrypted conversations, scheme refract-e2ee-v1: website/src/docs/internals/e2ee.md is the specification.
import { isGuidOfType } from "./guid.js";
import { parseFederatedMentionGuids, parseMentions } from "./mentions.js";
import {
  WRAPPED_KEY,
  XWING_ENC,
  bytes,
  encode,
  encodedLength,
  exactFields,
  isSignature,
  json,
  object,
  random,
  sign,
  signClassical,
  suite,
  utf8,
  verify,
  verifyClassical,
} from "./identityCrypto.js";
import { verifyVaultPublicKeys } from "./vaultCrypto.js";
import type { IVaultIdentity, IVaultPublicKeys } from "./types/vault.js";
import type {
  IChannelDayKey,
  IChannelKeyEpoch,
  IChannelKeyEpochReason,
  IChannelKeyShare,
  IEncryptedMentions,
  IEncryptedMessage,
  IEncryptedMessageBody,
} from "./types/e2ee.js";

export const E2EE_SCHEME = "refract-e2ee-v1";
/** A new epoch is due once the current one is this many days old, or has this many messages. */
export const E2EE_EPOCH_MAX_DAYS = 7;
export const E2EE_EPOCH_MAX_MESSAGES = 1000;
const MAX_DAYS_FORWARD = 366;
const MAX_CIPHERTEXT = 64 * 1024;
const MAX_MENTIONS = 100;
const REASONS: IChannelKeyEpochReason[] = ["enabled", "access_lost", "scheduled", "reset"];
const shareInfo = utf8.encode("refract-e2ee-share-v1");

/** The UTC day a time falls on, counted from 1970-01-01. */
export const utcDay = (time = Date.now()) => Math.floor(time / 86_400_000);

/** Who a message names: its GUID mention tokens and @everyone/@channel, outside code. */
export function encryptedMentions(content: string): IEncryptedMentions {
  const guids = parseFederatedMentionGuids(content).sort();
  const broad = new Set(parseMentions(content).map((mention) => mention.type));
  return {
    users: guids.filter((guid) => isGuidOfType(guid, "user")),
    roles: guids.filter((guid) => isGuidOfType(guid, "role")),
    everyone: broad.has("everyone"),
    channel: broad.has("channel"),
  };
}

/** Whether the plaintext list sent with a message matches what its text says, so nobody is notified falsely. */
export const sameMentions = (a: IEncryptedMentions, b: IEncryptedMentions) =>
  JSON.stringify([a.users, a.roles, a.everyone, a.channel]) ===
  JSON.stringify([b.users, b.roles, b.everyone, b.channel]);

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 2_147_483_647;
const isGuidList = (value: unknown, type: string) =>
  Array.isArray(value) &&
  value.length <= MAX_MENTIONS &&
  value.every((guid) => isGuidOfType(guid, type)) &&
  value.every((guid, index) => index === 0 || value[index - 1] < guid);

export function isEncryptedMentions(value: unknown): value is IEncryptedMentions {
  return (
    object(value) &&
    exactFields(value, ["users", "roles", "everyone", "channel"]) &&
    isGuidList(value.users, "user") &&
    isGuidList(value.roles, "role") &&
    typeof value.everyone === "boolean" &&
    typeof value.channel === "boolean"
  );
}

export function isChannelKeyEpoch(value: unknown): value is IChannelKeyEpoch {
  return (
    object(value) &&
    exactFields(value, [
      "scheme",
      "channelGuid",
      "epoch",
      "startDay",
      "reason",
      "creatorGuid",
      "keyCommitment",
      "signature",
    ]) &&
    value.scheme === E2EE_SCHEME &&
    isGuidOfType(value.channelGuid, "channel") &&
    isCount(value.epoch) &&
    isCount(value.startDay) &&
    REASONS.includes(value.reason as IChannelKeyEpochReason) &&
    isGuidOfType(value.creatorGuid, "user") &&
    encodedLength(value.keyCommitment, 32) &&
    isSignature(value.signature)
  );
}

export function isChannelKeyShare(value: unknown): value is IChannelKeyShare {
  return (
    object(value) &&
    exactFields(value, [
      "scheme",
      "channelGuid",
      "epoch",
      "day",
      "recipientGuid",
      "giverGuid",
      "encapsulatedKey",
      "wrappedKey",
      "signature",
    ]) &&
    value.scheme === E2EE_SCHEME &&
    isGuidOfType(value.channelGuid, "channel") &&
    isCount(value.epoch) &&
    isCount(value.day) &&
    isGuidOfType(value.recipientGuid, "user") &&
    isGuidOfType(value.giverGuid, "user") &&
    encodedLength(value.encapsulatedKey, XWING_ENC) &&
    encodedLength(value.wrappedKey, WRAPPED_KEY) &&
    isSignature(value.signature)
  );
}

export function isEncryptedMessage(value: unknown): value is IEncryptedMessage {
  return (
    object(value) &&
    exactFields(value, ["scheme", "epoch", "day", "nonce", "ciphertext", "keyCommitment", "signature"]) &&
    value.scheme === E2EE_SCHEME &&
    isCount(value.epoch) &&
    isCount(value.day) &&
    encodedLength(value.nonce, 12) &&
    encodedLength(value.ciphertext, 17, MAX_CIPHERTEXT) &&
    encodedLength(value.keyCommitment, 32) &&
    encodedLength(value.signature, 64)
  );
}

// Explicit tuples define canonical bytes, independent of JSON property insertion order.
const epochStatement = (epoch: Omit<IChannelKeyEpoch, "signature">) =>
  json([
    "refract-e2ee-epoch-v1",
    epoch.scheme,
    epoch.channelGuid,
    epoch.epoch,
    epoch.startDay,
    epoch.reason,
    epoch.creatorGuid,
    epoch.keyCommitment,
  ]);
const shareAad = (share: Omit<IChannelKeyShare, "encapsulatedKey" | "wrappedKey" | "signature">) =>
  json([
    "refract-e2ee-share-v1",
    share.scheme,
    share.channelGuid,
    share.epoch,
    share.day,
    share.recipientGuid,
    share.giverGuid,
  ]);
const shareStatement = (share: Omit<IChannelKeyShare, "signature">) =>
  json([
    "refract-e2ee-share-v1",
    share.scheme,
    share.channelGuid,
    share.epoch,
    share.day,
    share.recipientGuid,
    share.giverGuid,
    share.encapsulatedKey,
    share.wrappedKey,
  ]);

/** The message, as the server holds it: the envelope's channel, message and sender. */
export interface IEncryptedMessageContext {
  channelGuid: string;
  messageGuid: string;
  senderGuid: string;
}
const messageAad = (context: IEncryptedMessageContext, message: Pick<IEncryptedMessage, "scheme" | "epoch" | "day">) =>
  json([
    "refract-e2ee-message-v1",
    message.scheme,
    context.channelGuid,
    message.epoch,
    message.day,
    context.messageGuid,
    context.senderGuid,
  ]);
const messageStatement = (context: IEncryptedMessageContext, message: Omit<IEncryptedMessage, "signature">) =>
  json([
    "refract-e2ee-message-v1",
    message.scheme,
    context.channelGuid,
    context.messageGuid,
    context.senderGuid,
    message.epoch,
    message.day,
    message.nonce,
    message.ciphertext,
    message.keyCommitment,
  ]);

async function hkdf(key: Uint8Array<ArrayBuffer>, info: unknown): Promise<Uint8Array<ArrayBuffer>> {
  const material = await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveBits"]);
  const params = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: json(info) };
  return new Uint8Array(await crypto.subtle.deriveBits(params, material, 256));
}

async function commitment(key: Uint8Array<ArrayBuffer>, label: string): Promise<string> {
  const hmac = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return encode(new Uint8Array(await crypto.subtle.sign("HMAC", hmac, utf8.encode(label))));
}

/** A later day's key, moved forward along the one-way chain. Earlier days can't be reached from it. */
export async function channelDayKey(held: IChannelDayKey, day: number): Promise<IChannelDayKey> {
  if (!isCount(day) || day < held.day || day - held.day > MAX_DAYS_FORWARD) throw new Error("No key for that day.");
  let key = new Uint8Array(held.key);
  for (let current = held.day; current < day; current++) {
    const next = await hkdf(key, ["refract-e2ee-next-day-v1"]);
    key.fill(0);
    key = next;
  }
  return { channelGuid: held.channelGuid, epoch: held.epoch, day, key };
}

/** Starts a channel's next epoch with a fresh random key. Share the returned key with everyone who has access. */
export async function createChannelKeyEpoch(
  identity: IVaultIdentity,
  options: { channelGuid: string; epoch: number; reason: IChannelKeyEpochReason; day?: number },
): Promise<{ epoch: IChannelKeyEpoch; key: IChannelDayKey }> {
  const day = options.day ?? utcDay();
  const key = random(32);
  const unsigned = {
    scheme: E2EE_SCHEME,
    channelGuid: options.channelGuid,
    epoch: options.epoch,
    startDay: day,
    reason: options.reason,
    creatorGuid: identity.userGuid,
    keyCommitment: await commitment(key, "refract-e2ee-epoch-v1"),
  } as const;
  const epoch: IChannelKeyEpoch = { ...unsigned, signature: await sign(epochStatement(unsigned), identity) };
  if (!isChannelKeyEpoch(epoch)) throw new Error("Invalid epoch.");
  return { epoch, key: { channelGuid: epoch.channelGuid, epoch: epoch.epoch, day, key } };
}

/** Whether an epoch is well formed and signed by its creator. Check every epoch before using its shares. */
export async function verifyChannelKeyEpoch(epoch: unknown, creatorKeys: IVaultPublicKeys): Promise<boolean> {
  return (
    isChannelKeyEpoch(epoch) &&
    creatorKeys.userGuid === epoch.creatorGuid &&
    (await verifyVaultPublicKeys(creatorKeys)) &&
    verify(epochStatement(epoch), epoch.signature, creatorKeys)
  );
}

/** Seals a key, from its day on, to one person. Move it forward first (`channelDayKey`) to give less history. */
export async function shareChannelKey(
  identity: IVaultIdentity,
  key: IChannelDayKey,
  recipient: IVaultPublicKeys,
): Promise<IChannelKeyShare> {
  if (!(await verifyVaultPublicKeys(recipient))) throw new Error("Those keys aren't signed by their owner.");
  const header = {
    scheme: E2EE_SCHEME,
    channelGuid: key.channelGuid,
    epoch: key.epoch,
    day: key.day,
    recipientGuid: recipient.userGuid,
    giverGuid: identity.userGuid,
  } as const;
  const recipientPublicKey = await suite.kem.deserializePublicKey(bytes(recipient.encryptionKey));
  const copy = new Uint8Array(key.key);
  const { enc, ct } = await suite
    .seal({ recipientPublicKey, info: shareInfo }, copy, shareAad(header))
    .finally(() => copy.fill(0));
  const unsigned = { ...header, encapsulatedKey: encode(new Uint8Array(enc)), wrappedKey: encode(new Uint8Array(ct)) };
  return { ...unsigned, signature: await sign(shareStatement(unsigned), identity) };
}

/**
 * Opens a share made for this identity, given the giver's public keys and the share's verified epoch
 * (`verifyChannelKeyEpoch`). A share of the epoch's whole key must match the key the epoch committed to.
 */
export async function openChannelKeyShare(
  identity: IVaultIdentity,
  share: unknown,
  giverKeys: IVaultPublicKeys,
  epoch: IChannelKeyEpoch,
): Promise<IChannelDayKey> {
  if (
    !isChannelKeyShare(share) ||
    share.recipientGuid !== identity.userGuid ||
    share.giverGuid !== giverKeys.userGuid ||
    share.channelGuid !== epoch.channelGuid ||
    share.epoch !== epoch.epoch ||
    share.day < epoch.startDay ||
    !(await verifyVaultPublicKeys(giverKeys)) ||
    !(await verify(shareStatement(share), share.signature, giverKeys))
  ) {
    throw new Error("This key share failed its integrity check.");
  }
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = new Uint8Array(
      await suite.open(
        { recipientKey: identity.encryptionKey, enc: bytes(share.encapsulatedKey), info: shareInfo },
        bytes(share.wrappedKey),
        shareAad(share),
      ),
    );
  } catch {
    throw new Error("This key share can't be opened with this vault.");
  }
  if (share.day === epoch.startDay && (await commitment(key, "refract-e2ee-epoch-v1")) !== epoch.keyCommitment) {
    key.fill(0);
    throw new Error("This key share doesn't hold its epoch's key.");
  }
  return { channelGuid: share.channelGuid, epoch: share.epoch, day: share.day, key };
}

/** The key for one message alone. Revealing it, to report the message, reveals nothing else. */
export async function messageKey(
  key: IChannelDayKey,
  context: Omit<IEncryptedMessageContext, "channelGuid">,
): Promise<Uint8Array<ArrayBuffer>> {
  const copy = new Uint8Array(key.key);
  try {
    return await hkdf(copy, ["refract-e2ee-message-key-v1", key.channelGuid, context.senderGuid, context.messageGuid]);
  } finally {
    copy.fill(0);
  }
}

/** Encrypts a message with the key held for its channel, on today's key (or the held day's, if later). */
export async function encryptMessage(
  identity: IVaultIdentity,
  key: IChannelDayKey,
  messageGuid: string,
  body: IEncryptedMessageBody,
  day = utcDay(),
): Promise<IEncryptedMessage> {
  const context = { channelGuid: key.channelGuid, messageGuid, senderGuid: identity.userGuid };
  const current = await channelDayKey(key, Math.max(day, key.day));
  const secret = await messageKey(current, context);
  current.key.fill(0);
  const plaintext = json({ content: body.content });
  try {
    const header = { scheme: E2EE_SCHEME, epoch: key.epoch, day: current.day } as const;
    const nonce = encode(random(12));
    const aesKey = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bytes(nonce), additionalData: messageAad(context, header) },
      aesKey,
      plaintext,
    );
    const unsigned = {
      ...header,
      nonce,
      ciphertext: encode(new Uint8Array(sealed)),
      keyCommitment: await commitment(secret, "refract-commit-v1"),
    };
    const message: IEncryptedMessage = {
      ...unsigned,
      signature: await signClassical(messageStatement(context, unsigned), identity),
    };
    if (!isEncryptedMessage(message)) throw new Error("This message is too long to encrypt.");
    return message;
  } finally {
    secret.fill(0);
    plaintext.fill(0);
  }
}

/**
 * Opens a message with its own key: after the sender's signature and the key's commitment check out. This is how
 * a reported message is checked, given the key its reporter revealed. `senderKeys` must already be verified.
 */
export async function openMessageWithKey(
  message: unknown,
  context: Omit<IEncryptedMessageContext, "senderGuid">,
  senderKeys: IVaultPublicKeys,
  secret: Uint8Array<ArrayBuffer>,
): Promise<IEncryptedMessageBody> {
  const full = { ...context, senderGuid: senderKeys.userGuid };
  if (
    !isEncryptedMessage(message) ||
    !(await verifyClassical(messageStatement(full, message), message.signature, senderKeys)) ||
    (await commitment(secret, "refract-commit-v1")) !== message.keyCommitment
  ) {
    throw new Error("This message failed its integrity check.");
  }
  let plaintext: Uint8Array | undefined;
  try {
    const aesKey = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"]);
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes(message.nonce), additionalData: messageAad(full, message) },
        aesKey,
        bytes(message.ciphertext),
      ),
    );
    const body: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    if (!object(body) || !exactFields(body, ["content"]) || typeof body.content !== "string") throw new Error();
    return { content: body.content };
  } catch {
    throw new Error("This message can't be decrypted.");
  } finally {
    plaintext?.fill(0);
  }
}

/** Decrypts a message with the key held for its channel and epoch. `senderKeys` must already be verified. */
export async function decryptMessage(
  message: unknown,
  context: Omit<IEncryptedMessageContext, "senderGuid">,
  senderKeys: IVaultPublicKeys,
  key: IChannelDayKey,
): Promise<IEncryptedMessageBody> {
  if (!isEncryptedMessage(message) || key.channelGuid !== context.channelGuid || key.epoch !== message.epoch) {
    throw new Error("No key for this message.");
  }
  const current = await channelDayKey(key, message.day);
  const secret = await messageKey(current, { messageGuid: context.messageGuid, senderGuid: senderKeys.userGuid });
  current.key.fill(0);
  try {
    return await openMessageWithKey(message, context, senderKeys, secret);
  } finally {
    secret.fill(0);
  }
}
