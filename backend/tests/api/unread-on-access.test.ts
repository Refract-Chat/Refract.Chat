import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, befriend, joinServer } from "../helpers";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let alice: TestUser;
let bob: TestUser;

let serverId: number;
let generalId: number;
let roles: Record<string, { id: number; position: number }>;

/** timestamps are kept to the millisecond; keep steps from sharing one */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const invite = async (user: TestUser, token = owner.token, toServerId = serverId) => {
  const result = await joinServer(baseUrl, toServerId, token, user.token);
  await tick();
  return result;
};

const post = async (channelId: number, content: string, token = owner.token) => {
  const { res, json } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
    method: "POST",
    token,
    body: { content },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  await tick();
  return json.message;
};

const unread = async (user: TestUser) => {
  const { res, json } = await apiFetch(baseUrl, "/read", { token: user.token });
  assert.strictEqual(res.status, 200);
  return json;
};

const readState = async (user: TestUser, channelId: number) => {
  const { res, json } = await apiFetch(baseUrl, `/read/${channelId}`, { token: user.token });
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  return json.channelRead;
};

const setMemberRoles = async (user: TestUser, roleIds: number[]) => {
  const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user.guid}`, {
    method: "PUT",
    token: owner.token,
    body: { roleIds },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  await tick();
};

describe("unread counts start when a channel comes into view", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("unread-access-owner@test.com");
    alice = await createTestUser("unread-access-alice@test.com");
    bob = await createTestUser("unread-access-bob@test.com");

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "unread access server" },
    });
    serverId = serverJson.server.id;
    generalId = serverJson.channels.text.id;

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));

    await tick();
  });

  after(() => {
    httpServer.close();
  });

  it("a new member has nothing unread from before they joined, mentions included", async () => {
    await post(generalId, "said before alice existed here");
    await post(generalId, "@everyone before alice joined");

    await invite(alice);

    const summary = await unread(alice);
    assert.strictEqual(summary.unreadCounts[generalId], 0);
    assert.strictEqual(summary.serverUnreadCounts[serverId], 0);
    assert.strictEqual(summary.serverMentionCounts[serverId], 0);

    await post(generalId, "said after");
    const after = await unread(alice);
    assert.strictEqual(after.unreadCounts[generalId], 1);
    assert.strictEqual(after.serverUnreadCounts[serverId], 1);
  });

  it("someone who left and was added back is not shown what was said while they were away", async () => {
    await invite(alice);
    const first = await post(generalId, "alice reads this");
    await apiFetch(baseUrl, `/read/${generalId}`, {
      method: "POST",
      token: alice.token,
      body: { lastReadMessageId: first.id },
    });

    const { res: leaveRes } = await apiFetch(baseUrl, `/server/${serverId}/leave`, {
      method: "DELETE",
      token: alice.token,
    });
    assert.strictEqual(leaveRes.status, 200);
    await tick();

    await post(generalId, "while alice was gone");
    await post(generalId, "also while alice was gone");

    await invite(alice);

    const summary = await unread(alice);
    assert.strictEqual(summary.unreadCounts[generalId], 0);
    assert.strictEqual(summary.serverUnreadCounts[serverId], 0);

    // the channel's own badge agrees with the roll-up
    const state = await readState(alice, generalId);
    assert.strictEqual(state.unreadCount, 0);
  });

  it("a member given their first role sees nothing unread from while they could see nothing", async () => {
    await invite(alice);
    await setMemberRoles(alice, []);

    await post(generalId, "alice cannot see this yet");
    await post(generalId, "@everyone nor this");

    await setMemberRoles(alice, [roles.member.id]);

    const summary = await unread(alice);
    assert.strictEqual(summary.unreadCounts[generalId], 0);
    assert.strictEqual(summary.serverUnreadCounts[serverId], 0);
    assert.strictEqual(summary.serverMentionCounts[serverId], 0);
    assert.strictEqual((await readState(alice, generalId)).unreadCount, 0);

    await post(generalId, "now alice can");
    assert.strictEqual((await unread(alice)).unreadCounts[generalId], 1);
  });

  it("adding someone to a role's member list counts from the moment they were added", async () => {
    await invite(alice);
    await setMemberRoles(alice, []);
    await post(generalId, "before the role");

    const { res } = await apiFetch(baseUrl, `/role/${serverId}/${roles.member.id}/members`, {
      method: "PUT",
      token: owner.token,
      body: { userGuids: [alice.guid] },
    });
    assert.strictEqual(res.status, 200);
    await tick();

    assert.strictEqual((await unread(alice)).serverUnreadCounts[serverId], 0);
  });

  it("a private channel opened to a member's role starts empty for them, not with its history", async () => {
    await invite(alice);

    const { json: created } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "staff", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [roles.moderator.id] },
    });
    const staffId = created.channel.id;
    await tick();

    await post(staffId, "staff only");
    await post(staffId, "@everyone staff only");
    assert.strictEqual((await unread(alice)).unreadCounts[staffId], undefined);

    const { res } = await apiFetch(baseUrl, `/channel/server/${serverId}/${staffId}`, {
      method: "PATCH",
      token: owner.token,
      body: { accessRoleIds: [roles.moderator.id, roles.member.id] },
    });
    assert.strictEqual(res.status, 200);
    await tick();

    const summary = await unread(alice);
    assert.strictEqual(summary.unreadCounts[staffId], 0);
    assert.strictEqual(summary.mentionCounts[staffId], 0);

    await post(staffId, "welcome in");
    assert.strictEqual((await unread(alice)).unreadCounts[staffId], 1);
  });

  it("taking away the role that carried a deny reveals the channel from that moment", async () => {
    await invite(alice);

    // a role whose only purpose is keeping its holders out of general
    const { json: created } = await apiFetch(baseUrl, `/role/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "muzzled" },
    });
    const muzzledId = created.role.id;
    const { res: overrideRes } = await apiFetch(baseUrl, `/role/${serverId}/channel/${generalId}/role/${muzzledId}`, {
      method: "PATCH",
      token: owner.token,
      body: { deny: { view_channel: true } },
    });
    assert.strictEqual(overrideRes.status, 200);
    await setMemberRoles(alice, [roles.member.id, muzzledId]);
    assert.strictEqual((await unread(alice)).unreadCounts[generalId], undefined);

    await post(generalId, "hidden from alice");

    const { res } = await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}/${muzzledId}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.strictEqual(res.status, 200);
    await tick();

    assert.strictEqual((await unread(alice)).unreadCounts[generalId], 0);
  });

  it("a member who could already see a channel keeps their unread count through a role change", async () => {
    await invite(alice);
    await post(generalId, "alice has not read this");

    // giving alice another role changes nothing about general for her
    await setMemberRoles(alice, [roles.member.id, roles.guest.id]);

    assert.strictEqual((await unread(alice)).unreadCounts[generalId], 1);
  });
});

