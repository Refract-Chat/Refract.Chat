import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { IFederatedServerSnapshot } from "@refract-chat/sdk";

import database from "../../models";
import redisStorage from "../../src/redis/redis";
import Inbox from "../../src/federation/inbox";
import FederationServers from "../../src/federation/servers";
import { createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
  wireMessage,
} from "./fixtures";

describe("federation: the inbox", () => {
  let httpServer: http.Server;
  let origin: string;
  let remote: FakeInstance;
  let bob: ReturnType<FakeInstance["user"]>;
  let snapshot: IFederatedServerSnapshot;
  let channelGuid: string;

  before(async () => {
    ({ httpServer, socketUrl: origin } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    captureFederation();
    remote = await new FakeInstance("remote.example").register();
    bob = remote.user("bob");
    const alice = await createTestUser(`fed-inbox-${Date.now()}@test.com`);
    const aliceGuid = (await database.User.findByPk(alice.id)).guid;
    snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
    await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    channelGuid = snapshot.channels[0].guid;
  });

  afterEach(resetFederationStubs);

  const copyOf = (guid: string) => database.Message.findOne({ where: { guid } });

  it("drops a malformed activity before it is queued, so a corrected resend is taken", async () => {
    const wire = wireMessage(channelGuid, bob.guid, "hello");
    const broken = remote.activity("message.created", { message: { ...wire, content: 5 as any }, author: bob });
    const refused = await remote.deliver(origin, broken);
    assert.equal(refused.res.status, 202);
    assert.deepEqual([refused.json.accepted, refused.json.rejected], [0, 1]);
    assert.equal(refused.json.results[0].id, broken.id);
    assert.equal(refused.json.results[0].status, "rejected");
    assert.ok(refused.json.results[0].reason);
    assert.equal(await copyOf(wire.guid), null);

    const fixed = await remote.deliver(origin, { ...broken, payload: { message: wire, author: bob } });
    assert.deepEqual([fixed.json.accepted, fixed.json.rejected], [1, 0]);
    assert.deepEqual(fixed.json.results, [{ id: broken.id, status: "queued" }]);
    assert.equal((await copyOf(wire.guid))?.content, "hello");

    // the sender trying again is told it was already taken
    const again = await remote.deliver(origin, { ...broken, payload: { message: wire, author: bob } });
    assert.equal(again.json.results[0].status, "ignored");
  });

  it("keeps a deleted message deleted when the event creating it arrives after", async () => {
    const wire = wireMessage(channelGuid, bob.guid, "gone");
    await remote.deliver(origin, remote.activity("message.deleted", { messageGuid: wire.guid, channelGuid }));
    await remote.deliver(origin, remote.activity("message.created", { message: wire, author: bob }));
    assert.equal(await copyOf(wire.guid), null);
  });

  it("ignores an edit older than the one already applied", async () => {
    const wire = wireMessage(channelGuid, bob.guid, "first");
    const at = (offset: number) => new Date(Date.parse(wire.createdAt) + offset).toISOString();
    await remote.deliver(origin, remote.activity("message.created", { message: wire, author: bob }));
    await remote.deliver(
      origin,
      remote.activity("message.updated", {
        message: { ...wire, content: "newest", isEdited: true, updatedAt: at(2000) },
      }),
    );
    await remote.deliver(
      origin,
      remote.activity("message.updated", {
        message: { ...wire, content: "older", isEdited: true, updatedAt: at(1000) },
      }),
    );
    assert.equal((await copyOf(wire.guid))?.content, "newest");
  });

  it("doesn't bring back a server its owner deleted", async () => {
    const serverGuid = snapshot.server.guid;
    await remote.deliver(origin, remote.activity("server.removed", { serverGuid, userGuids: null }));
    assert.equal(await database.Server.count({ where: { guid: serverGuid } }), 0);
    // a snapshot sent before the deletion, arriving after it
    await remote.deliver(
      origin,
      remote.activity("server.snapshot", { snapshot: { ...snapshot, version: snapshot.version + 1 } }),
    );
    assert.equal(await database.Server.count({ where: { guid: serverGuid } }), 0);
  });

  it("stops hearing an instance once it is blocked, even what it sent before", async () => {
    const wire = wireMessage(channelGuid, bob.guid, "queued earlier");
    const activity = remote.activity("message.created", { message: wire, author: bob });
    enableFederation({ blockedInstances: [remote.domain] });
    await Inbox.process({ origin: remote.domain, activity });
    assert.equal(await copyOf(wire.guid), null);
  });

  it("sets aside an activity that failed every retry, and takes it again if it is resent", async () => {
    const activity = remote.activity("message.deleted", {
      messageGuid: wireMessage(channelGuid, bob.guid, "x").guid,
      channelGuid,
    });
    assert.equal(await redisStorage.federation.claimActivity(activity.id), true);
    const before = await redisStorage.federation.setAsideCount();
    await Inbox.giveUp({ origin: remote.domain, activity }, new Error("database away"));
    assert.equal(await redisStorage.federation.setAsideCount(), before + 1);
    assert.equal(await redisStorage.federation.claimActivity(activity.id), true);
  });
});
