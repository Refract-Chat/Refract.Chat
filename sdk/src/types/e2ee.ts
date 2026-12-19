import type { IVaultSignature } from "./vault.js";

// Encrypted conversations, scheme "refract-e2ee-v1". All binary fields are unpadded base64url, and days are
// whole UTC days since 1970-01-01.

/** Why a channel's key changed. */
export type IChannelKeyEpochReason = "enabled" | "access_lost" | "scheduled" | "reset";

/** A channel's new key, announced and signed by the member who made it. The key itself travels only in shares. */
export interface IChannelKeyEpoch {
  scheme: "refract-e2ee-v1";
  channelGuid: string;
  epoch: number; // 0 when encryption is turned on, then one more each time
  startDay: number; // the epoch's key is this day's key; each later day's follows from it
  reason: IChannelKeyEpochReason;
  creatorGuid: string;
  keyCommitment: string; // HMAC-SHA-256 under the epoch key, 32 bytes
  signature: IVaultSignature;
}

/** One day's key of an epoch, sealed to one person by someone who holds it. The start day's key opens the whole epoch. */
export interface IChannelKeyShare {
  scheme: "refract-e2ee-v1";
  channelGuid: string;
  epoch: number;
  day: number; // from this day on
  recipientGuid: string;
  giverGuid: string;
  encapsulatedKey: string; // X-Wing, 1120 bytes
  wrappedKey: string; // 48 bytes
  signature: IVaultSignature;
}

/** A key held for a channel: it opens messages from `day` to the end of the epoch. Client memory only. */
export interface IChannelDayKey {
  channelGuid: string;
  epoch: number;
  day: number;
  key: Uint8Array;
}

/** The encrypted part of a message, as stored and federated. Its channel, message and sender GUIDs are bound in. */
export interface IEncryptedMessage {
  scheme: "refract-e2ee-v1";
  epoch: number;
  day: number;
  nonce: string; // 12 bytes
  ciphertext: string; // the body, AES-256-GCM with the 128-bit tag
  keyCommitment: string; // HMAC-SHA-256 under the message key, 32 bytes
  signature: string; // the sender's Ed25519, 64 bytes
}

/** What the ciphertext holds. Mentions are GUID tokens (`<@guid:user:…>`), the same on every instance. */
export interface IEncryptedMessageBody {
  content: string;
}

/** Who an encrypted message mentions, sent in plaintext beside it so the server can notify them. Sorted GUIDs. */
export interface IEncryptedMentions {
  users: string[];
  roles: string[];
  everyone: boolean;
  channel: boolean;
}