describe("servers a friend can be added to", () => {
  let otherServerId: number;

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("invitable-owner@test.com");
    alice = await createTestUser("invitable-alice@test.com");
    bob = await createTestUser("invitable-bob@test.com");

    const createServer = async (name: string) => {
      const { json } = await apiFetch(baseUrl, "/server", { method: "POST", token: owner.token, body: { name } });
      return json.server.id as number;
    };
    serverId = await createServer("first");
    otherServerId = await createServer("second");
    // invites, and so this list, are for friends
    await befriend(owner.id, alice.id);
    await befriend(bob.id, alice.id);

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));
  });

  after(() => {
    httpServer.close();
  });

  const invitable = async (user: TestUser, targetGuid: string) => {
    const { res, json } = await apiFetch(baseUrl, `/server/invitable/${targetGuid}`, { token: user.token });
    return { status: res.status, serverIds: json.serverIds as number[], banned: json.bannedServerIds as number[] };
  };

  it("lists the servers you could add them to, and leaves out ones they are already in", async () => {
    const before = await invitable(owner, alice.guid);
    assert.strictEqual(before.status, 200);
    assert.deepStrictEqual([...before.serverIds].sort(), [serverId, otherServerId].sort());

    await invite(alice);

    const after = await invitable(owner, alice.guid);
    assert.deepStrictEqual(after.serverIds, [otherServerId]);
    assert.deepStrictEqual(after.banned, []);
  });

  it("only lists servers where you may invite", async () => {
    await invite(bob);

    // members cannot invite by default; bob is in `first` only as a member
    assert.deepStrictEqual((await invitable(bob, alice.guid)).serverIds, []);

    await apiFetch(baseUrl, `/role/${serverId}/member/${bob.guid}`, {
      method: "PUT",
      token: owner.token,
      body: { roleIds: [roles.moderator.id] },
    });
    assert.deepStrictEqual((await invitable(bob, alice.guid)).serverIds, [serverId]);
  });

  it("lists a server they are banned from apart, and the invite is refused", async () => {
    await invite(alice);
    const { res: banRes } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
      method: "POST",
      token: owner.token,
      body: {},
    });
    assert.ok(banRes.status < 300, `ban failed with ${banRes.status}`);

    const result = await invitable(owner, alice.guid);
    assert.deepStrictEqual(result.serverIds, [otherServerId]);
    assert.deepStrictEqual(result.banned, [serverId]);

    const { res } = await invite(alice);
    assert.strictEqual(res.status, 403);
  });

  it("answers an empty list for yourself, 404 for someone who does not exist, and refuses anyone not a friend", async () => {
    const self = await invitable(owner, owner.guid);
    assert.strictEqual(self.status, 200);
    assert.deepStrictEqual(self.serverIds, []);

    assert.strictEqual((await invitable(owner, "user:test.local:nobody")).status, 404);
    assert.strictEqual((await invitable(owner, String(alice.id))).status, 404, "a local id names nobody");
    assert.strictEqual((await invitable(owner, bob.guid)).status, 403);
  });
});
