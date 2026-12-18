import { generateMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { CipherSuite, HkdfSha256, Aes256Gcm } from "@hpke/core";
import { XWing } from "@hpke/hybridkem-x-wing";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToBase64Url, base64UrlToBytes } from "./pushCrypto.js";
import { isGuidOfType } from "./guid.js";
import type {
  IUnlockedVault,
  IVaultContents,
  IVaultPasswordSlot,
  IVaultPublicKeys,
  IVaultRecoverySlot,
  IVaultSignature,
  IVaultSlot,
  IVaultWrite,
} from "./types/vault.js";

export const VAULT_PASSWORD_MIN_LENGTH = 12;
export const VAULT_PASSWORD_MAX_LENGTH = 1024;
export const VAULT_PBKDF2_ITERATIONS = 600_000;
const MAX_SLOTS = 8;
const MAX_CONTENTS_BYTES = 48 * 1024;
// X-Wing (ML-KEM-768 + X25519) public key and encapsulation; ML-DSA-65 public key and signature
const XWING_KEY = 1216;
const XWING_ENC = 1120;
const ML_DSA_KEY = 1952;
const ML_DSA_SIGNATURE = 3309;
// an Ed25519 PKCS#8 private key, and a 32-byte vault key with its 16-byte tag
const ED25519_PKCS8 = 48;
const WRAPPED_KEY = 48;

