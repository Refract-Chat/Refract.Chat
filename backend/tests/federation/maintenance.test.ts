import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import database from "../../models";
import FederationMaintenance from "../../src/federation/maintenance";
import FederationShadows from "../../src/federation/shadows";
import FederationServers from "../../src/federation/servers";
import FederationReactions from "../../src/federation/reactions";
import { generateGuid } from "../../src/lib/utils";
import { createTestServer, createTestUser } from "../helpers";
import { FakeInstance, enableFederation, remoteServerSnapshot } from "./fixtures";

const DAY = 24 * 60 * 60 * 1000;

describe("federation: tidying copies", () => {
  let remote: FakeInstance;
  let httpServer: http.Server;

  // copies announce changes over sockets as they are made
  before(async () => {
    ({ httpServer } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
  });

  it("removes people from elsewhere nothing here uses, a week after they were last updated", async () => {
    const unused = (await FederationShadows.upsertUser(remote.row, remote.user("unused")))!;
    const fresh = (await FederationShadows.upsertUser(remote.row, remote.user("fresh")))!;
    const friend = (await FederationShadows.upsertUser(remote.row, remote.user("friend")))!;
    const alice = await createTestUser(`fed-prune-${Date.now()}@test.com`);
    await database.Friendship.create({ initiatorId: alice.id, recipientId: friend, status: "ACCEPTED" });
    const old = new Date(Date.now() - 8 * DAY);
    await database.User.update({ remoteSyncedAt: old }, { where: { id: [unused, friend] } });
    // six days is still within the grace for whoever looked them up
    await database.User.update({ remoteSyncedAt: new Date(Date.now() - 6 * DAY) }, { where: { id: fresh } });

    const result = await FederationMaintenance.prune();
    assert.equal(result.users, 1);
    assert.equal(await database.User.count({ where: { id: unused } }), 0);
    assert.equal(await database.User.count({ where: { id: fresh } }), 1);
    assert.equal(await database.User.count({ where: { id: friend } }), 1);
    // local accounts are never touched
    assert.equal(await database.User.count({ where: { id: alice.id } }), 1);
  });

  it("removes copies of servers none of ours are in, but never forgets an instance", async () => {
    const alice = await createTestUser(`fed-prune-server-${Date.now()}@test.com`);
    const aliceGuid = (await database.User.findByPk(alice.id)).guid;
    const bob = remote.user("bob");
    const snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
    const serverId = (await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id }))!;
    // alice leaves without the owner ever saying so
    await database.ServerMember.destroy({ where: { serverId, userId: alice.id } });

    const result = await FederationMaintenance.prune();
    assert.equal(result.servers, 1);
    assert.equal(await database.Server.count({ where: { id: serverId } }), 0);

    // bob was only known through it; once old enough he goes, but the instance stays, and
    // with it the key it signs with
    await database.User.update({ remoteSyncedAt: new Date(Date.now() - 40 * DAY) }, { where: { guid: bob.guid } });
    await database.Instance.update(
      { lastSeenAt: null, lastFetchedAt: new Date(Date.now() - 40 * DAY) },
      { where: { id: remote.row.id } },
    );
    const later = await FederationMaintenance.prune();
    assert.equal(later.users, 1);
    const instance = await database.Instance.findByPk(remote.row.id);
    assert.equal(instance?.publicKey, remote.row.publicKey);
  });

  it("keeps departed remote reactors until their last reaction is removed", async () => {
    const alice = await createTestUser(`fed-prune-reactor-${Date.now()}@test.com`);
    const reactor = remote.user("departed-reactor");
    const reactorId = (await FederationShadows.upsertUser(remote.row, reactor))!;
    const channel = await database.Channel.create({
      guid: generateGuid("channel"),
      type: "SERVER_TEXT",
      createdBy: alice.id,
    });
    const message = await database.Message.create({
      guid: generateGuid("message"),
      channelId: channel.id,
      createdBy: alice.id,
      content: "A message with an old reaction",
    });
    const reaction = await database.MessageReaction.create({
      messageId: message.id,
      channelId: channel.id,
      createdBy: reactorId,
      emojiKey: "\u{1f44d}",
      emoji: "\u{1f44d}",
    });
    // No membership, friendship or authored message refers to this person.
    await database.User.update({ remoteSyncedAt: new Date(Date.now() - 8 * DAY) }, { where: { id: reactorId } });

    assert.equal((await FederationMaintenance.prune()).users, 0);
    assert.equal(await database.User.count({ where: { id: reactorId } }), 1);
    const snapshot = await FederationReactions.snapshot(message);
    assert.deepEqual(snapshot.entries[0].userGuids, [reactor.guid]);
    assert.equal(snapshot.users[0].username, reactor.username);

    await reaction.destroy();
    assert.equal((await FederationMaintenance.prune()).users, 1);
    assert.equal(await database.User.count({ where: { id: reactorId } }), 0);
  });
});
