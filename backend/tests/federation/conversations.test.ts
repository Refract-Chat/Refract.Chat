import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import { IFederatedPrivateChannelSnapshot } from "@refract-chat/sdk";

import database from "../../models";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { FakeInstance, captureFederation, enableFederation, resetFederationStubs } from "./fixtures";
import FederationShadows from "../../src/federation/shadows";
import { FederationRequestError } from "../../src/federation/client";
import redisStorage from "../../src/redis/redis";

let httpServer: http.Server;
let baseUrl: string;
let origin: string;
let remote: FakeInstance;
let alice: { id: number; guid: string; username: string; token: string };
let aliceGuid: string;

const aliceUser = () => ({
  guid: aliceGuid,
  username: alice.username,
  displayName: null,
  avatarShape: null,
  avatar: null,
  statusMessage: null,
  updatedAt: new Date().toISOString(),
});

/** Make alice and someone on remote.example friends, as if they had asked and accepted. */
async function befriend(user: ReturnType<FakeInstance["user"]>) {
  captureFederation();
  await remote.deliver(
    origin,
    remote.activity(
      "friend.requested",
      { from: user, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
      user.guid,
    ),
  );
  const pending = await database.Friendship.findOne({ where: { recipientId: alice.id, status: "PENDING" } });
  await apiFetch(baseUrl, `/friends/${pending.id}/accept`, { method: "PATCH", token: alice.token });
  return (await database.User.findOne({ where: { guid: user.guid } })).id as number;
}

describe("federation: DMs and group chats", () => {
  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-dm-${Date.now()}@test.com`);
    // befriend() asks from elsewhere, which reaches only someone it can find
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: alice.id } });
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });

  afterEach(resetFederationStubs);

  after(() => {
    httpServer.close();
  });

  describe("who can message whom, decided by each person's own instance", () => {
    const refusal = () =>
      new FederationRequestError(
        "remote.example",
        403,
        "messaging_not_allowed",
        "They only take messages from friends.",
        false,
      );

    it("passes their instance's refusal to whoever starts the conversation, and to whoever sends in one", async () => {
      const erin = remote.user("erin");
      await FederationShadows.upsertUser(remote.row, erin);
      captureFederation((domain, method, path, options) => {
        assert.equal(`${method} ${path}`, `GET /users/${encodeURIComponent(erin.guid)}?message=1`);
        assert.equal(options.actor, aliceGuid);
        throw refusal();
      });
      const started = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [erin.guid] },
      });
      assert.equal(started.res.status, 403);
      assert.equal(started.json.error.code, "messaging_not_allowed");

      // a conversation of ours that they could be messaged in until now
      const bob = remote.user("bob");
      await befriend(bob);
      captureFederation();
      const created = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [bob.guid] },
      });
      assert.equal(created.res.status, 200, JSON.stringify(created.json));
      await redisStorage.federation.releaseThrottle(`deliverable:remote.example:message:${aliceGuid}:${bob.guid}`);
      captureFederation(() => {
        throw refusal();
      });
      const sent = await apiFetch(baseUrl, `/message/channel/${created.json.channel.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: "still there?" },
      });
      assert.equal(sent.res.status, 403);
      assert.equal(sent.json.error.code, "messaging_not_allowed");
    });

    it("answers another instance's check with the same rule as for someone here", async () => {
      const ask = (actor: string) =>
        remote.send(origin, "GET", `/users/${encodeURIComponent(aliceGuid)}?message=1`, undefined, { actor });
      const dave = remote.user("dave");
      await FederationShadows.upsertUser(remote.row, dave);
      const refused = await ask(dave.guid);
      assert.equal(refused.res.status, 403);
      assert.equal(refused.json.error.code, "messaging_not_allowed");

      const bob = remote.user("bob");
      await befriend(bob);
      assert.equal((await ask(bob.guid)).res.status, 200);
    });
  });

  describe("one we start", () => {
    it("is sent to the other person's instance, with every message in it", async () => {
      const bob = remote.user("bob");
      const bobId = await befriend(bob);
      const { delivered } = captureFederation();

      const created = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [bob.guid] },
      });
      assert.equal(created.res.status, 200, JSON.stringify(created.json));
      const channel = created.json.channel;
      const snapshot = delivered.find((entry) => entry.activity.type === "channel.snapshot");
      assert.equal(snapshot?.domain, "remote.example");
      const sent: IFederatedPrivateChannelSnapshot = (snapshot!.activity.payload as any).snapshot;
      assert.equal(sent.channel.guid, channel.guid);
      assert.deepEqual(new Set(sent.members.map((member) => member.userGuid)), new Set([aliceGuid, bob.guid]));

      await apiFetch(baseUrl, `/message/channel/${channel.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hi" },
      });
      assert.ok(delivered.some((entry) => entry.activity.type === "message.created"));

      // bob writes back through his instance
      const reply = await remote.send(
        origin,
        "POST",
        `/channels/${encodeURIComponent(channel.guid)}/messages`,
        { guid: remote.guid("message"), content: "hey" },
        { actor: bob.guid },
      );
      assert.equal(reply.res.status, 200, JSON.stringify(reply.json));
      const messages = await apiFetch(baseUrl, `/message/channel/${channel.id}`, { token: alice.token });
      assert.deepEqual(
        messages.json.items.map((message: any) => message.content),
        ["hey", "hi"],
      );

      // and starting it again finds the same conversation
      const again = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [bob.guid] },
      });
      assert.equal(again.json.channel.id, channel.id);
    });

    it("lets someone from elsewhere leave, and tells their instance", async () => {
      const bob = remote.user("bob");
      const carol = remote.user("carol");
      const bobId = await befriend(bob);
      const carolId = await befriend(carol);
      const group = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [bob.guid, carol.guid] },
      });
      const { delivered } = captureFederation();

      const left = await remote.send(
        origin,
        "POST",
        `/channels/${encodeURIComponent(group.json.channel.guid)}/leave`,
        undefined,
        { actor: bob.guid },
      );
      assert.equal(left.res.status, 200);
      const removed = delivered.find((entry) => entry.activity.type === "channel.removed");
      assert.deepEqual((removed!.activity.payload as any).userGuids, [bob.guid]);
      // carol is still in it, so her instance gets the new member list
      assert.ok(delivered.some((entry) => entry.activity.type === "channel.snapshot"));

      await apiFetch(baseUrl, `/channel/private/${group.json.channel.id}/members/${alice.guid}`, {
        method: "DELETE",
        token: alice.token,
      });
      const leavePath = `/channels/${encodeURIComponent(group.json.channel.guid)}/leave`;
      const last = await remote.send(origin, "POST", leavePath, undefined, { actor: carol.guid });
      assert.equal(last.res.status, 409);
      assert.equal(last.json.error.code, "last_channel_member");
      assert.ok(await database.Channel.findByPk(group.json.channel.id));
      const confirmed = await remote.send(origin, "POST", leavePath, { deleteIfLast: true }, { actor: carol.guid });
      assert.equal(confirmed.res.status, 200, JSON.stringify(confirmed.json));
      assert.equal(await database.Channel.findByPk(group.json.channel.id), null);
    });

    it("takes out people elsewhere whose own instance won't have them in it", async () => {
      const bob = remote.user("bob");
      const carol = remote.user("carol");
      const bobId = await befriend(bob);
      const carolId = await befriend(carol);
      const { delivered } = captureFederation();
      const created = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [bob.guid, carol.guid] },
      });
      const channel = created.json.channel;
      delivered.length = 0;

      // only the sender's own people, and only from a conversation of ours
      const other = await new FakeInstance("other.example").register();
      await other.deliver(
        origin,
        other.activity("channel.members.declined", { channelGuid: channel.guid, userGuids: [bob.guid] }),
      );
      assert.equal(await database.ChannelMember.count({ where: { channelId: channel.id, userId: bobId } }), 1);

      await remote.deliver(
        origin,
        remote.activity("channel.members.declined", { channelGuid: channel.guid, userGuids: [bob.guid] }),
      );
      assert.equal(await database.ChannelMember.count({ where: { channelId: channel.id, userId: bobId } }), 0);
      assert.ok(delivered.some((entry) => entry.activity.type === "channel.removed"));

      const sent = await apiFetch(baseUrl, `/message/channel/${channel.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: "A conversation whose remote members declined" },
      });
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
      const left = await apiFetch(baseUrl, `/channel/private/${channel.id}/members/${alice.guid}`, {
        method: "DELETE",
        token: alice.token,
      });
      assert.equal(left.res.status, 200);

      // A delayed refusal from the remaining member uses the normal final
      // departure cleanup; repeated refusals also acknowledge an absent member.
      for (let attempt = 0; attempt < 2; attempt++) {
        const declined = await remote.deliver(
          origin,
          remote.activity("channel.members.declined", {
            channelGuid: channel.guid,
            userGuids: [bob.guid, carol.guid],
          }),
        );
        assert.equal(declined.res.status, 202, JSON.stringify(declined.json));
        assert.equal(await database.Channel.findByPk(channel.id), null);
        assert.equal(await database.Message.findByPk(sent.json.message.id), null);
      }
    });

    it("only lets people elsewhere bring in our users who are their friends", async () => {
      const bob = remote.user("bob");
      const bobId = await befriend(bob);
      const dave = await createTestUser(`fed-dm-dave-${Date.now()}@test.com`);
      const daveGuid = (await database.User.findByPk(dave.id)).guid;
      const group = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: alice.token,
        body: { userGuids: [bob.guid] },
      });

      const refused = await remote.send(
        origin,
        "POST",
        `/channels/${encodeURIComponent(group.json.channel.guid)}/members`,
        { userGuids: [daveGuid] },
        { actor: bob.guid },
      );
      assert.equal(refused.res.status, 403);

      // someone else from bob's instance he vouches for is fine
      const erin = remote.user("erin");
      captureFederation(() => ({ success: true, user: erin }));
      const added = await remote.send(
        origin,
        "POST",
        `/channels/${encodeURIComponent(group.json.channel.guid)}/members`,
        { userGuids: [erin.guid] },
        { actor: bob.guid },
      );
      assert.equal(added.res.status, 200, JSON.stringify(added.json));
      assert.equal(added.json.snapshot.members.length, 3);
    });
  });

  describe("one started elsewhere", () => {
    let carol: ReturnType<FakeInstance["user"]>;
    let snapshot: IFederatedPrivateChannelSnapshot;

    beforeEach(() => {
      carol = remote.user("carol");
      snapshot = {
        version: Date.now(),
        channel: {
          guid: `channel:remote.example:${randomUUID()}`,
          serverGuid: null,
          categoryGuid: null,
          type: "PRIVATE",
          name: null,
          description: null,
          position: 0,
          isPrivate: false,
          slowModeSeconds: 0,
          userLimit: 0,
          syncedWithCategory: false,
          createdByGuid: carol.guid,
          overrides: [],
          createdAt: new Date().toISOString(),
        },
        members: [
          { userGuid: carol.guid, role: "ADMIN" },
          { userGuid: aliceGuid, role: "MEMBER" },
        ],
        users: [carol, aliceUser()],
      };
    });

    it("is kept as a copy, and our messages go there", async () => {
      // alice takes direct messages only from friends
      await befriend(carol);
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot }));
      const list = await apiFetch(baseUrl, "/channel/private", { token: alice.token });
      const copy = list.json.channels.find((channel: any) => channel.guid === snapshot.channel.guid);
      assert.equal(copy.instance, "remote.example");

      const { requests } = captureFederation((domain, method, path, options) => {
        const now = new Date().toISOString();
        return {
          success: true,
          message: {
            // stored under the name we gave it
            guid: options.body.guid,
            channelGuid: snapshot.channel.guid,
            authorGuid: aliceGuid,
            content: options.body.content,
            replyToGuid: null,
            isEdited: false,
            isUrgent: false,
            mentionEveryone: false,
            mentionUserGuids: [],
            mentionDirectUserGuids: [],
            mentionRoleUserGuids: [],
            hiddenReason: null,
            attachments: [],
            createdAt: now,
            updatedAt: now,
          },
        };
      });
      const sent = await apiFetch(baseUrl, `/message/channel/${copy.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hi carol" },
      });
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
      assert.equal(requests[0].path, `/channels/${encodeURIComponent(snapshot.channel.guid)}/messages`);
    });

    it("is left there, and forgotten here", async () => {
      await befriend(carol);
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot }));
      const copy = await database.Channel.findOne({ where: { guid: snapshot.channel.guid } });
      const { requests } = captureFederation(() => ({ success: true }));
      const left = await apiFetch(baseUrl, `/channel/private/${copy.id}/members/${alice.guid}`, {
        method: "DELETE",
        token: alice.token,
        body: { deleteIfLast: true },
      });
      assert.equal(left.res.status, 200, JSON.stringify(left.json));
      assert.equal(requests[0].path, `/channels/${encodeURIComponent(snapshot.channel.guid)}/leave`);
      assert.deepEqual(requests[0].options.body, { deleteIfLast: true });
      assert.equal(await database.Channel.count({ where: { id: copy.id } }), 0);
    });

    it("only puts our users in a group with a friend of theirs in it, and never past a block", async () => {
      const dave = remote.user("dave");
      const group = {
        ...snapshot,
        members: [...snapshot.members, { userGuid: dave.guid, role: "MEMBER" }],
        users: [...snapshot.users, dave],
      };
      // carol and dave are strangers to alice
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: group }));
      assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 0);

      // once carol is her friend, the group may include her
      await befriend(carol);
      await remote.deliver(
        origin,
        remote.activity("channel.snapshot", { snapshot: { ...group, version: group.version + 1 } }),
      );
      assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 1);

      // a DM with someone she blocked is never held
      const eve = remote.user("eve");
      await befriend(eve);
      await apiFetch(baseUrl, "/friends/block", {
        method: "POST",
        token: alice.token,
        body: { blockedGuid: eve.guid },
      });
      const dm = {
        ...snapshot,
        channel: { ...snapshot.channel, guid: `channel:remote.example:${randomUUID()}`, createdByGuid: eve.guid },
        members: [
          { userGuid: eve.guid, role: "ADMIN" },
          { userGuid: aliceGuid, role: "MEMBER" },
        ],
        users: [eve, aliceUser()],
      };
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: dm }));
      assert.equal(await database.Channel.count({ where: { guid: dm.channel.guid } }), 0);
    });

    it("tells its owner when it puts one of ours in a group they won't be put in", async () => {
      const dave = remote.user("dave");
      const { delivered } = captureFederation();
      const group = {
        ...snapshot,
        members: [...snapshot.members, { userGuid: dave.guid, role: "MEMBER" }],
        users: [...snapshot.users, dave],
      };
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: group }));
      const declined = delivered.find((entry) => entry.activity.type === "channel.members.declined");
      assert.equal(declined?.domain, "remote.example");
      assert.deepEqual((declined!.activity.payload as any).userGuids, [aliceGuid]);
      assert.equal((declined!.activity.payload as any).channelGuid, snapshot.channel.guid);
    });

    describe("started at the same time as ours with the same people", () => {
      let carolId: number;
      let ours: any;
      let delivered: ReturnType<typeof captureFederation>["delivered"];

      beforeEach(async () => {
        carolId = await befriend(carol);
        ({ delivered } = captureFederation());
        const created = await apiFetch(baseUrl, "/channel/private", {
          method: "POST",
          token: alice.token,
          body: { userGuids: [carol.guid] },
        });
        ours = await database.Channel.findOne({ where: { guid: created.json.channel.guid } });
        delivered.length = 0;
      });

      const theirsAt = (offsetMs: number) => ({
        ...snapshot,
        channel: {
          ...snapshot.channel,
          createdAt: new Date(new Date(ours.createdAt).getTime() + offsetMs).toISOString(),
        },
      });

      it("keeps ours when it is older, and sends it to them so they let go of theirs", async () => {
        await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: theirsAt(1000) }));
        assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 0);
        assert.equal(await database.Channel.count({ where: { id: ours.id } }), 1);
        const sent = delivered.find((entry) => entry.activity.type === "channel.snapshot");
        assert.equal(sent?.domain, "remote.example");
        assert.equal((sent!.activity.payload as any).snapshot.channel.guid, ours.guid);
      });

      it("lets go of ours when theirs is older, telling everyone in ours", async () => {
        await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: theirsAt(-1000) }));
        assert.equal(await database.Channel.count({ where: { id: ours.id } }), 0);
        assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 1);
        const removed = delivered.find((entry) => entry.activity.type === "channel.removed");
        assert.deepEqual(removed!.activity.payload as any, { channelGuid: ours.guid, userGuids: null });
        // and starting it again finds theirs
        const again = await apiFetch(baseUrl, "/channel/private", {
          method: "POST",
          token: alice.token,
          body: { userGuids: [carol.guid] },
        });
        assert.equal(again.json.channel.guid, snapshot.channel.guid);
      });

      it("keeps neither when both were started at the very same moment", async () => {
        await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: theirsAt(0) }));
        assert.equal(await database.Channel.count({ where: { id: ours.id } }), 0);
        assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 0);
      });
    });

    it("isn't held when none of ours are in it, or when its sender didn't start it", async () => {
      const elsewhere = { ...snapshot, members: [snapshot.members[0]], users: [carol] };
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: elsewhere }));
      assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 0);

      const other = await new FakeInstance("other.example").register();
      await other.deliver(origin, other.activity("channel.snapshot", { snapshot }));
      assert.equal(await database.Channel.count({ where: { guid: snapshot.channel.guid } }), 0);
    });
  });
});
