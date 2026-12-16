import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { FriendshipStatus, SocketEventType, guidInstance } from "@refract-chat/sdk";

import database from "../../models";
import FederationShadows from "../../src/federation/shadows";
import { setPeerFetchForTests } from "../../src/federation/http";
import SocketService from "../../src/services/socket";
import { setTransportForTests } from "../../src/federation/transport";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { FakeInstance, LOCAL, captureFederation, enableFederation, resetFederationStubs } from "./fixtures";

let httpServer: http.Server;
let baseUrl: string;
let origin: string;
let remote: FakeInstance;
let alice: { id: number; guid: string; username: string; token: string };
let aliceGuid: string;

const friendshipsOf = (userId: number) =>
  database.Friendship.findAll({
    where: { [require("sequelize").Op.or]: [{ initiatorId: userId }, { recipientId: userId }] },
  });

describe("federation: people and friends", () => {
  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-friend-${Date.now()}@test.com`);
    // requests reach only those their search setting lets the asker find; remote people share no server
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: alice.id } });
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });

  afterEach(resetFederationStubs);

  after(() => {
    httpServer.close();
  });

  it("gives new users GUIDs naming this instance", () => {
    assert.equal(aliceGuid.startsWith(`user:${LOCAL}:`), true);
  });

  it("finds someone elsewhere by address or GUID, keeping a copy that can't sign in", async () => {
    const bob = remote.user("bob");
    const { requests } = captureFederation((domain, method, path, options) => {
      assert.equal(domain, "remote.example");
      assert.equal(options.actor, aliceGuid);
      if (path === "/users/bob?search=1" || path === `/users/${encodeURIComponent(bob.guid)}?search=1`)
        return { success: true, user: bob };
      throw Object.assign(new Error("missing"), {});
    });

    const { json } = await apiFetch(baseUrl, `/user/search?q=${encodeURIComponent("bob@Remote.Example")}`, {
      token: alice.token,
    });
    assert.equal(json.users.length, 1);
    assert.equal(json.users[0].username, "bob@remote.example");
    assert.equal(json.users[0].instance, "remote.example");
    assert.equal(json.users[0].guid, bob.guid);

    const again = await apiFetch(baseUrl, `/user/search?q=${encodeURIComponent(bob.guid)}`, { token: alice.token });
    assert.equal(again.json.users[0].id, json.users[0].id);
    assert.equal(requests.length, 2);

    const shadow = await database.User.findByPk(json.users[0].id);
    assert.equal(shadow.instanceId, remote.row.id);
    assert.equal(await database.UserAuthMethod.count({ where: { userId: shadow.id } }), 0);
  });

  it("tells the person searching when federation is off or the instance is blocked", async () => {
    enableFederation({ blockedInstances: ["remote.example"] });
    const blocked = await apiFetch(baseUrl, `/user/search?q=bob@remote.example`, { token: alice.token });
    assert.equal(blocked.res.status, 403);
    assert.equal(blocked.json.error.code, "federation_instance_blocked");
  });

  it("sends a friend request elsewhere, and becomes friends when it is accepted", async () => {
    const bob = remote.user("bob");
    const { delivered } = captureFederation(() => ({ success: true, user: bob }));
    const [found] = (await apiFetch(baseUrl, `/user/search?q=bob@remote.example`, { token: alice.token })).json.users;

    const sent = await apiFetch(baseUrl, "/friends/request", {
      method: "POST",
      token: alice.token,
      body: { recipientGuid: found.guid },
    });
    assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].domain, "remote.example");
    assert.equal(delivered[0].activity.type, "friend.requested");
    assert.equal(delivered[0].activity.actor, aliceGuid);
    assert.equal((delivered[0].activity.payload as any).toGuid, bob.guid);
    // the request is named here, and kept under that name on both instances
    const friendshipGuid = (delivered[0].activity.payload as any).friendshipGuid;
    assert.equal(guidInstance(friendshipGuid), LOCAL);
    assert.equal((await friendshipsOf(alice.id))[0].guid, friendshipGuid);

    await remote.deliver(
      origin,
      remote.activity("friend.accepted", { by: bob, requesterGuid: aliceGuid, friendshipGuid }, bob.guid),
    );
    const [friendship] = await friendshipsOf(alice.id);
    assert.equal(friendship.status, FriendshipStatus.ACCEPTED);
    // The acceptance came from there, so only our newly visible presence goes back.
    assert.deepEqual(
      delivered.map((entry) => entry.activity.type),
      ["friend.requested", "user.presence.updated"],
    );
    assert.equal(delivered[1].domain, "remote.example");
    assert.equal(delivered[1].activity.actor, aliceGuid);
    assert.equal((delivered[1].activity.payload as any).userGuid, aliceGuid);
  });

  it("keeps no request from elsewhere for someone whose search setting doesn't let the asker find them", async () => {
    await database.User.update({ searchVisibility: "mutual_servers" }, { where: { id: alice.id } });
    const carol = remote.user("carol");
    captureFederation();
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        { from: carol, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        carol.guid,
      ),
    );
    assert.deepEqual(await friendshipsOf(alice.id), []);
  });

  it("takes a request from elsewhere, and answers it there", async () => {
    const carol = remote.user("carol");
    const { delivered } = captureFederation();

    const friendshipGuid = remote.guid("friendship");
    await remote.deliver(
      origin,
      remote.activity("friend.requested", { from: carol, toGuid: aliceGuid, friendshipGuid }, carol.guid),
    );
    const [pending] = await friendshipsOf(alice.id);
    assert.equal(pending.status, FriendshipStatus.PENDING);
    assert.equal(pending.recipientId, alice.id);
    assert.equal(pending.guid, friendshipGuid);

    const accepted = await apiFetch(baseUrl, `/friends/${pending.id}/accept`, { method: "PATCH", token: alice.token });
    assert.equal(accepted.res.status, 200, JSON.stringify(accepted.json));
    assert.deepEqual(
      delivered.map((entry) => entry.activity.type),
      ["friend.accepted", "user.presence.updated"],
    );
    assert.equal((delivered[0].activity.payload as any).requesterGuid, carol.guid);
    assert.equal((delivered[0].activity.payload as any).friendshipGuid, friendshipGuid);
    assert.equal(delivered[1].domain, "remote.example");
    assert.equal((delivered[1].activity.payload as any).userGuid, aliceGuid);

    await remote.deliver(
      origin,
      remote.activity("friend.removed", { byGuid: carol.guid, otherGuid: aliceGuid, friendshipGuid }, carol.guid),
    );
    assert.equal((await friendshipsOf(alice.id)).length, 0);
  });

  it("names a friendship asked for from both sides at once the same on both: the smaller GUID", async () => {
    const dave = remote.user("dave");
    const { delivered } = captureFederation(() => ({ success: true, user: dave }));
    const [found] = (await apiFetch(baseUrl, `/user/search?q=dave@remote.example`, { token: alice.token })).json.users;
    await apiFetch(baseUrl, "/friends/request", {
      method: "POST",
      token: alice.token,
      body: { recipientGuid: found.guid },
    });
    const ours = (delivered[0].activity.payload as any).friendshipGuid as string;
    const theirs = remote.guid("friendship");

    await remote.deliver(
      origin,
      remote.activity("friend.requested", { from: dave, toGuid: aliceGuid, friendshipGuid: theirs }, dave.guid),
    );
    const [friendship] = await friendshipsOf(alice.id);
    assert.equal(friendship.status, FriendshipStatus.ACCEPTED);
    assert.equal(friendship.guid, [ours, theirs].sort()[0]);
  });

  it("answers a request for a friendship held here, for an instance that forgot it", async () => {
    const carol = remote.user("carol");
    const first = remote.guid("friendship");
    await remote.deliver(
      origin,
      remote.activity("friend.requested", { from: carol, toGuid: aliceGuid, friendshipGuid: first }, carol.guid),
    );
    const [pending] = await friendshipsOf(alice.id);
    await apiFetch(baseUrl, `/friends/${pending.id}/accept`, { method: "PATCH", token: alice.token });

    // their instance was wiped, and asks again under a new name
    const { delivered } = captureFederation();
    const again = remote.guid("friendship");
    await remote.deliver(
      origin,
      remote.activity("friend.requested", { from: carol, toGuid: aliceGuid, friendshipGuid: again }, carol.guid),
    );
    assert.deepEqual(
      delivered.map((entry) => entry.activity.type),
      ["friend.accepted"],
    );
    assert.equal((delivered[0].activity.payload as any).requesterGuid, carol.guid);
    const [friendship] = await friendshipsOf(alice.id);
    assert.equal(friendship.status, FriendshipStatus.ACCEPTED);
  });

  it("tells the asker what the other instance did with their request", async () => {
    const bob = remote.user("bob");
    captureFederation(() => ({ success: true, user: bob }));
    const [found] = (await apiFetch(baseUrl, `/user/search?q=bob@remote.example`, { token: alice.token })).json.users;
    const updates: { userId: number; event: string; data: any }[] = [];
    const emit = SocketService.emitToUser;
    SocketService.emitToUser = async (userId: number, event: string, data: any) => {
      if (event === SocketEventType.FEDERATION_DELIVERY_UPDATED) updates.push({ userId, event, data });
    };
    // their inbox holds it: they haven't approved us yet
    setTransportForTests({ deliver: async (_domain, [activity]) => [{ id: activity.id, status: "held" }] });
    try {
      const sent = await apiFetch(baseUrl, "/friends/request", {
        method: "POST",
        token: alice.token,
        body: { recipientGuid: found.guid },
      });
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
    } finally {
      SocketService.emitToUser = emit;
    }
    // on its way, then held there; why is for admins
    assert.deepEqual(
      updates.map((update) => update.data.state),
      ["pending", "held"],
    );
    const held = updates[1];
    assert.equal(held.userId, alice.id);
    assert.equal(held.data.kind, "friendship");
    assert.equal(held.data.domain, "remote.example");
    assert.equal(held.data.code, undefined);
  });

  it("refuses a request their instance won't take, saying which side is waiting", async () => {
    const dom = remote.user("dom");
    await FederationShadows.upsertUser(remote.row, dom);
    // their instance hasn't approved us: it answers our signed lookup with its own "pending"
    setPeerFetchForTests(
      (async () =>
        new Response(JSON.stringify({ success: false, error: { code: "instance_pending_approval" } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    );
    try {
      const ask = () =>
        apiFetch(baseUrl, "/friends/request", {
          method: "POST",
          token: alice.token,
          body: { recipientGuid: dom.guid },
        });
      const theirs = await ask();
      assert.equal(theirs.res.status, 403);
      assert.equal(theirs.json.error.code, "federation_remote_pending");
      assert.match(theirs.json.error.message, /remote\.example hasn't approved this instance/);

      // and when it is us that hasn't approved them
      await remote.row.update({ trust: "pending" });
      const ours = await ask();
      assert.equal(ours.json.error.code, "instance_pending_approval");
      assert.match(ours.json.error.message, /remote\.example is waiting for an administrator here/);
      assert.equal((await friendshipsOf(alice.id)).length, 0);
    } finally {
      setPeerFetchForTests(null);
    }
  });

  it("ignores requests that don't come from the person they name", async () => {
    const carol = remote.user("carol");
    const dave = remote.user("dave");
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        { from: carol, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        dave.guid,
      ),
    );
    assert.equal((await friendshipsOf(alice.id)).length, 0);
  });

  it("keeps a block local, ending the friendship and showing the blocker offline", async () => {
    const carol = remote.user("carol");
    const { delivered } = captureFederation();
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        { from: carol, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        carol.guid,
      ),
    );
    const shadow = await database.User.findOne({ where: { guid: carol.guid } });

    await apiFetch(baseUrl, "/friends/block", {
      method: "POST",
      token: alice.token,
      body: { blockedGuid: shadow.guid },
    });
    assert.deepEqual(
      delivered.map((entry) => entry.activity.type),
      ["friend.removed"],
    );
    assert.equal(delivered[0].domain, "remote.example");

    // and another request from them changes nothing
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        { from: carol, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        carol.guid,
      ),
    );
    const [row] = await friendshipsOf(alice.id);
    assert.equal(row.status, FriendshipStatus.BLOCKED);
  });

  it("updates a copy only from the person's own instance, and only forwards", async () => {
    const carol = remote.user("carol");
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        { from: carol, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        carol.guid,
      ),
    );

    const renamed = {
      ...carol,
      username: "caroline",
      displayName: "Caroline",
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    };
    await remote.deliver(origin, remote.activity("user.updated", { user: renamed }, carol.guid));
    let shadow = await database.User.findOne({ where: { guid: carol.guid } });
    assert.equal(shadow.username, "caroline@remote.example");
    assert.equal(shadow.displayName, "Caroline");

    // an older description arriving late changes nothing
    await remote.deliver(
      origin,
      remote.activity("user.updated", { user: { ...carol, displayName: "Old" } }, carol.guid),
    );
    shadow = await database.User.findOne({ where: { guid: carol.guid } });
    assert.equal(shadow.displayName, "Caroline");

    // nor does another instance describing them
    const other = await new FakeInstance("other.example").register();
    await other.deliver(
      origin,
      other.activity("user.updated", { user: { ...renamed, displayName: "Forged" } }, carol.guid),
    );
    shadow = await database.User.findOne({ where: { guid: carol.guid } });
    assert.equal(shadow.displayName, "Caroline");
  });

  it("tells the instances that know someone when their profile changes", async () => {
    const carol = remote.user("carol");
    const { delivered } = captureFederation();
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        { from: carol, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        carol.guid,
      ),
    );

    const res = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: alice.token,
      body: { displayName: "Alice A" },
    });
    assert.equal(res.res.status, 200, JSON.stringify(res.json));
    const update = delivered.find((entry) => entry.activity.type === "user.updated");
    assert.equal(update?.domain, "remote.example");
    assert.equal((update!.activity.payload as any).user.displayName, "Alice A");
  });
});
