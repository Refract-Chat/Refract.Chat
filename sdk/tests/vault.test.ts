import { describe, it } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createVault,
  unlockVault,
  changeVaultPassword,
  verifyVaultSignature,
  verifyVaultPublicKeys,
  vaultFingerprint,
  isVaultWrite,
} from "../src/vaultCrypto.js";
import { base64UrlToBytes, bytesToBase64Url } from "../src/pushCrypto.js";
import type { IVaultPasswordSlot, IVaultRecoverySlot, IVaultWrite } from "../src/types/vault.js";

// flips one byte of a base64url field, keeping its length
const flip = (value: string) => {
  const decoded = base64UrlToBytes(value)!;
  decoded[0] ^= 1;
  return bytesToBase64Url(decoded);
};

describe("vault cryptography", () => {
  const userGuid = `user:test.example:${randomUUID()}`;
  const password = "a separate vault password";

  it("creates post-quantum identity keys, unlockable by password and by recovery phrase", async () => {
    const { vault, recoveryPhrase } = await createVault(userGuid, password);
    assert.equal(recoveryPhrase.split(" ").length, 24);
    assert.equal(await verifyVaultSignature(vault), true);
    assert.equal(await verifyVaultPublicKeys(vault.publicKeys), true);
    assert.equal(base64UrlToBytes(vault.publicKeys.encryptionKey)!.length, 1216);
    assert.equal(base64UrlToBytes(vault.publicKeys.pqSigningKey)!.length, 1952);
    assert.deepEqual(
      vault.slots.map((slot) => slot.type),
      ["password", "recovery"],
    );
    const unlocked = await unlockVault(vault, userGuid, password);
    assert.deepEqual(unlocked.contacts, []);
    assert.deepEqual(await unlockVault(vault, userGuid, recoveryPhrase, true), unlocked);
    const wire = JSON.stringify(vault);
    for (const secret of [
      unlocked.encryptionSeed,
      unlocked.signingKey,
      unlocked.pqSigningSeed,
      recoveryPhrase,
      password,
    ]) {
      assert.equal(wire.includes(secret), false);
    }
    await assert.rejects(unlockVault(vault, userGuid, "wrong password"));
    await assert.rejects(unlockVault(vault, `user:test.example:${randomUUID()}`, password), /integrity/);
    await assert.rejects(unlockVault(vault, userGuid, recoveryPhrase.split(" ").reverse().join(" "), true));
    assert.match(await vaultFingerprint(vault.publicKeys), /^([0-9a-f]{4} ){15}[0-9a-f]{4}$/);
  });

  it("changes the password by replacing only its slot, and recovery keeps working", async () => {
    const { vault, recoveryPhrase } = await createVault(userGuid, password);
    const original = await unlockVault(vault, userGuid, password);
    const changed = await changeVaultPassword(vault, userGuid, password, "a new independent password");
    const recoverySlot = (write: IVaultWrite) => write.slots.find((slot) => slot.type === "recovery");
    assert.equal(changed.revision, 2);
    assert.deepEqual(changed.publicKeys, vault.publicKeys);
    assert.deepEqual(changed.contents, vault.contents);
    assert.deepEqual(recoverySlot(changed), recoverySlot(vault));
    await assert.rejects(unlockVault(changed, userGuid, password));
    assert.deepEqual(await unlockVault(changed, userGuid, "a new independent password"), original);
    assert.deepEqual(await unlockVault(changed, userGuid, recoveryPhrase, true), original);
    const recovered = await changeVaultPassword(changed, userGuid, recoveryPhrase, "a recovered vault password", true);
    assert.equal(recovered.revision, 3);
    assert.deepEqual(await unlockVault(recovered, userGuid, "a recovered vault password"), original);
    assert.deepEqual(await unlockVault(recovered, userGuid, recoveryPhrase, true), original);
  });

  it("refuses tampering with any part, and swapped keys, before decrypting", async () => {
    const { vault } = await createVault(userGuid, password);
    const { vault: other, recoveryPhrase: otherPhrase } = await createVault(userGuid, password);
    const [passwordSlot, recoverySlot] = vault.slots as [IVaultPasswordSlot, IVaultRecoverySlot];
    const otherRecovery = other.slots[1] as IVaultRecoverySlot;
    const tampered: IVaultWrite[] = [
      { ...vault, revision: 2 },
      { ...vault, contents: { ...vault.contents, ciphertext: flip(vault.contents.ciphertext) } },
      { ...vault, slots: [{ ...passwordSlot, wrappedKey: flip(passwordSlot.wrappedKey) }, recoverySlot] },
      { ...vault, slots: [passwordSlot, { ...recoverySlot, recoveryKey: otherRecovery.recoveryKey }] },
      { ...vault, signature: { ...vault.signature, ed25519: flip(vault.signature.ed25519) } },
      { ...vault, signature: { ...vault.signature, mlDsa65: flip(vault.signature.mlDsa65) } },
      { ...vault, publicKeys: other.publicKeys },
      { ...vault, contents: other.contents },
    ];
    for (const write of tampered) {
      assert.equal(await verifyVaultSignature(write), false);
      await assert.rejects(unlockVault(write, userGuid, password), /integrity/);
    }
    // a self-signature that doesn't match its keys is refused, even before any vault is involved
    const swapped = { ...vault.publicKeys, encryptionKey: other.publicKeys.encryptionKey };
    assert.equal(await verifyVaultPublicKeys(swapped), false);
    assert.equal(
      await verifyVaultPublicKeys({
        ...vault.publicKeys,
        signature: { ...vault.publicKeys.signature, mlDsa65: flip(vault.publicKeys.signature.mlDsa65) },
      }),
      false,
    );
    await assert.rejects(unlockVault(vault, userGuid, otherPhrase, true));
  });

  it("validates the shape strictly and boundedly", async () => {
    const { vault } = await createVault(userGuid, password);
    const [passwordSlot, recoverySlot] = vault.slots;
    assert.equal(isVaultWrite(vault), true);
    assert.equal(isVaultWrite({ ...vault, version: 2 }), false);
    assert.equal(isVaultWrite({ ...vault, revision: 0 }), false);
    assert.equal(isVaultWrite({ ...vault, slots: [passwordSlot] }), false);
    assert.equal(isVaultWrite({ ...vault, slots: [passwordSlot, passwordSlot, recoverySlot] }), false);
    assert.equal(isVaultWrite({ ...vault, slots: [passwordSlot, recoverySlot, recoverySlot] }), false);
    assert.equal(isVaultWrite({ ...vault, slots: [{ ...passwordSlot, kdf: "none" }, recoverySlot] }), false);
    assert.equal(isVaultWrite({ ...vault, slots: [passwordSlot, { ...recoverySlot, type: "passkey" }] }), false);
    assert.equal(isVaultWrite({ ...vault, contents: { ...vault.contents, ciphertext: "a".repeat(70_000) } }), false);
    assert.equal(isVaultWrite({ ...vault, publicKeys: { ...vault.publicKeys, extra: 1 } }), false);
    await assert.rejects(createVault(userGuid, "short"));
  });
});
