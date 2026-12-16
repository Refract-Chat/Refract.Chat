import fs from "node:fs";
import path from "node:path";
import {
  KeyObject,
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { appLogger } from "../middleware/logging";
import { dataPath } from "./const";

/**
 * This instance's X25519 key, which encrypts the secret settings it stores (OAuth client secrets, the
 * KLIPY key). Kept as a PKCS#8 PEM file under DATA_DIR and created there on first use, like the
 * federation signing key. Losing the file means every secret setting has to be entered again, so it
 * belongs in backups with the database, and never in the database itself.
 *
 * A value is sealed to the public key with a key pair of its own (X25519, then HKDF-SHA256 and
 * AES-256-GCM), so it is one self-contained string: `v1:<ephemeral key>:<iv>:<tag>:<ciphertext>`.
 */
const INFO = Buffer.from("refract/instance-config/v1");

let cached: { path: string; privateKey: KeyObject; publicKey: KeyObject } | null = null;

function load(): NonNullable<typeof cached> {
  const keyPath = path.resolve(process.cwd(), dataPath("instance-x25519.pem"));
  if (cached?.path === keyPath) return cached;

  let privateKey: KeyObject;
  if (fs.existsSync(keyPath)) {
    privateKey = createPrivateKey(fs.readFileSync(keyPath, "utf8"));
    if (privateKey.asymmetricKeyType !== "x25519") throw new Error(`${keyPath} is not an X25519 private key`);
  } else {
    privateKey = generateKeyPairSync("x25519").privateKey;
    fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
    // wx: never replace a key another process wrote in the meantime
    try {
      fs.writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
      appLogger.info(`Created the instance key at ${keyPath}; back it up with the database`);
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      privateKey = createPrivateKey(fs.readFileSync(keyPath, "utf8"));
    }
  }
  cached = { path: keyPath, privateKey, publicKey: createPublicKey(privateKey) };
  return cached;
}

const raw = (key: KeyObject) => key.export({ type: "spki", format: "der" });

function derive(shared: Buffer, ephemeral: Buffer, recipient: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeral, recipient]), INFO, 32));
}

export default class InstanceKey {
  /** Load the key, creating it if needed. Called at startup so a bad path fails early. */
  static ensure(): void {
    load();
  }

  /** The key this process uses: its file, and its public half (SPKI, base64) to compare with a copy. */
  static describe(): { path: string; publicKey: string } {
    const { path: keyPath, publicKey } = load();
    return { path: keyPath, publicKey: raw(publicKey).toString("base64") };
  }

  static seal(value: string): string {
    const { publicKey } = load();
    const ephemeral = generateKeyPairSync("x25519");
    const ephemeralRaw = raw(ephemeral.publicKey);
    const key = derive(diffieHellman({ privateKey: ephemeral.privateKey, publicKey }), ephemeralRaw, raw(publicKey));
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return ["v1", ephemeralRaw, iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64")).join(":");
  }

  /** Throws when the value was not sealed to this instance's key, such as after the key file was replaced. */
  static open(sealed: string): string {
    const { privateKey, publicKey } = load();
    const [version, ...parts] = sealed.split(":");
    if (version !== "v1" || parts.length !== 4) throw new Error("Not a sealed setting");
    const [ephemeralRaw, iv, tag, encrypted] = parts.map((part) => Buffer.from(part, "base64"));
    const ephemeral = createPublicKey({ key: ephemeralRaw, format: "der", type: "spki" });
    const key = derive(diffieHellman({ privateKey, publicKey: ephemeral }), ephemeralRaw, raw(publicKey));
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  }

  static resetForTests() {
    cached = null;
  }
}
