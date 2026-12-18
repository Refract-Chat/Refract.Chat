import { generateMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256, Aes256Gcm } from "@hpke/core";
import { bytesToBase64Url, base64UrlToBytes } from "./pushCrypto.js";
import { isGuidOfType } from "./guid.js";
import type { IVaultEnvelope, IVaultRecoveryEnvelope, IVaultPublicKeys, IVaultWrite } from "./types/vault.js";

export const VAULT_PASSWORD_MIN_LENGTH = 12;
export const VAULT_PASSWORD_MAX_LENGTH = 1024;
export const VAULT_PBKDF2_ITERATIONS = 600_000;
const utf8 = new TextEncoder();
const recoverySuite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const recoveryInfo = utf8.encode("refract-vault-recovery-v1");
const encode = bytesToBase64Url;
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const bytes = (value: string): Uint8Array<ArrayBuffer> => {
  const decoded = base64UrlToBytes(value);
  if (!decoded) throw new Error("Invalid vault encoding.");
  return new Uint8Array(decoded);
};

/** Client memory only. Never send this object to the API or put it in browser storage. */
export interface UnlockedVault {
  version: 1;
  userGuid: string;
  encryptionPrivateKey: string; // PKCS#8 DER
  signingPrivateKey: string; // PKCS#8 DER
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const exactFields = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
const encodedLength = (value: unknown, min: number, max = min) => {
  if (typeof value !== "string" || value.length > Math.ceil((max * 4) / 3)) return false;
  const decoded = base64UrlToBytes(value);
  return !!decoded && decoded.length >= min && decoded.length <= max;
};

export function isVaultPublicKeys(value: unknown): value is IVaultPublicKeys {
  return (
    object(value) &&
    exactFields(value, ["version", "userGuid", "encryptionKey", "signingKey"]) &&
    value.version === 1 &&
    typeof value.userGuid === "string" &&
    isGuidOfType(value.userGuid, "user") &&
    encodedLength(value.encryptionKey, 32) &&
    encodedLength(value.signingKey, 32)
  );
}

function isEnvelope(value: unknown): value is IVaultEnvelope {
  return (
    object(value) &&
    exactFields(value, ["algorithm", "kdf", "salt", "iv", "ciphertext"]) &&
    value.algorithm === "AES-256-GCM" &&
    value.kdf === "PBKDF2-SHA256" &&
    encodedLength(value.salt, 16) &&
    encodedLength(value.iv, 12) &&
    encodedLength(value.ciphertext, 17, 4096)
  );
}

function isRecoveryEnvelope(value: unknown): value is IVaultRecoveryEnvelope {
  return (
    object(value) &&
    exactFields(value, ["algorithm", "encapsulatedKey", "ciphertext"]) &&
    value.algorithm === "HPKE-X25519-HKDF-SHA256-AES-256-GCM" &&
    encodedLength(value.encapsulatedKey, 32) &&
    encodedLength(value.ciphertext, 17, 4096)
  );
}

/** Bounded, strict validation before performing any crypto or accepting API input. */
export function isVaultWrite(value: unknown): value is IVaultWrite {
  return (
    object(value) &&
    value.version === 1 &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) > 0 &&
    (value.revision as number) < 2_147_483_647 &&
    isVaultPublicKeys(value.publicKeys) &&
    encodedLength(value.recoveryPublicKey, 32) &&
    isEnvelope(value.encryptedVault) &&
    isRecoveryEnvelope(value.recoveryVault) &&
    encodedLength(value.signature, 64)
  );
}

// Explicit tuples define canonical bytes, independent of JSON property insertion order.
const publicTuple = (keys: IVaultPublicKeys) => [keys.version, keys.userGuid, keys.encryptionKey, keys.signingKey];
const envelopeTuple = (envelope: IVaultEnvelope) => [
  envelope.algorithm,
  envelope.kdf,
  envelope.salt,
  envelope.iv,
  envelope.ciphertext,
];
const signedBytes = (vault: Omit<IVaultWrite, "signature">) =>
  utf8.encode(
    JSON.stringify([
      "refract-vault-write-v1",
      vault.version,
      vault.revision,
      publicTuple(vault.publicKeys),
      vault.recoveryPublicKey,
      envelopeTuple(vault.encryptedVault),
      [vault.recoveryVault.algorithm, vault.recoveryVault.encapsulatedKey, vault.recoveryVault.ciphertext],
    ]),
  );
const aad = (keys: IVaultPublicKeys, recovery: boolean) =>
  utf8.encode(JSON.stringify(["refract-vault-v1", recovery ? "recovery" : "password", publicTuple(keys)]));

