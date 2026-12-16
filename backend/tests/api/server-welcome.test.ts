import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import database from "../../models";
import MessageService from "../../src/services/message";
import ChannelService from "../../src/services/channel";
import ServerMemberService from "../../src/services/serverMember";
import { apiFetch, createTestServer, createTestUser, setTestConfig, joinServer, befriend } from "../helpers";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;

describe("server welcome messages", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let owner: TestUser;
  let alice: TestUser;
  let bob: TestUser;
  let serverId: number;
  let channelId: number;
  let voiceId: number;
  const api = (path: string, user: TestUser, method = "GET", body?: unknown) =>
    apiFetch(baseUrl, path, { token: user.token, method, body });
  const welcomes = () => database.Message.findAll({ where: { channelId, systemType: "member_joined" } });
  const configure = async (welcomeChannelId: number | null = channelId) => {
    const { res, json } = await api(`/server/${serverId}`, owner, "PATCH", { welcomeChannelId });
    assert.equal(res.status, 200, JSON.stringify(json));
  };
  const add = (user: TestUser) => joinServer(baseUrl, serverId, owner.token, user.token);

  before(async () => ({ httpServer, baseUrl } = await createTestServer()));
  beforeEach(async () => {
    owner = await createTestUser("welcome-owner@test.com");
    alice = await createTestUser("welcome-alice@test.com");
    bob = await createTestUser("welcome-bob@test.com");
    const created = await api("/server", owner, "POST", { name: "Welcoming" });
    assert.equal(created.res.status, 200, JSON.stringify(created.json));
    serverId = created.json.server.id;
    channelId = created.json.channels.text.id;
    voiceId = created.json.channels.voice.id;
  });
  after(() => httpServer.close());

  it("posts one server event for an instant invite, with mention/unread state and no fake author", async () => {
    await configure();
    const joined = await add(alice);
    assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
    const [row] = await welcomes();
    assert.ok(row);
    assert.equal(row.createdBy, null);
    assert.equal(row.content, `Welcome <@user:${alice.id}> to the server!`);
    assert.deepEqual(row.mentionDirectUserIds, [alice.id]);
    const messages = await api(`/message/channel/${channelId}`, alice);
    const welcome = messages.json.items.find((message: any) => message.id === row.id);
    assert.equal(welcome.systemType, "member_joined");
    assert.equal(welcome.author, null);
    const unread = await api("/read", alice);
    assert.equal(unread.json.serverUnreadCounts[serverId], 1);
    assert.equal(unread.json.serverMentionCounts[serverId], 1);

    const repeat = await add(alice);
    assert.equal(repeat.json.alreadyMember, true);
    assert.equal((await welcomes()).length, 1);
  });

  it("welcomes an invite-link join once, without counting an already-member retry", async () => {
    await configure();
    const link = await api(`/server/${serverId}/invite-links`, owner, "POST", {});
    const path = `/server/invite-links/${link.json.link.code}/join`;
    const joined = await api(path, alice, "POST", {});
    assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
    assert.equal((await welcomes()).length, 1);
    assert.equal((await api(path, alice, "POST", {})).json.alreadyMember, true);
    assert.equal((await welcomes()).length, 1);
  });

  it("waits for a DM invite to be accepted before welcoming the new member", async () => {
    await configure();
    await befriend(owner.id, alice.id);
    const sent = await api(`/server/${serverId}/invites`, owner, "POST", { userGuid: alice.guid });
    assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
    assert.equal((await welcomes()).length, 0);
    const accept = `/server/invites/${sent.json.message.invite.id}/accept`;
    assert.equal((await api(accept, alice, "POST", {})).res.status, 200);
    assert.equal((await welcomes()).length, 1);
    const retried = await api(accept, alice, "POST", {});
    assert.equal(retried.res.status, 200, JSON.stringify(retried.json));
    assert.equal(retried.json.serverId, serverId);
    assert.equal(retried.json.invite.status, "accepted");
    assert.equal(await database.ServerMember.count({ where: { serverId, userId: alice.id } }), 1);
    assert.equal((await welcomes()).length, 1);
  });

  it("stays silent while disabled, and welcomes a genuine rejoin", async () => {
    await add(alice);
    assert.equal((await welcomes()).length, 0);
    await configure();
    await ServerMemberService.removeMember(serverId, alice.id);
    await add(alice);
    assert.equal((await welcomes()).length, 1);
    await configure(null);
    await add(bob);
    assert.equal((await welcomes()).length, 1);
  });

  it("welcomes accounts added through default-server registration", async () => {
    await configure();
    await setTestConfig({ "servers.joinDefault": true, "servers.defaultServerId": serverId });
    const newcomer = await createTestUser("welcome-default-server@test.com");
    assert.ok(await ServerMemberService.checkMembership(serverId, newcomer.id));
    const [welcome] = await welcomes();
    assert.equal(welcome.content, `Welcome <@user:${newcomer.id}> to the server!`);
  });

  it("ignores stale, malformed, voice and foreign-channel configuration when joining", async () => {
    const other = await api("/server", owner, "POST", { name: "Elsewhere" });
    const configs = [
      "broken json",
      JSON.stringify({ welcomeChannelId: voiceId }),
      JSON.stringify({ welcomeChannelId: other.json.channels.text.id }),
      JSON.stringify({ welcomeChannelId: 999999 }),
    ];
    for (const config of configs) {
      await database.Server.update({ config }, { where: { id: serverId } });
      await ServerMemberService.addMember(serverId, alice.id);
      await ServerMemberService.removeMember(serverId, alice.id);
    }
    assert.equal((await database.Message.findAll()).length, 0);
  });

  it("keeps a completed membership when welcome persistence fails", async () => {
    await configure();
    const create = MessageService.createServerEvent;
    MessageService.createServerEvent = async () => {
      throw new Error("welcome storage unavailable");
    };
    try {
      const joined = await add(alice);
      assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
      assert.ok(await ServerMemberService.checkMembership(serverId, alice.id));
    } finally {
      MessageService.createServerEvent = create;
    }
    assert.equal((await welcomes()).length, 0);
  });

  it("does not expose a private welcome channel or its mentions to a member without access", async () => {
    await database.Channel.update({ isPrivate: true }, { where: { id: channelId } });
    await configure();
    assert.equal((await add(alice)).res.status, 200);
    const [welcome] = await welcomes();
    assert.deepEqual(welcome.mentionUserIds, []);
    assert.equal((await api(`/message/channel/${channelId}`, alice)).res.status, 403);
    const unread = await api("/read", alice);
    assert.equal(unread.json.unreadCounts[channelId], undefined);
    assert.equal(unread.json.serverMentionCounts[serverId] ?? 0, 0);
  });

  it("creates one membership and one welcome when invitations arrive concurrently", async () => {
    await configure();
    const results = await Promise.all([add(alice), add(alice)]);
    assert.deepEqual(results.map((result) => result.json.alreadyMember).sort(), [false, true]);
    assert.equal(await database.ServerMember.count({ where: { serverId, userId: alice.id } }), 1);
    assert.equal((await welcomes()).length, 1);
  });

  for (const group of [false, true]) {
    it(`keeps server events out of ${group ? "group chats" : "DMs"} while allowing ordinary messages`, async () => {
      await befriend(owner.id, alice.id);
      const privateChannel = await ChannelService.createPrivateChannel(
        group ? [owner.id, alice.id, bob.id] : [owner.id, alice.id],
      );
      await assert.rejects(
        () =>
          MessageService.createServerEvent({
            channelId: privateChannel.id,
            systemType: "member_joined",
            content: "Welcome!",
          }),
        /server events require a local server text channel/,
      );
      // Even a stale setting pointing at a private conversation cannot greet a server join there.
      await database.Server.update(
        { config: JSON.stringify({ welcomeChannelId: privateChannel.id }) },
        {
          where: { id: serverId },
        },
      );
      assert.equal((await add(alice)).res.status, 200);
      assert.equal(await database.Message.count(), 0);

      const sent = await api(`/message/channel/${privateChannel.id}`, owner, "POST", {
        content: "Hello from a user",
        systemType: "member_joined",
        createdBy: null,
      });
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
      assert.equal(sent.json.message.systemType, null);
      assert.equal(sent.json.message.createdBy, owner.id);
      assert.equal(await database.Message.count({ where: { channelId: privateChannel.id } }), 1);
    });
  }

  it("requires a user author on the normal message creation path", async () => {
    await assert.rejects(
      () =>
        MessageService.create({
          channelId,
          createdBy: null,
          systemType: "member_joined",
          content: "Welcome!",
        } as any),
      /new messages require a user author/,
    );
    assert.equal(await database.Message.count(), 0);
  });

  it("rejects server events in voice or missing channels", async () => {
    for (const target of [voiceId, 999999]) {
      await assert.rejects(
        () => MessageService.createServerEvent({ channelId: target, systemType: "member_joined", content: "Welcome!" }),
        /server events require a local server text channel/,
      );
    }
    assert.equal(await database.Message.count(), 0);
  });

  it("prevents editing or spoofing a server event while allowing moderators to delete it", async () => {
    await configure();
    await add(alice);
    const [welcome] = await welcomes();
    const path = `/message/channel/${channelId}/${welcome.id}`;
    const edited = await api(path, owner, "PATCH", { content: "changed" });
    assert.equal(edited.res.status, 403, JSON.stringify(edited.json));
    const forged = await api(`/message/channel/${channelId}`, alice, "POST", {
      content: "fake event",
      systemType: "member_joined",
      createdBy: null,
    });
    assert.equal(forged.res.status, 200, JSON.stringify(forged.json));
    assert.equal(forged.json.message.createdBy, alice.id);
    assert.equal(forged.json.message.systemType, null);
    assert.equal((await api(path, alice, "DELETE")).res.status, 403);
    assert.equal((await api(path, owner, "DELETE")).res.status, 200);
    assert.equal((await welcomes()).length, 0);
  });
});
