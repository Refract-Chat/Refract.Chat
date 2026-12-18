import { describe, it } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createVault,
  unlockVault,
  changeVaultPassword,
  verifyVaultSignature,
  isVaultWrite,
} from "../src/vaultCrypto.js";

describe("vault cryptography", () => {
  const userGuid = `user:test.example:${randomUUID()}`;
  const password = "a separate vault password";

  it("creates independent keys and two encrypted copies recoverable with separate credentials", async () => {
    const { vault, recoveryPhrase } = await createVault(userGuid, password);
    assert.equal(recoveryPhrase.split(" ").length, 24);
    assert.equal(await verifyVaultSignature(vault), true);
    assert.notEqual(vault.publicKeys.encryptionKey, vault.publicKeys.signingKey);
    assert.notEqual(vault.recoveryPublicKey, vault.publicKeys.encryptionKey);
    const primary = await unlockVault(vault, userGuid, password);
    assert.deepEqual(await unlockVault(vault, userGuid, recoveryPhrase, true), primary);
    assert.equal(JSON.stringify(vault).includes(primary.encryptionPrivateKey), false);
    assert.equal(JSON.stringify(vault).includes(primary.signingPrivateKey), false);
    assert.equal(JSON.stringify(vault).includes(recoveryPhrase), false);
    assert.equal(JSON.stringify(vault).includes(password), false);
    await assert.rejects(unlockVault(vault, userGuid, "wrong password"));
    await assert.rejects(unlockVault(vault, randomUUID(), password), /integrity/);
    await assert.rejects(unlockVault(vault, userGuid, recoveryPhrase.split(" ").reverse().join(" "), true));
  });

  it("changes the password and refreshes the recovery backup using only its public key", async () => {
    const { vault, recoveryPhrase } = await createVault(userGuid, password);
    const original = await unlockVault(vault, userGuid, password);
    const changed = await changeVaultPassword(vault, userGuid, password, "a new independent password");
    assert.equal(changed.revision, 2);
    assert.deepEqual(changed.publicKeys, vault.publicKeys);
    assert.equal(changed.recoveryPublicKey, vault.recoveryPublicKey);
    assert.notDeepEqual(changed.recoveryVault, vault.recoveryVault);
    assert.notEqual(changed.encryptedVault.salt, vault.encryptedVault.salt);
    assert.notEqual(changed.encryptedVault.iv, vault.encryptedVault.iv);
    await assert.rejects(unlockVault(changed, userGuid, password));
    assert.deepEqual(await unlockVault(changed, userGuid, "a new independent password"), original);
    assert.deepEqual(await unlockVault(changed, userGuid, recoveryPhrase, true), original);
    const recovered = await changeVaultPassword(changed, userGuid, recoveryPhrase, "a recovered vault password", true);
    assert.deepEqual(await unlockVault(recovered, userGuid, "a recovered vault password"), original);
    assert.deepEqual(await unlockVault(recovered, userGuid, recoveryPhrase, true), original);
  });

  it("rejects tampering, swapped envelopes and unsupported formats before decrypting", async () => {
    const { vault } = await createVault(userGuid, password);
    const { vault: other, recoveryPhrase } = await createVault(userGuid, password);
    for (const tampered of [
      { ...vault, revision: 2 },
      { ...vault, recoveryPublicKey: other.recoveryPublicKey },
      { ...vault, recoveryVault: other.recoveryVault },
      { ...vault, encryptedVault: other.encryptedVault },
      { ...vault, publicKeys: other.publicKeys },
    ]) {
      assert.equal(await verifyVaultSignature(tampered), false);
      await assert.rejects(unlockVault(tampered, userGuid, password), /integrity/);
    }
    await assert.rejects(unlockVault(vault, userGuid, recoveryPhrase, true));
    assert.equal(isVaultWrite({ ...vault, version: 2 }), false);
    assert.equal(isVaultWrite({ ...vault, revision: 0 }), false);
    assert.equal(
      isVaultWrite({ ...vault, encryptedVault: { ...vault.encryptedVault, ciphertext: "a".repeat(6000) } }),
      false,
    );
    assert.equal(isVaultWrite({ ...vault, encryptedVault: { ...vault.encryptedVault, kdf: "none" } }), false);
    await assert.rejects(createVault(userGuid, "short"));
  });
});
