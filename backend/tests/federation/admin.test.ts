import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import database from "../../models";
import redisStorage from "../../src/redis/redis";
import { FederationRequestError } from "../../src/federation/client";
import FederationKeys from "../../src/federation/keys";
import InstanceRegistry from "../../src/federation/registry";
import FederationShadows from "../../src/federation/shadows";
import FederationServers from "../../src/federation/servers";
import Outbox, { createActivity } from "../../src/federation/outbox";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import UserService from "../../src/services/user";
import { generateGuid } from "../../src/lib/utils";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  LOCAL,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
  stubWellKnownFetches,
  wellKnown,
} from "./fixtures";

describe("federation: the admin page for other instances", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let remote: FakeInstance;
  let admin: { id: number; guid: string; username: string; token: string };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    admin = await createTestUser(`fed-admin-${Date.now()}@test.com`);
    await UserService.setInstanceRole(admin.id, "ADMIN");
  });

  afterEach(resetFederationStubs);

  const overview = async () => {
    const { res, json } = await apiFetch(baseUrl, "/admin/federation", { token: admin.token });
    assert.equal(res.status, 200, JSON.stringify(json));
    return json;
  };
  const listed = async (domain: string) => (await overview()).instances.find((entry: any) => entry.domain === domain);
  const act = (instanceId: number, action: string, body?: object) =>
    apiFetch(baseUrl, `/admin/federation/instances/${instanceId}/${action}`, {
      method: "POST",
      token: admin.token,
      body,
    });
  const parkDelivery = (domain: string) =>
    Outbox.publish(
      createActivity("server.removed", { serverGuid: `server:${LOCAL}:${randomUUID()}`, userGuids: null }),
      [domain],
    );

  it("shows this instance's key and the config's lists", async () => {
    enableFederation({
      approvalRequired: true,
      allowedInstances: ["remote.example"],
      blockedInstances: ["bad.example"],
    });
    const json = await overview();
    assert.equal(json.enabled, true);
    assert.equal(json.domain, LOCAL);
    assert.equal(json.keyFingerprint, FederationKeys.fingerprint(FederationKeys.publicKey()));
    assert.match(json.keyFingerprint, /^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
    assert.equal(json.approvalRequired, true);
    assert.deepEqual(json.allowedInstances, ["remote.example"]);
    assert.deepEqual(json.blockedInstances, ["bad.example"]);
    assert.equal(json.setAside, 0);
  });

  it("lists each instance with its key, its policy and what we hold from it", async () => {
    captureFederation();
    const bob = remote.user("bob");
    const alice = await createTestUser(`fed-admin-alice-${Date.now()}@test.com`);
    const aliceGuid = (await database.User.findByPk(alice.id)).guid;
    const snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
    await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    await redisStorage.federation.hold(remote.domain, [{ id: "one" }, { id: "two" }]);
    await redisStorage.federation.park(remote.domain, { domain: remote.domain });
    await new FakeInstance("bad.example").register();
    await new FakeInstance("elsewhere.example").register();
    enableFederation({ allowedInstances: ["remote.example"], blockedInstances: ["bad.example"] });

    const entry = await listed(remote.domain);
    assert.equal(entry.id, remote.row.id);
    assert.equal(entry.policy, "allowed");
    assert.equal(entry.trust, "approved");
    assert.equal(entry.status, "available");
    assert.equal(entry.keyFingerprint, FederationKeys.fingerprint(remote.publicKeyB64));
    assert.equal(entry.pendingKey, null);
    assert.equal(entry.showsRefusedKey, false);
    assert.equal(entry.held, 2);
    assert.equal(entry.undelivered, 1);
    assert.deepEqual(entry.copies, { users: 1, servers: 1, conversations: 0 });

    assert.equal((await listed("bad.example")).policy, "blocked");
    assert.equal((await listed("elsewhere.example")).policy, "not_allowed");
  });

  it("shows a new key waiting next to the pinned one, and pins it once accepted", async () => {
    const rotated = new FakeInstance(remote.domain);
    await remote.row.update({
      pendingWellKnown: JSON.stringify(wellKnown(remote.domain, rotated.publicKeyB64)),
      pendingKeySeenAt: new Date(),
    });
    const waiting = await listed(remote.domain);
    assert.equal(waiting.keyFingerprint, FederationKeys.fingerprint(remote.publicKeyB64));
    assert.equal(waiting.pendingKey.fingerprint, FederationKeys.fingerprint(rotated.publicKeyB64));
    assert.equal(typeof waiting.pendingKey.seenAt, "number");

    const { res, json } = await act(remote.row.id, "key/accept", { heldMessages: "process" });
    assert.equal(res.status, 200, JSON.stringify(json));
    assert.equal(json.instance.keyFingerprint, FederationKeys.fingerprint(rotated.publicKeyB64));
    assert.equal(json.instance.pendingKey, null);
  });

  it("refuses a new key, and says the instance shows a refused one", async () => {
    const rotated = new FakeInstance(remote.domain);
    await remote.row.update({ pendingWellKnown: JSON.stringify(wellKnown(remote.domain, rotated.publicKeyB64)) });
    const { json } = await act(remote.row.id, "key/reject");
    assert.equal(json.instance.pendingKey, null);
    assert.equal(json.instance.showsRefusedKey, true);
    assert.equal(json.instance.keyFingerprint, FederationKeys.fingerprint(remote.publicKeyB64));
  });

  describe("with approval required", () => {
    let newcomer: FakeInstance;

    beforeEach(async () => {
      enableFederation({ approvalRequired: true, allowedInstances: [] });
      newcomer = await new FakeInstance("new.example").register();
      await newcomer.row.update({ trust: "pending" });
    });

    it("approves a waiting instance, throwing away what it sent and sending what waited for it", async () => {
      const { delivered } = captureFederation();
      await redisStorage.federation.hold(newcomer.domain, [{ id: "held" }]);
      await parkDelivery(newcomer.domain);
      assert.equal((await listed(newcomer.domain)).undelivered, 1);

      const { res, json } = await act(newcomer.row.id, "approve", { heldMessages: "discard" });
      assert.equal(res.status, 200, JSON.stringify(json));
      assert.equal(json.instance.trust, "approved");
      assert.equal(json.instance.held, 0);
      assert.equal(json.instance.undelivered, 0);
      assert.deepEqual(
        delivered.map((entry) => entry.domain),
        [newcomer.domain],
      );
    });

    it("rejects a waiting instance and drops what waited both ways", async () => {
      captureFederation();
      await redisStorage.federation.hold(newcomer.domain, [{ id: "held" }]);
      await parkDelivery(newcomer.domain);
      const { json } = await act(newcomer.row.id, "reject");
      assert.equal(json.instance.trust, "rejected");
      assert.equal(json.instance.held, 0);
      assert.equal(json.instance.undelivered, 0);
    });

    it("needs to be told what to do with what was held", async () => {
      for (const body of [undefined, {}, { heldMessages: "keep" }]) {
        const { res, json } = await act(newcomer.row.id, "approve", body);
        assert.equal(res.status, 400);
        assert.equal(json.error.code, "invalid_parameters");
      }
      assert.equal((await listed(newcomer.domain)).trust, "pending");
    });
  });

  describe("checking an instance", () => {
    it("marks a reachable instance available again and sends it what was parked", async () => {
      // its file is read again, and it is asked whether it takes what we sign
      const { delivered, requests } = captureFederation((_domain, method, path) => {
        assert.deepEqual([method, path], ["GET", "/ping"]);
        return { success: true };
      });
      await remote.row.update({ status: "unavailable", unavailableSince: new Date(Date.now() - 60_000) });
      await redisStorage.federation.park(remote.domain, {
        domain: remote.domain,
        activity: createActivity("server.removed", { serverGuid: `server:${LOCAL}:${randomUUID()}`, userGuids: null }),
      });
      const stub = stubWellKnownFetches({ [remote.domain]: wellKnown(remote.domain, remote.publicKeyB64) });
      try {
        const { res, json } = await act(remote.row.id, "check");
        assert.equal(res.status, 200, JSON.stringify(json));
        assert.deepEqual(stub.fetched, [remote.domain]);
        assert.equal(requests.length, 1);
        assert.equal(json.instance.status, "available");
        assert.equal(json.instance.unavailableSince, null);
        assert.equal(json.instance.undelivered, 0);
        assert.equal(typeof json.instance.lastSeenAt, "number");
        assert.deepEqual(
          delivered.map((entry) => entry.domain),
          [remote.domain],
        );
      } finally {
        stub.restore();
      }
    });

    it("marks an unreachable instance unavailable, keeping when it went", async () => {
      const stub = stubWellKnownFetches({});
      try {
        const first = await act(remote.row.id, "check");
        assert.equal(first.res.status, 200, JSON.stringify(first.json));
        assert.equal(first.json.instance.status, "unavailable");
        assert.equal(typeof first.json.instance.lastErrorAt, "number");
        const since = first.json.instance.unavailableSince;
        assert.equal(typeof since, "number");

        const again = await act(remote.row.id, "check");
        assert.equal(again.json.instance.unavailableSince, since);
      } finally {
        stub.restore();
      }
    });

    it("doesn't take a readable file for an instance that is there: one that gives no answer stays unavailable", async () => {
      // its file comes from a cache in front of it, say, while the instance itself is down
      captureFederation((domain) => {
        throw new FederationRequestError(domain, 502, "federation_instance_unreachable", "down", true, true);
      });
      await redisStorage.federation.park(remote.domain, {
        domain: remote.domain,
        activity: createActivity("server.removed", { serverGuid: `server:${LOCAL}:${randomUUID()}`, userGuids: null }),
      });
      const stub = stubWellKnownFetches({ [remote.domain]: wellKnown(remote.domain, remote.publicKeyB64) });
      try {
        const { json } = await act(remote.row.id, "check");
        assert.equal(json.instance.status, "unavailable");
        assert.equal(json.instance.undelivered, 1);
      } finally {
        stub.restore();
      }
    });

    it("sets a new key it finds aside for an admin", async () => {
      const rotated = new FakeInstance(remote.domain);
      const stub = stubWellKnownFetches({ [remote.domain]: wellKnown(remote.domain, rotated.publicKeyB64) });
      try {
        const { json } = await act(remote.row.id, "check");
        assert.equal(json.instance.keyFingerprint, FederationKeys.fingerprint(remote.publicKeyB64));
        assert.equal(json.instance.pendingKey.fingerprint, FederationKeys.fingerprint(rotated.publicKeyB64));
      } finally {
        stub.restore();
      }
    });
  });

  it("is only for instance admins", async () => {
    const mod = await createTestUser(`fed-admin-mod-${Date.now()}@test.com`);
    await UserService.setInstanceRole(mod.id, "MOD");
    const user = await createTestUser(`fed-admin-user-${Date.now()}@test.com`);
    for (const token of [mod.token, user.token]) {
      assert.equal((await apiFetch(baseUrl, "/admin/federation", { token })).res.status, 403);
      const check = await apiFetch(baseUrl, `/admin/federation/instances/${remote.row.id}/check`, {
        method: "POST",
        token,
      });
      assert.equal(check.res.status, 403);
      const wipe = await apiFetch(baseUrl, `/admin/federation/instances/${remote.row.id}/wipe`, {
        method: "POST",
        token,
      });
      assert.equal(wipe.res.status, 403);
    }
    assert.equal((await apiFetch(baseUrl, "/admin/federation")).res.status, 401);
  });

  it("answers not found for an instance it has no row for, and refuses a bad id", async () => {
    const missing = await act(remote.row.id + 1000, "reject");
    assert.equal(missing.res.status, 404);
    assert.equal(missing.json.error.code, "not_found");
    assert.equal((await act(0, "reject")).res.status, 400);
    assert.equal(
      (await apiFetch(baseUrl, "/admin/federation/instances/abc/check", { method: "POST", token: admin.token })).res
        .status,
      400,
    );
  });

  describe("wiping an instance", () => {
    it("forgets everything held from it, and what its people did here, without telling it", async () => {
      const { delivered } = captureFederation();
      const bob = remote.user("bob");
      const alice = await createTestUser(`fed-wipe-alice-${Date.now()}@test.com`);
      const aliceGuid = (await database.User.findByPk(alice.id)).guid;
      // a copy of its server, with one of ours in it
      const snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
      await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
      const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
      const carolId = (await FederationShadows.upsertUser(remote.row, remote.user("carol")))!;

      // its people in a server of ours, writing and reacting there, and a friend of ours
      const { server } = await ServerService.create({ name: "ours", createdBy: alice.id });
      await ServerMemberService.addMember(server.id, carolId);
      const channel = await database.Channel.findOne({ where: { serverId: server.id, type: "SERVER_TEXT" } });
      const theirs = await database.Message.create({
        guid: generateGuid("message"),
        channelId: channel.id,
        createdBy: carolId,
        content: "from elsewhere",
      });
      const ours = await database.Message.create({
        guid: generateGuid("message"),
        channelId: channel.id,
        createdBy: alice.id,
        content: "from here",
      });
      await database.MessageReaction.create({
        messageId: ours.id,
        channelId: channel.id,
        createdBy: carolId,
        emojiKey: "\u{1f44d}",
        emoji: "\u{1f44d}",
      });
      await database.Friendship.create({ initiatorId: alice.id, recipientId: bobId, status: "ACCEPTED" });
      await redisStorage.federation.hold(remote.domain, [{ id: "one" }]);
      await redisStorage.federation.park(remote.domain, { domain: remote.domain });

      const { res, json } = await act(remote.row.id, "wipe");
      assert.equal(res.status, 200, JSON.stringify(json));
      assert.equal(json.wiped.servers, 1);
      assert.equal(json.wiped.users, 2);
      assert.equal(json.wiped.messages, 1);

      const instanceId = remote.row.id;
      assert.equal(await database.Instance.count({ where: { id: instanceId } }), 0);
      for (const model of [database.User, database.Server, database.Channel]) {
        assert.equal(await model.count({ where: { instanceId } }), 0);
      }
      assert.equal(await database.Message.count({ where: { id: theirs.id } }), 0);
      assert.equal(await database.MessageReaction.count({ where: { messageId: ours.id } }), 0);
      assert.equal(await database.Friendship.count({ where: { initiatorId: alice.id } }), 0);
      // ours stay as they were
      assert.equal(await database.Message.count({ where: { id: ours.id } }), 1);
      assert.equal(await database.Server.count({ where: { id: server.id } }), 1);
      assert.equal(await database.ServerMember.count({ where: { serverId: server.id, userId: alice.id } }), 1);
      assert.equal(await redisStorage.federation.heldCount(remote.domain), 0);
      assert.equal(await redisStorage.federation.parkedCount(remote.domain), 0);
      assert.equal(
        delivered.filter((entry) => entry.domain === remote.domain).length,
        0,
        "nothing is sent to the wiped instance",
      );
      assert.equal(await listed(remote.domain), undefined);
    });

    it("pins whatever key it shows next, as when it was first in touch", async () => {
      const { res } = await act(remote.row.id, "wipe");
      assert.equal(res.status, 200);
      const recreated = new FakeInstance(remote.domain);
      const stub = stubWellKnownFetches({ [remote.domain]: wellKnown(remote.domain, recreated.publicKeyB64) });
      try {
        const row = await InstanceRegistry.resolve(remote.domain);
        assert.equal(row.publicKey, recreated.publicKeyB64);
        assert.ok(!row.pendingWellKnown);
      } finally {
        stub.restore();
      }
    });

    it("answers not found for an instance it has no row for", async () => {
      assert.equal((await act(remote.row.id + 1000, "wipe")).res.status, 404);
    });
  });
});
