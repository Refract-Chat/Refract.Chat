import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { addTestMember, apiFetch, befriend, createTestServer, createTestUser } from "../helpers";
import ServerService from "../../src/services/server";
import database from "../../models";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;

let httpServer: http.Server;
let baseUrl: string;

describe("who can reach whom", () => {
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());

  beforeEach(async () => {
    const stamp = `${Date.now()}-${Math.random()}`;
    alice = await createTestUser(`policy-alice-${stamp}@test.com`);
    bob = await createTestUser(`policy-bob-${stamp}@test.com`);
    carol = await createTestUser(`policy-carol-${stamp}@test.com`);
  });

  const settings = (user: TestUser, body: Record<string, unknown>) =>
    apiFetch(baseUrl, "/user", { method: "PATCH", token: user.token, body });
  const start = (from: TestUser, ...to: TestUser[]) =>
    apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: from.token,
      body: { userGuids: to.map((user) => user.guid) },
    });
  const send = (from: TestUser, channelId: number) =>
    apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: from.token,
      body: { content: `hello ${Date.now()}` },
    });
  const shareServer = async (...users: TestUser[]) => {
    const { server } = await ServerService.create({ name: "shared", createdBy: users[0].id });
    for (const user of users.slice(1)) await addTestMember(server.id, user.id);
  };
  const refusedWith = async (result: Promise<{ res: any; json: any }>, code: string) => {
    const { res, json } = await result;
    assert.equal(res.status, 403, JSON.stringify(json));
    assert.equal(json.error.code, code);
  };

  describe("who can message me", () => {
    it("is friends by default, and friends always can", async () => {
      assert.equal((await apiFetch(baseUrl, "/user", { token: bob.token })).json.user.messagePolicy, "friends");
      await shareServer(alice, bob);
      await refusedWith(start(alice, bob), "messaging_not_allowed");

      await befriend(alice.id, bob.id);
      assert.equal((await start(alice, bob)).res.status, 200);
    });

    it("friends of friends: anyone with a friend in common", async () => {
      await settings(bob, { messagePolicy: "friends_of_friends" });
      await refusedWith(start(alice, bob), "messaging_not_allowed");
      await befriend(alice.id, carol.id);
      await befriend(carol.id, bob.id);
      assert.equal((await start(alice, bob)).res.status, 200);
    });

    it("people in a shared server", async () => {
      await settings(bob, { messagePolicy: "mutual_servers" });
      await refusedWith(start(alice, bob), "messaging_not_allowed");
      await shareServer(alice, bob);
      assert.equal((await start(alice, bob)).res.status, 200);
    });

    it("everyone, but never through a block", async () => {
      await settings(bob, { messagePolicy: "everyone" });
      assert.equal((await start(alice, bob)).res.status, 200);
      await database.Friendship.create({ initiatorId: bob.id, recipientId: alice.id, status: "BLOCKED" });
      await refusedWith(start(alice, bob), "messaging_blocked");
    });

    it("closes a one-to-one conversation to someone who no longer qualifies, removing nothing", async () => {
      await befriend(alice.id, bob.id);
      const channelId = (await start(alice, bob)).json.channel.id;
      assert.equal((await send(alice, channelId)).res.status, 200);

      await database.Friendship.destroy({ where: { initiatorId: alice.id, recipientId: bob.id } });
      await refusedWith(send(alice, channelId), "messaging_not_allowed");
      // bob's setting is about who reaches bob; alice still lets friends only, and bob is no longer one
      await refusedWith(send(bob, channelId), "messaging_not_allowed");

      const history = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: alice.token });
      assert.equal(history.res.status, 200);
      assert.equal(history.json.items.length, 1);
      // the list says why, so the composer can
      const listed = (await apiFetch(baseUrl, "/channel/private", { token: alice.token })).json.channels.find(
        (channel: any) => channel.id === channelId,
      );
      assert.equal(listed.messagingRefusal, "messaging_not_allowed");

      await settings(bob, { messagePolicy: "everyone" });
      assert.equal((await send(alice, channelId)).res.status, 200);
    });

    it("decides who may add you to a group, though a group is never silenced", async () => {
      await befriend(alice.id, bob.id);
      // carol lets friends only
      await refusedWith(start(alice, bob, carol), "messaging_not_allowed");

      await befriend(alice.id, carol.id);
      const group = await start(alice, bob, carol);
      assert.equal(group.res.status, 200);
      // bob and carol aren't friends, yet each can still say something in the group
      assert.equal((await send(bob, group.json.channel.id)).res.status, 200);

      const dave = await createTestUser(`policy-dave-${Date.now()}@test.com`);
      await refusedWith(
        apiFetch(baseUrl, `/channel/private/${group.json.channel.id}/members`, {
          method: "POST",
          token: alice.token,
          body: { userGuids: [dave.guid] },
        }),
        "messaging_not_allowed",
      );
    });

    it("tells a profile's viewer whether they may start a conversation", async () => {
      const canMessage = async () =>
        (await apiFetch(baseUrl, `/user/${bob.guid}/profile`, { token: alice.token })).json.profile.canMessage;
      assert.equal(await canMessage(), false);
      await settings(bob, { messagePolicy: "everyone" });
      assert.equal(await canMessage(), true);
    });

    it("refuses a choice that isn't one", async () => {
      const { res } = await settings(bob, { messagePolicy: "strangers" });
      assert.equal(res.status, 400);
    });
  });

  describe("friend requests", () => {
    const request = (from: TestUser, to: TestUser | string) =>
      apiFetch(baseUrl, "/friends/request", {
        method: "POST",
        token: from.token,
        body: { recipientGuid: typeof to === "string" ? to : to.guid },
      });

    it("follow the search setting, answered as if there were nobody", async () => {
      // the default: people who share a server
      const stranger = await request(alice, bob);
      assert.equal(stranger.res.status, 404);
      assert.equal(stranger.json.error.code, "user_not_found");

      await shareServer(alice, bob);
      assert.equal((await request(alice, bob)).res.status, 200);

      await settings(carol, { searchVisibility: "nobody" });
      await shareServer(alice, carol);
      assert.equal((await request(alice, carol)).res.status, 404);

      await settings(carol, { searchVisibility: "everyone" });
      assert.equal((await request(bob, carol)).res.status, 200);
    });

    it("name people by GUID only", async () => {
      await settings(bob, { searchVisibility: "everyone" });
      assert.equal((await request(alice, String(bob.id))).res.status, 404);
      const byId = await apiFetch(baseUrl, "/friends/request", {
        method: "POST",
        token: alice.token,
        body: { recipientId: bob.id },
      });
      assert.equal(byId.res.status, 404);
    });
  });
});
