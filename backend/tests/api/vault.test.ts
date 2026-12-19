import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";
import { createVault, changeVaultPassword, unlockVault, verifyVaultPublicKeys } from "@refract-chat/sdk";
import { createTestServer, createTestUser, apiFetch } from "../helpers";
import database from "../../models";

describe("user vault API", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let owner: Awaited<ReturnType<typeof createTestUser>>;
  let peer: Awaited<ReturnType<typeof createTestUser>>;
  let guid: string;
  const password = "independent vault password";
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => {
    httpServer.close();
  });
  beforeEach(async () => {
    owner = await createTestUser("vault-owner@test.com");
    peer = await createTestUser("vault-peer@test.com");
    guid = owner.guid;
  });
  const read = (path = "/vault", token = owner.token) => apiFetch(baseUrl, path, { token });
  const write = (body: unknown, method = "POST", token = owner.token) =>
    apiFetch(baseUrl, "/vault", { method, token, body });

  it("requires a session and exposes only the owner's ciphertext and peers' public keys", async () => {
    assert.equal((await apiFetch(baseUrl, "/vault")).res.status, 401);
    assert.equal((await read()).json.vault, null);
    const { vault } = await createVault(guid, password);
    assert.equal((await write(vault)).res.status, 201);
    const own = await read();
    assert.equal(own.res.headers.get("cache-control"), "no-store");
    assert.deepEqual([own.json.vault.slots, own.json.vault.contents], [vault.slots, vault.contents]);
    assert.equal((await read("/vault", peer.token)).json.vault, null);
    const published = await read(`/vault/keys/${encodeURIComponent(guid)}`, peer.token);
    assert.deepEqual(published.json, { success: true, publicKeys: vault.publicKeys });
    assert.equal(await verifyVaultPublicKeys(published.json.publicKeys), true);
    const profile = await read(`/user/${encodeURIComponent(guid)}/profile`, peer.token);
    assert.equal(profile.res.status, 200);
    assert.equal(JSON.stringify(profile.json).includes(vault.contents.ciphertext), false);
    assert.equal((await write(vault)).res.status, 409);
    assert.equal(await database.UserVault.count(), 1);
    assert.equal(await database.UserPublicKey.count(), 1);
  });

  it("rewraps and recovers without changing account credentials; rejects stale updates", async () => {
    const { vault, recoveryPhrase } = await createVault(guid, password);
    const authBefore = await database.UserAuthMethod.unscoped().findAll({ where: { userId: owner.id }, raw: true });
    await write(vault);
    const changed = await changeVaultPassword(vault, guid, recoveryPhrase, "new separate vault password", true);
    const results = await Promise.all([write(changed, "PUT"), write(changed, "PUT")]);
    assert.deepEqual(results.map(({ res }) => res.status).sort(), [200, 409]);
    const stored = (await read()).json.vault;
    assert.deepEqual(
      await unlockVault(stored, guid, "new separate vault password"),
      await unlockVault(vault, guid, password),
    );
    assert.deepEqual(
      await database.UserAuthMethod.unscoped().findAll({ where: { userId: owner.id }, raw: true }),
      authBefore,
    );
  });

  it("rejects foreign owners, unsigned mutations, identity replacement and plaintext fields atomically", async () => {
    const { vault } = await createVault(guid, password);
    assert.equal((await write(vault, "POST", peer.token)).res.status, 400);
    assert.equal((await write({ ...vault, password })).res.status, 400);
    assert.equal(
      (await write({ ...vault, slots: [{ ...vault.slots[0], kdf: "none" }, vault.slots[1]] })).res.status,
      400,
    );
    assert.equal(await database.UserVault.count(), 0);
    assert.equal(await database.UserPublicKey.count(), 0);
    await write(vault);
    assert.equal((await write({ ...vault, revision: 2 }, "PUT")).res.status, 400);
    const replacement = await createVault(guid, password);
    const signedReplacement = await changeVaultPassword(replacement.vault, guid, password, "replacement password");
    assert.equal((await write(signedReplacement, "PUT")).res.status, 400);
    assert.deepEqual((await read()).json.vault.contents, vault.contents);
  });

  it("removes both records when the vault or its owner is deleted", async () => {
    const remove = () => apiFetch(baseUrl, "/vault", { method: "DELETE", token: owner.token });
    await write((await createVault(guid, password)).vault);
    assert.equal((await remove()).res.status, 200);
    assert.equal(await database.UserVault.count(), 0);
    assert.equal(await database.UserPublicKey.count(), 0);
    assert.equal((await remove()).res.status, 404);
    await write((await createVault(guid, password)).vault);
    await database.User.destroy({ where: { id: owner.id } });
    assert.equal(await database.UserVault.count(), 0);
    assert.equal(await database.UserPublicKey.count(), 0);
  });
});
