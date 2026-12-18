import type { IApiResponse } from "./api.response.js";

/** All binary fields use unpadded base64url. Version 1 uses Web Crypto. */
export interface IVaultPublicKeys {
  version: 1;
  userGuid: string;
  encryptionKey: string; // raw X25519 public key, 32 bytes
  signingKey: string; // raw Ed25519 verification key, 32 bytes
}

export interface IVaultEnvelope {
  algorithm: "AES-256-GCM";
  kdf: "PBKDF2-SHA256";
  salt: string;
  iv: string;
  ciphertext: string; // includes the 128-bit authentication tag
}

export interface IVaultRecoveryEnvelope {
  algorithm: "HPKE-X25519-HKDF-SHA256-AES-256-GCM";
  encapsulatedKey: string;
  ciphertext: string;
}

/** A signed, complete snapshot. Private key material is only inside the envelopes. */
export interface IVaultWrite {
  version: 1;
  revision: number;
  publicKeys: IVaultPublicKeys;
  recoveryPublicKey: string; // raw X25519, derived from the recovery phrase
  encryptedVault: IVaultEnvelope;
  recoveryVault: IVaultRecoveryEnvelope;
  signature: string;
}

export interface IUserVault extends IVaultWrite {
  createdAt: string;
  updatedAt: string;
}

export interface IVaultResponse extends IApiResponse {
  vault: IUserVault | null;
}

export interface IVaultPublicKeysResponse extends IApiResponse {
  publicKeys: IVaultPublicKeys | null;
}
