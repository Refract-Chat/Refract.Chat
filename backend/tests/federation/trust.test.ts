import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import database from "../../models";
import redisStorage from "../../src/redis/redis";
import Outbox, { createActivity } from "../../src/federation/outbox";
import InstanceRegistry, { pendingWellKnown, validateWellKnown } from "../../src/federation/registry";
import FederationTrust from "../../src/services/federationTrust";
import { createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  LOCAL,
  captureFederation,
  enableFederation,
  resetFederationStubs,
  stubWellKnownFetches,
  wellKnown,
} from "./fixtures";

async function eventually(check: () => Promise<boolean>, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("condition never became true");
}

describe("federation: trusting other instances", () => {
  let httpServer: http.Server;
  let origin: string;
  let remote: FakeInstance;
  let alice: { id: number; username: string };
  let aliceGuid: string;

  before(async () => {
    ({ httpServer, socketUrl: origin } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-trust-${Date.now()}@test.com`);
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: alice.id } });
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });

  afterEach(resetFederationStubs);

  const friendRequestFrom = (signer: FakeInstance, username = "bob") => {
    const from = signer.user(username);
    return signer.activity(
      "friend.requested",
      { from, toGuid: aliceGuid, friendshipGuid: signer.guid("friendship") },
      from.guid,
    );
  };
  const pendingRequests = () => database.Friendship.count({ where: { recipientId: alice.id, status: "PENDING" } });
  const instance = () => database.Instance.findOne({ where: { baseUrl: remote.domain } });

  it("pins the first key it sees, and sets a different one aside for an admin", async () => {
    // let in as soon as it is met, so only its key decides whether it is trusted
    enableFederation({ approvalRequired: false });
    const domain = "pinned.example";
    const first = new FakeInstance(domain);
    const second = new FakeInstance(domain);
    await InstanceRegistry.upsert(domain, wellKnown(domain, first.publicKeyB64));
    await InstanceRegistry.upsert(domain, {
      ...wellKnown(domain, second.publicKeyB64),
      federation_url: "https://pinned.example/elsewhere",
    });
    const row = await InstanceRegistry.getByDomain(domain);
    assert.equal(row.publicKey, first.publicKeyB64);
    assert.equal(row.federationUrl, `https://${domain}/federation/v1`);
    assert.equal(JSON.parse(row.pendingWellKnown).public_key, second.publicKeyB64);
    assert.equal(InstanceRegistry.isTrusted(row), false);

    // showing the pinned key again puts it back as it was
    await InstanceRegistry.upsert(domain, wellKnown(domain, first.publicKeyB64));
    assert.equal(InstanceRegistry.isTrusted(await InstanceRegistry.getByDomain(domain)), true);
  });

  it("holds events signed with a key waiting for an admin, and applies them once it is accepted", async () => {
    const rotated = new FakeInstance(remote.domain);
    await (
      await instance()
    ).update({ pendingWellKnown: JSON.stringify(wellKnown(remote.domain, rotated.publicKeyB64)) });

    const held = await rotated.deliver(origin, friendRequestFrom(rotated));
    assert.equal(held.res.status, 202);
    assert.equal(held.json.accepted, 1);
    assert.equal(held.json.results[0].status, "held");
    assert.equal(await pendingRequests(), 0);
    assert.equal(await redisStorage.federation.heldCount(remote.domain), 1);

    // and nothing but events is taken with that key
    const lookup = await rotated.send(origin, "GET", `/users/${alice.username}`);
    assert.equal(lookup.res.status, 403);
    assert.equal(lookup.json.error.code, "instance_pending_approval");

    // what it signs with the key we pinned is heard as before
    const pinned = await remote.deliver(origin, friendRequestFrom(remote, "carol"));
    assert.equal(pinned.json.accepted, 1);
    assert.equal(await pendingRequests(), 1);

    await FederationTrust.acceptKey(remote.domain, "process");
    assert.equal(await pendingRequests(), 2);
    assert.equal(await redisStorage.federation.heldCount(remote.domain), 0);
    assert.equal((await instance()).publicKey, rotated.publicKeyB64);
    const now = await rotated.send(origin, "GET", `/users/${alice.username}`);
    assert.equal(now.res.status, 200);
  });

  it("throws away what was signed with a key an admin refuses, and isn't asked about it again", async () => {
    const rotated = new FakeInstance(remote.domain);
    await (
      await instance()
    ).update({ pendingWellKnown: JSON.stringify(wellKnown(remote.domain, rotated.publicKeyB64)) });
    await rotated.deliver(origin, friendRequestFrom(rotated));
    await FederationTrust.rejectKey(remote.domain);
    assert.equal(await redisStorage.federation.heldCount(remote.domain), 0);
    assert.equal(await pendingRequests(), 0);

    await InstanceRegistry.upsert(remote.domain, wellKnown(remote.domain, rotated.publicKeyB64));
    const row = await instance();
    assert.equal(row.pendingWellKnown, null);
    assert.equal(row.publicKey, remote.publicKeyB64);
    // and nothing goes to the domain while it shows a key we refused
    assert.equal(InstanceRegistry.isTrusted(row), false);
    assert.equal((await rotated.send(origin, "GET", `/users/${alice.username}`)).res.status, 401);
  });

  it("starts new instances waiting by default, unless the allow list names them", async () => {
    assert.equal((await InstanceRegistry.ensure("waiting.example")).trust, "pending");
    enableFederation({ allowedInstances: ["named.example"] });
    assert.equal((await InstanceRegistry.ensure("named.example")).trust, "approved");
    enableFederation({ approvalRequired: false, allowedInstances: [] });
    assert.equal((await InstanceRegistry.ensure("open.example")).trust, "approved");
  });

  it("holds a changed key for an admin even with approval off and the allow list naming it", async () => {
    enableFederation({ approvalRequired: false, allowedInstances: [remote.domain] });
    const rotated = new FakeInstance(remote.domain);
    await InstanceRegistry.upsert(remote.domain, wellKnown(remote.domain, rotated.publicKeyB64));
    const row = await remote.row.reload();
    assert.equal(pendingWellKnown(row)?.public_key, rotated.publicKeyB64);
    assert.equal(InstanceRegistry.isTrusted(row), false);
  });

  describe("with approval required", () => {
    let newcomer: FakeInstance;

    beforeEach(async () => {
      enableFederation({ approvalRequired: true, allowedInstances: [] });
      newcomer = await new FakeInstance("new.example").register();
      await newcomer.row.update({ trust: "pending" });
    });

    it("holds what a waiting instance sends, parks what we send it, and releases both on approval", async () => {
      const { delivered } = captureFederation();
      await newcomer.deliver(origin, friendRequestFrom(newcomer));
      assert.equal((await newcomer.send(origin, "GET", `/users/${alice.username}`)).res.status, 403);
      await Outbox.publish(
        createActivity("server.removed", { serverGuid: `server:${LOCAL}:${randomUUID()}`, userGuids: null }),
        [newcomer.domain],
      );
      assert.equal(delivered.length, 0);
      assert.equal(await redisStorage.federation.parkedCount(newcomer.domain), 1);
      assert.equal(await pendingRequests(), 0);

      // what it sent while waiting can be thrown away even as it is let in
      const released = await FederationTrust.approve(newcomer.domain, "discard");
      assert.equal(released.applied, 0);
      assert.equal(released.sent, 1);
      assert.equal(await pendingRequests(), 0);
      assert.deepEqual(
        delivered.map((entry) => [entry.domain, entry.activity.type]),
        [[newcomer.domain, "server.removed"]],
      );
      assert.equal((await newcomer.send(origin, "GET", `/users/${alice.username}`)).res.status, 200);
    });

    it("refuses an instance an admin rejects, and throws away everything both ways", async () => {
      captureFederation();
      await newcomer.deliver(origin, friendRequestFrom(newcomer));
      await Outbox.publish(
        createActivity("server.removed", { serverGuid: `server:${LOCAL}:${randomUUID()}`, userGuids: null }),
        [newcomer.domain],
      );
      await FederationTrust.reject(newcomer.domain);
      assert.equal(await redisStorage.federation.heldCount(newcomer.domain), 0);
      assert.equal(await redisStorage.federation.parkedCount(newcomer.domain), 0);
      const refused = await newcomer.deliver(origin, friendRequestFrom(newcomer));
      assert.equal(refused.res.status, 403);
      assert.equal(refused.json.error.code, "federation_instance_blocked");
    });
  });

  describe("instances it doesn't know", () => {
    it("reads the well-known file of an instance naming itself at most once a minute", async () => {
      const stranger = new FakeInstance("stranger.example");
      const stub = stubWellKnownFetches({});
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const { res, json } = await stranger.send(origin, "GET", `/users/${alice.username}`);
          // not a bad signature, which it would give up on: we can't tell yet who it is, and it may ask again
          assert.equal(res.status, 503);
          assert.equal(json.error.code, "federation_instance_unreachable");
        }
        assert.deepEqual(stub.fetched, ["stranger.example"]);
      } finally {
        stub.restore();
      }
    });

    it("never verifies a request with a key it just fetched, only sets the key aside", async () => {
      const impostor = new FakeInstance(remote.domain);
      const stub = stubWellKnownFetches({ [remote.domain]: wellKnown(remote.domain, impostor.publicKeyB64) });
      try {
        const { res } = await impostor.send(origin, "GET", `/users/${alice.username}`);
        assert.equal(res.status, 401);
        await eventually(async () => !!(await instance()).pendingWellKnown);
        const row = await instance();
        assert.equal(row.publicKey, remote.publicKeyB64);
        assert.equal(JSON.parse(row.pendingWellKnown).public_key, impostor.publicKeyB64);
      } finally {
        stub.restore();
      }
    });
  });

  it("only takes a secure LiveKit address from a well-known file", () => {
    const file = wellKnown("remote.example", remote.publicKeyB64);
    assert.equal(validateWellKnown("remote.example", file).livekit_url, "wss://livekit.remote.example");
    assert.equal(validateWellKnown("remote.example", { ...file, livekit_url: null }).livekit_url, null);
    for (const livekit_url of ["https://livekit.remote.example", "ws://livekit.remote.example", "livekit", 5]) {
      assert.throws(() => validateWellKnown("remote.example", { ...file, livekit_url }), String(livekit_url));
    }
    enableFederation({ development: true });
    assert.ok(validateWellKnown("remote.example", { ...file, livekit_url: "ws://localhost:7880" }));
  });
});