async function sign(vault: Omit<IVaultWrite, "signature">, privateKeys: UnlockedVault): Promise<IVaultWrite> {
  const key = await crypto.subtle.importKey("pkcs8", bytes(privateKeys.signingPrivateKey), "Ed25519", false, ["sign"]);
  return { ...vault, signature: encode(new Uint8Array(await crypto.subtle.sign("Ed25519", key, signedBytes(vault)))) };
}

export async function verifyVaultSignature(vault: IVaultWrite): Promise<boolean> {
  if (!isVaultWrite(vault)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", bytes(vault.publicKeys.signingKey), "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, bytes(vault.signature), signedBytes(vault));
  } catch {
    return false;
  }
}

function recoveryEntropy(phrase: string): Uint8Array<ArrayBuffer> {
  const normalized = phrase.normalize("NFKD").trim().toLowerCase().split(/\s+/).join(" ");
  if (normalized.split(" ").length !== 24) throw new Error("Enter your 24-word vault recovery phrase.");
  try {
    return new Uint8Array(mnemonicToEntropy(normalized, wordlist));
  } catch {
    throw new Error("Check the words and order of your vault recovery phrase.");
  }
}

async function wrappingKey(secret: string, envelope: IVaultEnvelope) {
  const material = utf8.encode(secret);
  try {
    const key = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveKey"]);
    const params = { name: "PBKDF2", hash: "SHA-256", salt: bytes(envelope.salt), iterations: VAULT_PBKDF2_ITERATIONS };
    return await crypto.subtle.deriveKey(params, key, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    material.fill(0);
  }
}

function checkPassword(password: string) {
  if (password.length < VAULT_PASSWORD_MIN_LENGTH || password.length > VAULT_PASSWORD_MAX_LENGTH) {
    throw new Error(
      `Use a vault password between ${VAULT_PASSWORD_MIN_LENGTH} and ${VAULT_PASSWORD_MAX_LENGTH} characters.`,
    );
  }
}

async function seal(privateKeys: UnlockedVault, publicKeys: IVaultPublicKeys, secret: string): Promise<IVaultEnvelope> {
  const envelope: IVaultEnvelope = {
    algorithm: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    salt: encode(random(16)),
    iv: encode(random(12)),
    ciphertext: "",
  };
  const key = await wrappingKey(secret, envelope);
  const plaintext = utf8.encode(JSON.stringify(privateKeys));
  try {
    envelope.ciphertext = encode(
      new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: bytes(envelope.iv), additionalData: aad(publicKeys, false), tagLength: 128 },
          key,
          plaintext,
        ),
      ),
    );
    return envelope;
  } finally {
    plaintext.fill(0);
  }
}

async function recoveryKeyPair(phrase: string) {
  const entropy = recoveryEntropy(phrase);
  let ikm: Uint8Array<ArrayBuffer> | undefined;
  try {
    const material = await crypto.subtle.importKey("raw", entropy, "HKDF", false, ["deriveBits"]);
    ikm = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8.encode("refract-vault-recovery-key-v1") },
        material,
        256,
      ),
    );
    return await recoverySuite.kem.deriveKeyPair(ikm);
  } finally {
    entropy.fill(0);
    ikm?.fill(0);
  }
}

/** Refresh the backup using only the stored recovery public key, without asking for the phrase. */
async function sealRecovery(
  privateKeys: UnlockedVault,
  publicKeys: IVaultPublicKeys,
  recoveryPublicKey: string,
): Promise<IVaultRecoveryEnvelope> {
  const recipientPublicKey = await recoverySuite.kem.deserializePublicKey(bytes(recoveryPublicKey));
  const plaintext = utf8.encode(JSON.stringify(privateKeys));
  try {
    const { enc, ct } = await recoverySuite.seal(
      { recipientPublicKey, info: recoveryInfo },
      plaintext,
      aad(publicKeys, true),
    );
    return {
      algorithm: "HPKE-X25519-HKDF-SHA256-AES-256-GCM",
      encapsulatedKey: encode(new Uint8Array(enc)),
      ciphertext: encode(new Uint8Array(ct)),
    };
  } finally {
    plaintext.fill(0);
  }
}