const utf8 = new TextEncoder();
// X-Wing HPKE base mode; Web Crypto is loaded only when it is first used
const suite = new CipherSuite({ kem: new XWing(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const recoveryInfo = utf8.encode("refract-vault-recovery-v1");
const mlDsaContext = { context: utf8.encode("refract-vault-v1") };
const encode = bytesToBase64Url;
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const json = (value: unknown) => utf8.encode(JSON.stringify(value));
const bytes = (value: string): Uint8Array<ArrayBuffer> => {
  const decoded = base64UrlToBytes(value);
  if (!decoded) throw new Error("Invalid vault encoding.");
  return new Uint8Array(decoded);
};

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const exactFields = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
const encodedLength = (value: unknown, min: number, max = min) => {
  if (typeof value !== "string" || value.length > Math.ceil((max * 4) / 3)) return false;
  const decoded = base64UrlToBytes(value);
  return !!decoded && decoded.length >= min && decoded.length <= max;
};

const isSignature = (value: unknown): value is IVaultSignature =>
  object(value) &&
  exactFields(value, ["ed25519", "mlDsa65"]) &&
  encodedLength(value.ed25519, 64) &&
  encodedLength(value.mlDsa65, ML_DSA_SIGNATURE);

export function isVaultPublicKeys(value: unknown): value is IVaultPublicKeys {
  return (
    object(value) &&
    exactFields(value, ["version", "userGuid", "encryptionKey", "signingKey", "pqSigningKey", "signature"]) &&
    value.version === 1 &&
    isGuidOfType(value.userGuid, "user") &&
    encodedLength(value.encryptionKey, XWING_KEY) &&
    encodedLength(value.signingKey, 32) &&
    encodedLength(value.pqSigningKey, ML_DSA_KEY) &&
    isSignature(value.signature)
  );
}

function isSlot(value: unknown): value is IVaultSlot {
  if (!object(value)) return false;
  if (value.type === "password") {
    return (
      exactFields(value, ["type", "kdf", "salt", "iv", "wrappedKey"]) &&
      value.kdf === "PBKDF2-SHA256" &&
      encodedLength(value.salt, 16) &&
      encodedLength(value.iv, 12) &&
      encodedLength(value.wrappedKey, WRAPPED_KEY)
    );
  }
  return (
    value.type === "recovery" &&
    exactFields(value, ["type", "recoveryKey", "encapsulatedKey", "wrappedKey"]) &&
    encodedLength(value.recoveryKey, XWING_KEY) &&
    encodedLength(value.encapsulatedKey, XWING_ENC) &&
    encodedLength(value.wrappedKey, WRAPPED_KEY)
  );
}

/** Bounded, strict validation before performing any crypto or accepting API input. */
export function isVaultWrite(value: unknown): value is IVaultWrite {
  if (
    !object(value) ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.revision) ||
    (value.revision as number) <= 0 ||
    (value.revision as number) >= 2_147_483_647 ||
    !isVaultPublicKeys(value.publicKeys) ||
    !isSignature(value.signature) ||
    !object(value.contents) ||
    !exactFields(value.contents, ["iv", "ciphertext"]) ||
    !encodedLength(value.contents.iv, 12) ||
    !encodedLength(value.contents.ciphertext, 17, MAX_CONTENTS_BYTES)
  ) {
    return false;
  }
  const slots = value.slots;
  if (!Array.isArray(slots) || slots.length < 2 || slots.length > MAX_SLOTS || !slots.every(isSlot)) return false;
  // exactly one recovery slot, so at least one other; at most one password
  const count = (type: IVaultSlot["type"]) => slots.filter((slot) => slot.type === type).length;
  return count("recovery") === 1 && count("password") <= 1;
}

function isUnlockedVault(value: unknown): value is IUnlockedVault {
  return (
    object(value) &&
    exactFields(value, ["version", "userGuid", "encryptionSeed", "signingKey", "pqSigningSeed", "contacts"]) &&
    value.version === 1 &&
    isGuidOfType(value.userGuid, "user") &&
    encodedLength(value.encryptionSeed, 32) &&
    encodedLength(value.signingKey, ED25519_PKCS8) &&
    encodedLength(value.pqSigningSeed, 32) &&
    Array.isArray(value.contacts) &&
    value.contacts.every(
      (contact) =>
        object(contact) &&
        exactFields(contact, ["userGuid", "fingerprint", "verifiedAt"]) &&
        isGuidOfType(contact.userGuid, "user") &&
        typeof contact.fingerprint === "string" &&
        (contact.verifiedAt === null || typeof contact.verifiedAt === "string"),
    )
  );
}

// Explicit tuples define canonical bytes, independent of JSON property insertion order.
const keyTuple = (keys: Omit<IVaultPublicKeys, "signature">) => [
  keys.version,
  keys.userGuid,
  keys.encryptionKey,
  keys.signingKey,
  keys.pqSigningKey,
];
const slotTuple = (slot: IVaultSlot) =>
  slot.type === "password"
    ? [slot.type, slot.kdf, slot.salt, slot.iv, slot.wrappedKey]
    : [slot.type, slot.recoveryKey, slot.encapsulatedKey, slot.wrappedKey];
const keysStatement = (keys: Omit<IVaultPublicKeys, "signature">) => json(["refract-vault-keys-v1", ...keyTuple(keys)]);
const writeStatement = (vault: Omit<IVaultWrite, "signature">) =>
  json([
    "refract-vault-write-v1",
    vault.version,
    vault.revision,
    [...keyTuple(vault.publicKeys), vault.publicKeys.signature.ed25519, vault.publicKeys.signature.mlDsa65],
    vault.slots.map(slotTuple),
    [vault.contents.iv, vault.contents.ciphertext],
  ]);
const slotAad = (type: IVaultSlot["type"], keys: IVaultPublicKeys) =>
  json(["refract-vault-slot-v1", type, keyTuple(keys)]);
const contentsAad = (keys: IVaultPublicKeys) => json(["refract-vault-contents-v1", keyTuple(keys)]);

/** The private keys, imported from the decrypted contents, with the public halves they derive. */
async function identityKeys(unlocked: IUnlockedVault) {
  const signing = await crypto.subtle.importKey("pkcs8", bytes(unlocked.signingKey), "Ed25519", true, ["sign"]);
  const seed = bytes(unlocked.pqSigningSeed);
  const encryptionSeed = bytes(unlocked.encryptionSeed);
  try {
    const pq = ml_dsa65.keygen(seed);
    const encryption = await suite.kem.deriveKeyPair(encryptionSeed);
    const publicKeys: Omit<IVaultPublicKeys, "signature"> = {
      version: 1,
      userGuid: unlocked.userGuid,
      encryptionKey: encode(new Uint8Array(await suite.kem.serializePublicKey(encryption.publicKey))),
      signingKey: (await crypto.subtle.exportKey("jwk", signing)).x!,
      pqSigningKey: encode(pq.publicKey),
    };
    return { signing, pqSecretKey: pq.secretKey, publicKeys };
  } finally {
    seed.fill(0);
    encryptionSeed.fill(0);
  }
}
type IdentityKeys = Awaited<ReturnType<typeof identityKeys>>;

async function sign(message: Uint8Array<ArrayBuffer>, keys: IdentityKeys): Promise<IVaultSignature> {
  return {
    ed25519: encode(new Uint8Array(await crypto.subtle.sign("Ed25519", keys.signing, message))),
    mlDsa65: encode(ml_dsa65.sign(message, keys.pqSecretKey, mlDsaContext)),
  };
}

async function verify(message: Uint8Array<ArrayBuffer>, signature: IVaultSignature, keys: IVaultPublicKeys) {
  try {
    const key = await crypto.subtle.importKey("raw", bytes(keys.signingKey), "Ed25519", false, ["verify"]);
    return (
      (await crypto.subtle.verify("Ed25519", key, bytes(signature.ed25519), message)) &&
      ml_dsa65.verify(bytes(signature.mlDsa65), message, bytes(keys.pqSigningKey), mlDsaContext)
    );
  } catch {
    return false;
  }
}

/** Whether someone's published keys are well formed and signed by themselves. Check this before trusting them. */
export async function verifyVaultPublicKeys(keys: unknown): Promise<boolean> {
  return isVaultPublicKeys(keys) && verify(keysStatement(keys), keys.signature, keys);
}

/** Both halves of both signatures: the public keys' own, and the write's. */
export async function verifyVaultSignature(vault: unknown): Promise<boolean> {
  return (
    isVaultWrite(vault) &&
    (await verifyVaultPublicKeys(vault.publicKeys)) &&
    verify(writeStatement(vault), vault.signature, vault.publicKeys)
  );
}

/** A short, stable name for a set of public keys, for comparing them by eye and for pinning. */
export async function vaultFingerprint(keys: IVaultPublicKeys): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", json(["refract-vault-fingerprint-v1", ...keyTuple(keys)])),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .match(/.{4}/g)!
    .join(" ");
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

/** The same 24 words always give the same X-Wing key pair. */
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
    return await suite.kem.deriveKeyPair(ikm);
  } finally {
    entropy.fill(0);
    ikm?.fill(0);
  }
}

