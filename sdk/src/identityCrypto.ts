// What the vault and encrypted conversations share: encoding, the X-Wing suite, and the identity's hybrid
// signatures. Internal to the SDK: the index exports neither this file nor its helpers.
import { CipherSuite, HkdfSha256, Aes256Gcm } from "@hpke/core";
import { XWing } from "@hpke/hybridkem-x-wing";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToBase64Url, base64UrlToBytes } from "./pushCrypto.js";
import type { IUnlockedVault, IVaultIdentity, IVaultPublicKeys, IVaultSignature } from "./types/vault.js";

// X-Wing (ML-KEM-768 + X25519) public key and encapsulation; ML-DSA-65 public key and signature
export const XWING_KEY = 1216;
export const XWING_ENC = 1120;
export const ML_DSA_KEY = 1952;
export const ML_DSA_SIGNATURE = 3309;
// a 32-byte key sealed with AES-256-GCM, tag included
export const WRAPPED_KEY = 48;

export const utf8 = new TextEncoder();
// X-Wing HPKE base mode; Web Crypto is loaded only when it is first used
export const suite = new CipherSuite({ kem: new XWing(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const mlDsaContext = { context: utf8.encode("refract-vault-v1") };
export const encode = bytesToBase64Url;
export const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
/** Canonical bytes: callers pass tuples, so property order never matters. */
export const json = (value: unknown) => utf8.encode(JSON.stringify(value));
export const bytes = (value: string): Uint8Array<ArrayBuffer> => {
  const decoded = base64UrlToBytes(value);
  if (!decoded) throw new Error("Invalid encoding.");
  return new Uint8Array(decoded);
};

export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export const exactFields = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
export const encodedLength = (value: unknown, min: number, max = min) => {
  if (typeof value !== "string" || value.length > Math.ceil((max * 4) / 3)) return false;
  const decoded = base64UrlToBytes(value);
  return !!decoded && decoded.length >= min && decoded.length <= max;
};
export const isSignature = (value: unknown): value is IVaultSignature =>
  object(value) &&
  exactFields(value, ["ed25519", "mlDsa65"]) &&
  encodedLength(value.ed25519, 64) &&
  encodedLength(value.mlDsa65, ML_DSA_SIGNATURE);

/** The private keys from the decrypted contents, with the public keys they derive (unsigned). */
export async function identityKeys(unlocked: IUnlockedVault) {
  const pkcs8 = bytes(unlocked.signingKey);
  const exportable = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
  const seed = bytes(unlocked.pqSigningSeed);
  const encryptionSeed = bytes(unlocked.encryptionSeed);
  try {
    const pq = ml_dsa65.keygen(seed);
    const encryption = await suite.kem.deriveKeyPair(encryptionSeed);
    const identity: IVaultIdentity = {
      userGuid: unlocked.userGuid,
      signingKey: await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]),
      pqSigningKey: pq.secretKey,
      encryptionKey: encryption.privateKey,
    };
    const publicKeys: Omit<IVaultPublicKeys, "signature"> = {
      version: 1,
      userGuid: unlocked.userGuid,
      encryptionKey: encode(new Uint8Array(await suite.kem.serializePublicKey(encryption.publicKey))),
      signingKey: (await crypto.subtle.exportKey("jwk", exportable)).x!,
      pqSigningKey: encode(pq.publicKey),
    };
    return { identity, publicKeys };
  } finally {
    pkcs8.fill(0);
    seed.fill(0);
    encryptionSeed.fill(0);
  }
}

/** Ed25519 alone, for what is too frequent for ML-DSA's 3.3 KB signatures: individual messages. */
export async function signClassical(message: Uint8Array<ArrayBuffer>, identity: IVaultIdentity): Promise<string> {
  return encode(new Uint8Array(await crypto.subtle.sign("Ed25519", identity.signingKey, message)));
}

export async function verifyClassical(message: Uint8Array<ArrayBuffer>, signature: string, keys: IVaultPublicKeys) {
  try {
    const key = await crypto.subtle.importKey("raw", bytes(keys.signingKey), "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, bytes(signature), message);
  } catch {
    return false;
  }
}

/** Ed25519 and ML-DSA-65, for long-lived statements: both must verify. */
export async function sign(message: Uint8Array<ArrayBuffer>, identity: IVaultIdentity): Promise<IVaultSignature> {
  return {
    ed25519: await signClassical(message, identity),
    mlDsa65: encode(ml_dsa65.sign(message, identity.pqSigningKey, mlDsaContext)),
  };
}

export async function verify(message: Uint8Array<ArrayBuffer>, signature: IVaultSignature, keys: IVaultPublicKeys) {
  try {
    return (
      (await verifyClassical(message, signature.ed25519, keys)) &&
      ml_dsa65.verify(bytes(signature.mlDsa65), message, bytes(keys.pqSigningKey), mlDsaContext)
    );
  } catch {
    return false;
  }
}