/** Generates independent master keys and a fresh 256-bit, 24-word BIP39 recovery phrase locally. */
export async function createVault(
  userGuid: string,
  password: string,
): Promise<{ vault: IVaultWrite; recoveryPhrase: string }> {
  checkPassword(password);
  if (!globalThis.crypto?.subtle) throw new Error("Vaults require a secure connection and a browser with Web Crypto.");
  const encryption = await crypto.subtle.generateKey("X25519", true, ["deriveBits"]);
  const signing = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  if (!("publicKey" in encryption) || !("publicKey" in signing)) throw new Error("Key generation failed.");
  const publicKeys: IVaultPublicKeys = {
    version: 1,
    userGuid,
    encryptionKey: encode(new Uint8Array(await crypto.subtle.exportKey("raw", encryption.publicKey))),
    signingKey: encode(new Uint8Array(await crypto.subtle.exportKey("raw", signing.publicKey))),
  };
  if (!isVaultPublicKeys(publicKeys)) throw new Error("Invalid vault owner.");
  const privateKeys: UnlockedVault = {
    version: 1,
    userGuid,
    encryptionPrivateKey: encode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", encryption.privateKey))),
    signingPrivateKey: encode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", signing.privateKey))),
  };
  const recoveryPhrase = generateMnemonic(wordlist, 256);
  const recoveryKeys = await recoveryKeyPair(recoveryPhrase);
  const recoveryPublicKey = encode(new Uint8Array(await recoverySuite.kem.serializePublicKey(recoveryKeys.publicKey)));
  const encryptedVault = await seal(privateKeys, publicKeys, password);
  const recoveryVault = await sealRecovery(privateKeys, publicKeys, recoveryPublicKey);
  return {
    vault: await sign(
      { version: 1, revision: 1, publicKeys, recoveryPublicKey, encryptedVault, recoveryVault },
      privateKeys,
    ),
    recoveryPhrase,
  };
}

/** Caller supplies the authenticated account GUID, never an identity taken from the downloaded vault. */
export async function unlockVault(
  vault: IVaultWrite,
  userGuid: string,
  secret: string,
  recovery = false,
): Promise<UnlockedVault> {
  if (!isVaultWrite(vault) || vault.publicKeys.userGuid !== userGuid || !(await verifyVaultSignature(vault))) {
    throw new Error("The vault failed its integrity check.");
  }
  let plaintext: Uint8Array | undefined;
  try {
    if (recovery) {
      const keys = await recoveryKeyPair(secret);
      if (
        encode(new Uint8Array(await recoverySuite.kem.serializePublicKey(keys.publicKey))) !== vault.recoveryPublicKey
      )
        throw new Error();
      plaintext = new Uint8Array(
        await recoverySuite.open(
          { recipientKey: keys.privateKey, enc: bytes(vault.recoveryVault.encapsulatedKey), info: recoveryInfo },
          bytes(vault.recoveryVault.ciphertext),
          aad(vault.publicKeys, true),
        ),
      );
    } else {
      const envelope = vault.encryptedVault;
      const key = await wrappingKey(secret, envelope);
      plaintext = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: bytes(envelope.iv), additionalData: aad(vault.publicKeys, false), tagLength: 128 },
          key,
          bytes(envelope.ciphertext),
        ),
      );
    }
    const privateKeys = JSON.parse(new TextDecoder().decode(plaintext)) as UnlockedVault;
    if (privateKeys.version !== 1 || privateKeys.userGuid !== userGuid) throw new Error();
    // Import PKCS#8 and derive each public component to detect mismatched private/public copies.
    for (const [algorithm, privateValue, publicValue, usage] of [
      ["X25519", privateKeys.encryptionPrivateKey, vault.publicKeys.encryptionKey, "deriveBits"],
      ["Ed25519", privateKeys.signingPrivateKey, vault.publicKeys.signingKey, "sign"],
    ] as const) {
      const imported = await crypto.subtle.importKey("pkcs8", bytes(privateValue), algorithm, true, [usage]);
      const jwk = await crypto.subtle.exportKey("jwk", imported);
      if (jwk.x !== publicValue) throw new Error();
    }
    return privateKeys;
  } catch {
    throw new Error(
      recovery
        ? "Could not unlock the vault with that recovery phrase."
        : "Could not unlock the vault with that password.",
    );
  } finally {
    plaintext?.fill(0);
  }
}

/** Re-encrypts the same master keys; the independent recovery copy and identity keys stay valid. */
export async function changeVaultPassword(
  vault: IVaultWrite,
  userGuid: string,
  secret: string,
  password: string,
  recovery = false,
): Promise<IVaultWrite> {
  checkPassword(password);
  const privateKeys = await unlockVault(vault, userGuid, secret, recovery);
  const encryptedVault = await seal(privateKeys, vault.publicKeys, password);
  const recoveryVault = await sealRecovery(privateKeys, vault.publicKeys, vault.recoveryPublicKey);
  return sign(
    {
      version: 1,
      revision: vault.revision + 1,
      publicKeys: vault.publicKeys,
      recoveryPublicKey: vault.recoveryPublicKey,
      encryptedVault,
      recoveryVault,
    },
    privateKeys,
  );
}
