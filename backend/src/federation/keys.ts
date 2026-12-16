import fs from "node:fs";
import path from "node:path";
import {
  KeyObject,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";

import ConfigLibrary from "../lib/config";
import { appLogger } from "../middleware/logging";

/**
 * This instance's Ed25519 signing key.
 *
 * Kept as a PKCS#8 PEM file at `federation.privateKeyPath`, and created there
 * on first use. Other instances remember the public half from our well-known
 * file, so losing the file means they stop trusting us until they refetch it.
 *
 * The key only signs: requests travel over HTTPS, and the signature proves which
 * instance sent them and that nothing in between changed them.
 */
let cached: { path: string; privateKey: KeyObject; publicKeyB64: string } | null = null;

function resolvePath(configured: string): string {
  return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured);
}

function load(): NonNullable<typeof cached> {
  const keyPath = resolvePath(ConfigLibrary.getFederationConfig().privateKeyPath);
  if (cached?.path === keyPath) return cached;

  let privateKey: KeyObject;
  if (fs.existsSync(keyPath)) {
    privateKey = createPrivateKey(fs.readFileSync(keyPath, "utf8"));
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error(`Federation key at ${keyPath} is not an Ed25519 private key`);
    }
  } else {
    privateKey = generateKeyPairSync("ed25519").privateKey;
    fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
    // wx: never replace a key another process wrote in the meantime
    try {
      fs.writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
      appLogger.info(`Created federation signing key at ${keyPath}`);
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      privateKey = createPrivateKey(fs.readFileSync(keyPath, "utf8"));
    }
  }

  const publicKeyB64 = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
  cached = { path: keyPath, privateKey, publicKeyB64 };
  return cached;
}

export default class FederationKeys {
  /** Load the key, creating it if needed. Called at startup so a bad path fails early. */
  static ensure(): void {
    load();
  }

  /** base64 SPKI DER, as published in the well-known file. */
  static publicKey(): string {
    return load().publicKeyB64;
  }

  static sign(data: string | Buffer): string {
    return sign(null, Buffer.from(data), load().privateKey).toString("base64");
  }

  /** Check a signature against another instance's published key. Never throws. */
  static verify(publicKeyB64: string, data: string | Buffer, signatureB64: string): boolean {
    try {
      const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
      if (key.asymmetricKeyType !== "ed25519") return false;
      return verify(null, Buffer.from(data), key, Buffer.from(signatureB64, "base64"));
    } catch {
      return false;
    }
  }

  /**
   * A short SHA-256 of a published key, in groups of four, for an admin to
   * compare by eye with what another instance's admin reads out. Not for
   * checking signatures: that always uses the whole key.
   */
  static fingerprint(publicKeyB64: string): string {
    const hex = createHash("sha256").update(publicKeyB64).digest("hex").slice(0, 16);
    return hex.match(/.{4}/g)!.join(" ");
  }

  static resetForTests(): void {
    cached = null;
  }
}