async function passwordKey(password: string, salt: string) {
  const material = utf8.encode(password);
  try {
    const key = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveKey"]);
    const params = { name: "PBKDF2", hash: "SHA-256", salt: bytes(salt), iterations: VAULT_PBKDF2_ITERATIONS };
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

async function passwordSlot(
  vaultKey: Uint8Array<ArrayBuffer>,
  keys: IVaultPublicKeys,
  password: string,
): Promise<IVaultPasswordSlot> {
  const salt = encode(random(16));
  const iv = encode(random(12));
  const wrapped = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: bytes(iv), additionalData: slotAad("password", keys) },
    await passwordKey(password, salt),
    vaultKey,
  );
  return { type: "password", kdf: "PBKDF2-SHA256", salt, iv, wrappedKey: encode(new Uint8Array(wrapped)) };
}

/** Needs only the recovery public key, so the slot can be rewrapped without the phrase. */
async function recoverySlot(
  vaultKey: Uint8Array<ArrayBuffer>,
  keys: IVaultPublicKeys,
  recoveryKey: string,
): Promise<IVaultRecoverySlot> {
  const recipientPublicKey = await suite.kem.deserializePublicKey(bytes(recoveryKey));
  const { enc, ct } = await suite.seal({ recipientPublicKey, info: recoveryInfo }, vaultKey, slotAad("recovery", keys));
  return {
    type: "recovery",
    recoveryKey,
    encapsulatedKey: encode(new Uint8Array(enc)),
    wrappedKey: encode(new Uint8Array(ct)),
  };
}

async function openSlot(vault: IVaultWrite, secret: string, recovery: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const slot = vault.slots.find((candidate) => candidate.type === (recovery ? "recovery" : "password"));
  if (!slot) throw new Error();
  if (slot.type === "recovery") {
    const pair = await recoveryKeyPair(secret);
    if (encode(new Uint8Array(await suite.kem.serializePublicKey(pair.publicKey))) !== slot.recoveryKey) {
      throw new Error();
    }
    const opened = await suite.open(
      { recipientKey: pair.privateKey, enc: bytes(slot.encapsulatedKey), info: recoveryInfo },
      bytes(slot.wrappedKey),
      slotAad("recovery", vault.publicKeys),
    );
    return new Uint8Array(opened);
  }
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes(slot.iv), additionalData: slotAad("password", vault.publicKeys) },
    await passwordKey(secret, slot.salt),
    bytes(slot.wrappedKey),
  );
  return new Uint8Array(opened);
}

const contentsKey = (vaultKey: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey("raw", vaultKey, "AES-GCM", false, ["encrypt", "decrypt"]);

async function sealContents(
  vaultKey: Uint8Array<ArrayBuffer>,
  unlocked: IUnlockedVault,
  keys: IVaultPublicKeys,
): Promise<IVaultContents> {
  const iv = encode(random(12));
  const plaintext = json(unlocked);
  try {
    if (plaintext.length + 16 > MAX_CONTENTS_BYTES) throw new Error("The vault is full.");
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bytes(iv), additionalData: contentsAad(keys) },
      await contentsKey(vaultKey),
      plaintext,
    );
    return { iv, ciphertext: encode(new Uint8Array(ciphertext)) };
  } finally {
    plaintext.fill(0);
  }
}

