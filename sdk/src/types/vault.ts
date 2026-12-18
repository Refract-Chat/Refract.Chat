import type { IApiResponse } from "./api.response.js";

// All binary fields are unpadded base64url.

/** Both must verify: Ed25519 now, ML-DSA-65 against a future quantum computer. */
export interface IVaultSignature {
  ed25519: string; // 64 bytes
  mlDsa65: string; // 3309 bytes
}

/** Safe to share with other signed-in users. Self-signed, so the encryption key can't be swapped on its own. */
export interface IVaultPublicKeys {
  version: 1;
  userGuid: string;
  encryptionKey: string; // X-Wing (ML-KEM-768 + X25519), 1216 bytes
  signingKey: string; // raw Ed25519, 32 bytes
  pqSigningKey: string; // ML-DSA-65, 1952 bytes
  signature: IVaultSignature;
}

/** The vault key, wrapped under a key derived from a password. */
export interface IVaultPasswordSlot {
  type: "password";
  kdf: "PBKDF2-SHA256";
  salt: string; // 16 bytes
  iv: string; // 12 bytes
  wrappedKey: string; // AES-256-GCM, 48 bytes with the tag
}

/** The vault key, sealed with HPKE to the X-Wing key the recovery phrase derives. */
export interface IVaultRecoverySlot {
  type: "recovery";
  recoveryKey: string; // X-Wing public key, 1216 bytes
  encapsulatedKey: string; // 1120 bytes
  wrappedKey: string; // 48 bytes with the tag
}

/** Each unlock method wraps the same vault key. New methods are new slot types. */
export type IVaultSlot = IVaultPasswordSlot | IVaultRecoverySlot;

/** The private material, AES-256-GCM under the vault key. */
export interface IVaultContents {
  iv: string; // 12 bytes
  ciphertext: string; // includes the 128-bit tag
}

/** A signed, complete snapshot. Private key material is only inside `contents`. */
export interface IVaultWrite {
  version: 1;
  revision: number;
  publicKeys: IVaultPublicKeys;
  slots: IVaultSlot[];
  contents: IVaultContents;
  signature: IVaultSignature;
}

export interface IUserVault extends IVaultWrite {
  createdAt: string;
  updatedAt: string;
}

/** Someone whose keys this person pinned; `fingerprint` is `vaultFingerprint` of their public keys. */
export interface IVaultContact {
  userGuid: string;
  fingerprint: string;
  verifiedAt: string | null;
}

/** The decrypted contents. Client memory only: never send it to the API or put it in browser storage. */
export interface IUnlockedVault {
  version: 1;
  userGuid: string;
  encryptionSeed: string; // X-Wing DeriveKeyPair input, 32 bytes
  signingKey: string; // Ed25519 PKCS#8 DER
  pqSigningSeed: string; // ML-DSA-65 key generation seed, 32 bytes
  contacts: IVaultContact[];
}

/** The unlocked identity's keys, imported for signing and for opening key shares. Client memory only. */
export interface IVaultIdentity {
  userGuid: string;
  signingKey: CryptoKey; // Ed25519, not extractable
  pqSigningKey: Uint8Array; // ML-DSA-65 secret key
  encryptionKey: CryptoKey; // X-Wing private key
}

export interface IVaultResponse extends IApiResponse {
  vault: IUserVault | null;
}

export interface IVaultPublicKeysResponse extends IApiResponse {
  publicKeys: IVaultPublicKeys | null;
}
