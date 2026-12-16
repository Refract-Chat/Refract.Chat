import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import database from "../../models";
import TokenService from "../../src/services/token";
import UserService from "../../src/services/user";
import { accountAccessError } from "../../src/services/session";
import BotAccessService from "../../src/services/botAccess";
import FederationShadows, { describeUser } from "../../src/federation/shadows";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { FakeInstance, LOCAL, enableFederation, resetFederationStubs } from "./fixtures";

describe("federation: copies of people from elsewhere", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let bob: ReturnType<FakeInstance["user"]>;
  let copyId: number;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    bob = remote.user("bob");
    copyId = (await FederationShadows.upsertUser(remote.row, bob))!;
  });

  afterEach(resetFederationStubs);

  it("retains a home instance's Turbo badge in its public copy", async () => {
    await FederationShadows.upsertUser(remote.row, {
      ...bob,
      turbo: true,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    });
    const copy = await database.User.findByPk(copyId);
    assert.equal(copy.turbo, true);
    assert.equal(UserService.transformToMinimal(copy)!.turbo, true);
    assert.equal((await describeUser(copy)).turbo, true);
  });

  it("are marked as a bot on their own instance's word alone, and governed here no differently for it", async () => {
    const at = (later: number) => new Date(Date.parse(bob.updatedAt) + later).toISOString();
    // an instance that has only now begun to say describes its bot under the version already held
    await FederationShadows.upsertUser(remote.row, { ...bob, isBot: true });
    const copy = await database.User.findByPk(copyId);
    assert.equal(copy.isBot, true);
    assert.equal(UserService.transformToMinimal(copy)!.isBot, true);
    assert.equal((await describeUser(copy)).isBot, true);
    // one that doesn't say leaves the mark as it is
    await FederationShadows.upsertUser(remote.row, { ...bob, displayName: "Bobby", updatedAt: at(1000) });
    await copy.reload();
    assert.deepEqual([copy.displayName, copy.isBot], ["Bobby", true]);

    // another instance's word isn't taken, about someone held here or someone new
    const third = await new FakeInstance("third.example").register();
    await FederationShadows.upsertUser(third.row, { ...bob, isBot: false, updatedAt: at(2000) });
    assert.equal((await copy.reload()).isBot, true);
    const carolId = await FederationShadows.upsertUser(third.row, { ...remote.user("carol"), isBot: true });
    assert.equal((await database.User.findByPk(carolId)).isBot, false);

    // the mark keeps them out of what only people do,
    const alice = await createTestUser(`fed-bot-mark-${Date.now()}@test.com`);
    const asked = await apiFetch(baseUrl, "/friends/request", {
      method: "POST",
      token: alice.token,
      body: { recipientGuid: copy.guid },
    });
    assert.equal(asked.res.status, 403, JSON.stringify(asked.json));
    // and that is all it does: a bot's policy and its credentials are its own instance's
    assert.deepEqual(await BotAccessService.policy(copyId), { isBot: false, bot: null });
    await assert.rejects(TokenService.issue(copyId, "BOT", undefined, undefined, { serverId: 1 }), {
      code: "remote_account",
    });

    // their instance saying otherwise takes the mark away again
    await FederationShadows.upsertUser(remote.row, { ...bob, isBot: false, updatedAt: at(1000) });
    assert.equal((await copy.reload()).isBot, false);
  });

  it("are never given a credential here", async () => {
    for (const type of ["SESSION", "REFRESH", "LOGIN", "RESET"] as const) {
      await assert.rejects(TokenService.issue(copyId, type), { code: "remote_account" });
    }
  });

  it("never pass the account checks for signing in or connecting", async () => {
    const copy = await database.User.findByPk(copyId);
    assert.equal(accountAccessError(copy, []), "remote_account");
    assert.equal(accountAccessError(copy, [], true), "remote_account");
    // only what serves them as their instance's user: its signed requests, their place in a call
    assert.equal(accountAccessError(copy, [], false, { allowRemote: true }), null);
  });

  it("can only be allowed or denied by an admin here, never promoted", async () => {
    const admin = await createTestUser(`fed-admin-${Date.now()}@test.com`);
    await UserService.setInstanceRole(admin.id, "ADMIN");
    for (const newRole of ["ADMIN", "MOD", "NEW"]) {
      const { res, json } = await apiFetch(baseUrl, `/admin/users/${bob.guid}/role`, {
        method: "POST",
        token: admin.token,
        body: { newRole },
      });
      assert.equal(res.status, 400, newRole);
      assert.equal(json.error.code, "invalid_parameters");
    }
    await assert.rejects(UserService.setInstanceRole(copyId, "ADMIN"));
    assert.equal((await database.User.findByPk(copyId)).instanceRole, "USER");

    const denied = await apiFetch(baseUrl, `/admin/users/${bob.guid}/role`, {
      method: "POST",
      token: admin.token,
      body: { newRole: "DENIED" },
    });
    assert.equal(denied.res.status, 200, JSON.stringify(denied.json));
  });

  it("show in the admin user list with the instance they are from", async () => {
    const admin = await createTestUser(`fed-list-${Date.now()}@test.com`);
    await UserService.setInstanceRole(admin.id, "ADMIN");
    const { res, json } = await apiFetch(baseUrl, "/admin/users", { token: admin.token });
    assert.equal(res.status, 200);
    const listed = json.users.find((entry: any) => entry.id === copyId);
    assert.equal(listed.instance, "remote.example");
    assert.equal(listed.lastSeenAt, null, "a copy never connects from an address here");
    assert.equal(listed.banCount, 0);
  });

  it("can't act through their instance once denied here", async () => {
    await database.User.update({ instanceRole: "DENIED" }, { where: { id: copyId } });
    const { res, json } = await remote.send(
      origin,
      "GET",
      `/servers/${encodeURIComponent(`server:${LOCAL}:${randomUUID()}`)}`,
      undefined,
      { actor: bob.guid },
    );
    assert.equal(res.status, 403);
    assert.equal(json.error.code, "account_denied");
  });
});