async function signWrite(vault: Omit<IVaultWrite, "signature">, keys: IdentityKeys): Promise<IVaultWrite> {
  return { ...vault, signature: await sign(writeStatement(vault), keys) };
}

/** Generates independent identity keys and a fresh 256-bit, 24-word BIP39 recovery phrase locally. */
export async function createVault(
  userGuid: string,
  password: string,
): Promise<{ vault: IVaultWrite; recoveryPhrase: string }> {
  checkPassword(password);
  if (!globalThis.crypto?.subtle) throw new Error("Vaults require a secure connection and a browser with Web Crypto.");
  if (!isGuidOfType(userGuid, "user")) throw new Error("Invalid vault owner.");
  const signing = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const unlocked: IUnlockedVault = {
    version: 1,
    userGuid,
    encryptionSeed: encode(random(32)),
    signingKey: encode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", signing.privateKey))),
    pqSigningSeed: encode(random(32)),
    contacts: [],
  };
  const keys = await identityKeys(unlocked);
  const publicKeys: IVaultPublicKeys = {
    ...keys.publicKeys,
    signature: await sign(keysStatement(keys.publicKeys), keys),
  };
  const recoveryPhrase = generateMnemonic(wordlist, 256);
  const recovery = await recoveryKeyPair(recoveryPhrase);
  const recoveryKey = encode(new Uint8Array(await suite.kem.serializePublicKey(recovery.publicKey)));
  const vaultKey = random(32);
  try {
    const slots = [
      await passwordSlot(vaultKey, publicKeys, password),
      await recoverySlot(vaultKey, publicKeys, recoveryKey),
    ];
    const contents = await sealContents(vaultKey, unlocked, publicKeys);
    return { vault: await signWrite({ version: 1, revision: 1, publicKeys, slots, contents }, keys), recoveryPhrase };
  } finally {
    vaultKey.fill(0);
    keys.pqSecretKey.fill(0);
  }
}

/** The vault key and contents, after checking the signatures and that every private key matches its public key. */
async function open(vault: IVaultWrite, userGuid: string, secret: string, recovery: boolean) {
  if (!(await verifyVaultSignature(vault)) || vault.publicKeys.userGuid !== userGuid) {
    throw new Error("The vault failed its integrity check.");
  }
  let plaintext: Uint8Array | undefined;
  try {
    const vaultKey = await openSlot(vault, secret, recovery);
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes(vault.contents.iv), additionalData: contentsAad(vault.publicKeys) },
        await contentsKey(vaultKey),
        bytes(vault.contents.ciphertext),
      ),
    );
    const unlocked: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    if (!isUnlockedVault(unlocked) || unlocked.userGuid !== userGuid) throw new Error();
    const keys = await identityKeys(unlocked);
    keys.pqSecretKey.fill(0);
    if (keyTuple(keys.publicKeys).join() !== keyTuple(vault.publicKeys).join()) throw new Error();
    return { vaultKey, unlocked };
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

/** Caller supplies the authenticated account GUID, never an identity taken from the downloaded vault. */
export async function unlockVault(
  vault: IVaultWrite,
  userGuid: string,
  secret: string,
  recovery = false,
): Promise<IUnlockedVault> {
  const { vaultKey, unlocked } = await open(vault, userGuid, secret, recovery);
  vaultKey.fill(0);
  return unlocked;
}

/** Replaces only the password slot: the vault key, contents and recovery slot stay as they are. */
export async function changeVaultPassword(
  vault: IVaultWrite,
  userGuid: string,
  secret: string,
  password: string,
  recovery = false,
): Promise<IVaultWrite> {
  checkPassword(password);
  const { vaultKey, unlocked } = await open(vault, userGuid, secret, recovery);
  const keys = await identityKeys(unlocked);
  try {
    const slots = [
      ...vault.slots.filter((slot) => slot.type !== "password"),
      await passwordSlot(vaultKey, vault.publicKeys, password),
    ];
    return await signWrite(
      { version: 1, revision: vault.revision + 1, publicKeys: vault.publicKeys, slots, contents: vault.contents },
      keys,
    );
  } finally {
    vaultKey.fill(0);
    keys.pqSecretKey.fill(0);
  }
}
