import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import PermissionService from "../../src/services/permission";
import { deserializePermissions, hasChannelPermission } from "@refract-chat/sdk";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let alice: TestUser; // joins as a member
let bob: TestUser; // joins as a member

let serverId: number;
let generalId: number;
let voiceId: number;
let roles: Record<string, { id: number; position: number }>;

const invite = (user: TestUser) => joinServer(baseUrl, serverId, owner.token, user.token);

const assignRole = (user: TestUser, roleId: number, token = owner.token) =>
  apiFetch(baseUrl, `/role/${serverId}/member/${user.guid}`, { method: "POST", token, body: { roleId } });

const listChannels = async (user: TestUser) => {
  const { res, json } = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: user.token });
  assert.strictEqual(res.status, 200);
  return json.channels as any[];
};

const createChannel = async (body: Record<string, unknown>, token = owner.token) =>
  apiFetch(baseUrl, `/channel/server/${serverId}`, { method: "POST", token, body });

describe("roles and private channels", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("roles-owner@test.com");
    alice = await createTestUser("roles-alice@test.com");
    bob = await createTestUser("roles-bob@test.com");

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "roles server" },
    });
    serverId = serverJson.server.id;
    generalId = serverJson.channels.text.id;
    voiceId = serverJson.channels.voice.id;

    await invite(alice);
    await invite(bob);

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));
  });

  after(() => {
    httpServer.close();
  });

  describe("standard roles", () => {
    it("every new server starts with owner, admin, moderator, member and guest, in that order", async () => {
      const { json } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
      assert.deepStrictEqual(
        json.roles.map((role: any) => [role.systemKey, role.position]),
        [
          ["owner", 0],
          ["admin", 1],
          ["moderator", 2],
          ["member", 3],
          ["guest", 4],
        ],
      );
    });

    it("gives the creator the owner role and new members the member role", async () => {
      const { json: ownerRoles } = await apiFetch(baseUrl, `/role/${serverId}/member/${owner.guid}`, {
        token: owner.token,
      });
      assert.deepStrictEqual(
        ownerRoles.roles.map((role: any) => role.systemKey),
        ["owner"],
      );

      const { json: aliceRoles } = await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
        token: owner.token,
      });
      assert.deepStrictEqual(
        aliceRoles.roles.map((role: any) => role.systemKey),
        ["member"],
      );
    });

    it("members cannot use @everyone by default, moderators can", async () => {
      const memberPerms = await PermissionService.getUserChannelPermissions(generalId, alice.id);
      assert.ok(hasChannelPermission(memberPerms, "send_messages"));
      assert.ok(hasChannelPermission(memberPerms, "use_slash_commands"));
      assert.ok(!hasChannelPermission(memberPerms, "mention_everyone"));

      await assignRole(bob, roles.moderator.id);
      const modPerms = await PermissionService.getUserChannelPermissions(generalId, bob.id);
      assert.ok(hasChannelPermission(modPerms, "mention_everyone"));
      assert.ok(hasChannelPermission(modPerms, "manage_messages"));
    });

    it("a guest can look and listen but not post or speak", async () => {
      await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
        method: "PUT",
        token: owner.token,
        body: { roleIds: [roles.guest.id] },
      });

      const { res } = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hello?" },
      });
      assert.strictEqual(res.status, 403);

      const perms = await PermissionService.getUserChannelPermissions(voiceId, alice.id);
      assert.ok(hasChannelPermission(perms, "view_channel"));
      assert.ok(hasChannelPermission(perms, "connect"));
      assert.ok(!hasChannelPermission(perms, "speak"));
    });
  });

  describe("private channels", () => {
    let privateId: number;

    beforeEach(async () => {
      const { res, json } = await createChannel({
        name: "staff",
        type: "SERVER_TEXT",
        isPrivate: true,
        accessRoleIds: [roles.moderator.id],
      });
      assert.strictEqual(res.status, 200);
      privateId = json.channel.id;
      assert.strictEqual(json.channel.isPrivate, true);
      assert.deepStrictEqual(json.channel.accessRoleIds, [roles.moderator.id]);
    });

    it("is hidden from members whose roles are not on its access list", async () => {
      const aliceChannels = await listChannels(alice);
      assert.ok(!aliceChannels.some((channel) => channel.id === privateId));
      assert.ok(aliceChannels.some((channel) => channel.id === generalId));

      const { res: readRes } = await apiFetch(baseUrl, `/message/channel/${privateId}`, { token: alice.token });
      assert.strictEqual(readRes.status, 403);

      const { res: sendRes } = await apiFetch(baseUrl, `/message/channel/${privateId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "let me in" },
      });
      assert.strictEqual(sendRes.status, 403);
    });

    it("is visible to roles on the access list, with their permissions attached", async () => {
      await assignRole(bob, roles.moderator.id);

      const bobChannels = await listChannels(bob);
      const staff = bobChannels.find((channel) => channel.id === privateId);
      assert.ok(staff, "moderator should see the private channel");
      const mask = deserializePermissions(staff.permissions);
      assert.ok(hasChannelPermission(mask, "view_channel"));
      assert.ok(hasChannelPermission(mask, "manage_messages"));
    });

    it("is always visible to the owner and to admins", async () => {
      assert.ok((await listChannels(owner)).some((channel) => channel.id === privateId));

      await assignRole(alice, roles.admin.id);
      assert.ok((await listChannels(alice)).some((channel) => channel.id === privateId));
    });

    it("opens up when a role is added to the access list, and closes again when it is taken off", async () => {
      const add = await apiFetch(baseUrl, `/channel/server/${serverId}/${privateId}`, {
        method: "PATCH",
        token: owner.token,
        body: { accessRoleIds: [roles.moderator.id, roles.member.id] },
      });
      assert.strictEqual(add.res.status, 200);
      assert.ok((await listChannels(alice)).some((channel) => channel.id === privateId));

      await apiFetch(baseUrl, `/channel/server/${serverId}/${privateId}`, {
        method: "PATCH",
        token: owner.token,
        body: { accessRoleIds: [roles.moderator.id] },
      });
      assert.ok(!(await listChannels(alice)).some((channel) => channel.id === privateId));
    });

    it("making a channel public again shows it to every role that can view channels", async () => {
      await apiFetch(baseUrl, `/channel/server/${serverId}/${privateId}`, {
        method: "PATCH",
        token: owner.token,
        body: { isPrivate: false },
      });
      assert.ok((await listChannels(alice)).some((channel) => channel.id === privateId));
    });

    it("does not count its messages as unread for members who cannot see it", async () => {
      await apiFetch(baseUrl, `/message/channel/${privateId}`, {
        method: "POST",
        token: owner.token,
        body: { content: "staff only" },
      });

      const { json } = await apiFetch(baseUrl, `/read?serverId=${serverId}`, { token: alice.token });
      assert.strictEqual(json.unreadCounts[privateId], undefined);
    });

    it("keeps its events away from members who cannot see it", async () => {
      await assignRole(bob, roles.moderator.id);
      const channel = { id: privateId, serverId, type: "SERVER_TEXT", isPrivate: true };
      const recipients = await PermissionService.filterUsersWhoCanView(channel, [owner.id, alice.id, bob.id]);
      assert.deepStrictEqual(recipients.sort(), [owner.id, bob.id].sort());
    });

    it("mentions do not reach members who cannot see it", async () => {
      await assignRole(bob, roles.moderator.id);
      const { json } = await apiFetch(baseUrl, `/message/channel/${privateId}`, {
        method: "POST",
        token: owner.token,
        body: { content: `hey <@user:${alice.id}> and <@user:${bob.id}>` },
      });
      assert.deepStrictEqual(json.message.mentionUserIds, [bob.id]);
    });

    it("is treated as missing when someone who cannot see it tries to edit or delete it", async () => {
      // alice can edit channels, but is not on the access list
      const { json: roleJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "channel editor", permissions: { update_channels: true, delete_channels: true } },
      });
      await assignRole(alice, roleJson.role.id);

      const edit = await apiFetch(baseUrl, `/channel/server/${serverId}/${privateId}`, {
        method: "PATCH",
        token: alice.token,
        body: { name: "renamed" },
      });
      assert.strictEqual(edit.res.status, 404);

      const remove = await apiFetch(baseUrl, `/channel/server/${serverId}/${privateId}`, {
        method: "DELETE",
        token: alice.token,
      });
      assert.strictEqual(remove.res.status, 404);
    });

    it("choosing who can see a channel needs update_roles as well as the channel permission", async () => {
      const { json: roleJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "channel maker", permissions: { create_channels: true } },
      });
      await assignRole(alice, roleJson.role.id);

      const privateAttempt = await createChannel({ name: "secret", isPrivate: true }, alice.token);
      assert.strictEqual(privateAttempt.res.status, 403);

      const publicAttempt = await createChannel({ name: "open" }, alice.token);
      assert.strictEqual(publicAttempt.res.status, 200);
    });

    it("refuses a voice token for a private voice channel to members without access", async () => {
      const { json } = await createChannel({
        name: "staff voice",
        type: "SERVER_VOICE",
        isPrivate: true,
        accessRoleIds: [roles.moderator.id],
      });

      const { res, json: tokenJson } = await apiFetch(baseUrl, `/livekit/token/${json.channel.id}`, {
        token: alice.token,
      });
      assert.strictEqual(res.status, 403);
      assert.strictEqual(tokenJson.error.code, "insufficient_permissions");
    });
  });

  describe("deny first", () => {
    it("a deny on any of a member's roles beats an allow on another", async () => {
      await assignRole(alice, roles.moderator.id);

      // alice holds member and moderator; deny viewing to member here
      const { res } = await apiFetch(baseUrl, `/role/${serverId}/channel/${generalId}/role/${roles.member.id}`, {
        method: "PATCH",
        token: owner.token,
        body: { allow: {}, deny: { view_channel: true } },
      });
      assert.strictEqual(res.status, 200);

      assert.ok(!(await listChannels(alice)).some((channel) => channel.id === generalId));
    });

    it("a member with no roles can see nothing", async () => {
      await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
        method: "PUT",
        token: owner.token,
        body: { roleIds: [] },
      });
      assert.deepStrictEqual(await listChannels(alice), []);
    });

    it("roles saved with the older manage_channels still pass the finer checks", async () => {
      const { json: roleJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "legacy", permissions: { manage_channels: true } },
      });
      await assignRole(alice, roleJson.role.id);

      const { res } = await createChannel({ name: "made-by-legacy" }, alice.token);
      assert.strictEqual(res.status, 200);
    });
  });

  describe("role rules", () => {
    it("the owner role cannot be assigned, deleted or have its permissions changed", async () => {
      const assign = await assignRole(alice, roles.owner.id);
      assert.strictEqual(assign.res.status, 403);
      assert.strictEqual(assign.json.error.code, "system_role_locked");

      const remove = await apiFetch(baseUrl, `/role/${serverId}/${roles.owner.id}`, {
        method: "DELETE",
        token: owner.token,
      });
      assert.strictEqual(remove.json.error.code, "system_role_locked");

      const edit = await apiFetch(baseUrl, `/role/${serverId}/${roles.owner.id}`, {
        method: "PATCH",
        token: owner.token,
        body: { permissions: {} },
      });
      assert.strictEqual(edit.json.error.code, "system_role_locked");

      // but the owner may rename it
      const rename = await apiFetch(baseUrl, `/role/${serverId}/${roles.owner.id}`, {
        method: "PATCH",
        token: owner.token,
        body: { name: "Founder" },
      });
      assert.strictEqual(rename.res.status, 200);
    });

    it("the role new members are given cannot be deleted", async () => {
      const { json } = await apiFetch(baseUrl, `/role/${serverId}/${roles.member.id}`, {
        method: "DELETE",
        token: owner.token,
      });
      assert.strictEqual(json.error.code, "system_role_locked");
    });

    it("role names are unique within a server", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "moderator" },
      });
      assert.strictEqual(res.status, 409);
      assert.strictEqual(json.error.code, "role_name_taken");
    });

    it("new roles go to the bottom of the list", async () => {
      const { json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "newcomer" },
      });
      assert.strictEqual(json.role.position, 5);
    });

    it("an admin can manage the roles below them but not other admins", async () => {
      await assignRole(alice, roles.admin.id);

      assert.strictEqual((await assignRole(bob, roles.moderator.id, alice.token)).res.status, 200);

      const promote = await assignRole(bob, roles.admin.id, alice.token);
      assert.strictEqual(promote.res.status, 403);
      assert.strictEqual(promote.json.error.code, "insufficient_permissions");
    });

    it("nobody can grant a permission they do not have", async () => {
      const { json: roleJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: {
          name: "role maker",
          permissions: { create_roles: true, update_roles: true },
          defaultChannelPermissions: { view_channel: true, send_messages: true },
        },
      });
      await assignRole(alice, roleJson.role.id);

      const escalate = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: alice.token,
        body: { name: "sneaky", permissions: { server_admin: true } },
      });
      assert.strictEqual(escalate.res.status, 403);
      assert.strictEqual(escalate.json.error.code, "permission_not_held");

      const fine = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: alice.token,
        body: { name: "helper", defaultChannelPermissions: { view_channel: true } },
      });
      assert.strictEqual(fine.res.status, 201);
    });
  });

  describe("bulk assignment", () => {
    it("sets everyone holding a role in one request", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${roles.moderator.id}/members`, {
        method: "PUT",
        token: owner.token,
        body: { userGuids: [alice.guid, bob.guid] },
      });
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(json.added.sort(), [alice.id, bob.id].sort());

      const { json: holders } = await apiFetch(baseUrl, `/role/${serverId}/${roles.moderator.id}/members`, {
        token: owner.token,
      });
      assert.deepStrictEqual(holders.userIds.sort(), [alice.id, bob.id].sort());

      const { json: removed } = await apiFetch(baseUrl, `/role/${serverId}/${roles.moderator.id}/members`, {
        method: "PUT",
        token: owner.token,
        body: { userGuids: [bob.guid] },
      });
      assert.deepStrictEqual(removed.removed, [alice.id]);
    });

    it("sets every role a member holds in one request", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
        method: "PUT",
        token: owner.token,
        body: { roleIds: [roles.moderator.id, roles.guest.id] },
      });
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(
        json.roles.map((role: any) => role.id).sort(),
        [roles.moderator.id, roles.guest.id].sort(),
      );
    });

    it("refuses to change roles above the caller", async () => {
      await assignRole(alice, roles.admin.id);
      await assignRole(bob, roles.admin.id);

      // alice (admin) tries to strip bob's admin role
      const { res } = await apiFetch(baseUrl, `/role/${serverId}/member/${bob.guid}`, {
        method: "PUT",
        token: alice.token,
        body: { roleIds: [roles.member.id] },
      });
      assert.strictEqual(res.status, 403);
    });

    it("needs assign_roles", async () => {
      const { res } = await apiFetch(baseUrl, `/role/${serverId}/${roles.guest.id}/members`, {
        method: "PUT",
        token: alice.token,
        body: { userGuids: [bob.guid] },
      });
      assert.strictEqual(res.status, 403);
    });
  });

  describe("mentions and slash commands", () => {
    it("@everyone from someone without mention_everyone is sent but notifies nobody", async () => {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hey @everyone" },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.message.mentionUserIds, null);
    });

    it("@everyone from a moderator notifies everyone who can see the channel", async () => {
      await assignRole(alice, roles.moderator.id);
      const { json } = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hey @everyone" },
      });
      assert.deepStrictEqual(
        json.message.mentionUserIds,
        [owner.id, alice.id, bob.id].sort((a, b) => a - b),
      );
    });

    it("urgent messages need use_slash_commands", async () => {
      const { json: roleJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "quiet", defaultChannelPermissions: { view_channel: true, send_messages: true } },
      });
      await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
        method: "PUT",
        token: owner.token,
        body: { roleIds: [roleJson.role.id] },
      });

      const urgent = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "now!", urgent: true },
      });
      assert.strictEqual(urgent.res.status, 403);

      const plain = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "whenever" },
      });
      assert.strictEqual(plain.res.status, 200);
    });
  });
});

describe("server details", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  it("do not list channels, so private ones cannot leak through them", async () => {
    const owner = await createTestUser("details-owner@test.com");
    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "details server" },
    });
    const { json } = await apiFetch(baseUrl, `/server/${serverJson.server.id}`, { token: owner.token });
    assert.strictEqual(json.server.channels, undefined);
  });
});
