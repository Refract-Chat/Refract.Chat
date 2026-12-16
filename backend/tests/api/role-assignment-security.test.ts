import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { channelPermissions, hasServerPermission, serverPermissions } from "@refract-chat/sdk";

import { apiFetch, createTestServer, createTestUser, joinServer } from "../helpers";
import PermissionService from "../../src/services/permission";
import ServerMemberService from "../../src/services/serverMember";
import ServerRoleService from "../../src/services/serverRole";
import FederationShadows from "../../src/federation/shadows";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;
type AssignmentRoute = "single assignment" | "member role replacement" | "role member replacement";

describe("role assignment privilege boundaries", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let owner: TestUser;
  let moderator: TestUser;
  let member: TestUser;
  let serverId: number;
  let moderatorRoleId: number;
  let adminRoleId: number;

  const roleIds = async (userId: number): Promise<number[]> =>
    (await ServerMemberService.getRolesForUser(serverId, userId)).map((role) => role.id).sort((a, b) => a - b);

  const createRole = (name: string, server = 0n, channel = 0n) =>
    ServerRoleService.create({
      serverId,
      name,
      serverPermissionMask: server,
      defaultChannelPermissionMask: channel,
    });

  const assign = async (
    route: AssignmentRoute,
    user: { id: number; guid: string },
    roleId: number,
    token = moderator.token,
  ) => {
    if (route === "role member replacement") {
      const holders = await ServerRoleService.getRoleMemberIds(serverId, roleId);
      const guids = [...(await FederationShadows.userGuidsById(holders)).values()];
      return apiFetch(baseUrl, `/role/${serverId}/${roleId}/members`, {
        method: "PUT",
        token,
        body: { userGuids: [...guids, user.guid] },
      });
    }
    return apiFetch(baseUrl, `/role/${serverId}/member/${user.guid}`, {
      method: route === "single assignment" ? "POST" : "PUT",
      token,
      body: route === "single assignment" ? { roleId } : { roleIds: [...(await roleIds(user.id)), roleId] },
    });
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => httpServer.close());

  beforeEach(async () => {
    owner = await createTestUser("assignment-owner@test.com");
    moderator = await createTestUser("assignment-moderator@test.com");
    member = await createTestUser("assignment-member@test.com");
    const created = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Assignment security" },
    });
    assert.equal(created.res.status, 200);
    serverId = created.json.server.id;
    for (const user of [moderator, member]) {
      const invited = await joinServer(baseUrl, serverId, owner.token, user.token);
      assert.equal(invited.res.status, 200);
    }

    // This moderator may assign roles but has no administrative permissions.
    // Every role created by a test is below this role in the hierarchy.
    const moderatorRole = await createRole(
      "Limited moderator",
      serverPermissions.assign_roles,
      channelPermissions.view_channel,
    );
    moderatorRoleId = moderatorRole.id;
    await ServerRoleService.setMemberRoles(serverId, moderator.id, [moderatorRoleId]);
    adminRoleId = (await ServerRoleService.list(serverId)).find((role) => role.systemKey === "admin")!.id;
  });

  const routes: AssignmentRoute[] = ["single assignment", "member role replacement", "role member replacement"];
  for (const route of routes) {
    describe(route, () => {
      for (const privilege of [
        { name: "administrator", server: serverPermissions.server_admin, channel: 0n },
        { name: "unheld server permission", server: serverPermissions.manage_server, channel: 0n },
        { name: "unheld channel permission", server: 0n, channel: channelPermissions.manage_messages },
      ]) {
        it(`refuses self and other-member grants of ${privilege.name}, even below the moderator`, async () => {
          const role = await createRole(privilege.name, privilege.server, privilege.channel);
          for (const target of [moderator, member]) {
            const before = await roleIds(target.id);
            const permissionsBefore = await PermissionService.getUserServerPermissions(serverId, target.id);
            const { res, json } = await assign(route, target, role.id);
            assert.equal(res.status, 403);
            assert.equal(json.error.code, "permission_not_held");
            assert.deepEqual(await roleIds(target.id), before);
            assert.equal(await PermissionService.getUserServerPermissions(serverId, target.id), permissionsBefore);
          }
          assert.deepEqual(await ServerRoleService.getRoleMemberIds(serverId, role.id), []);
        });
      }

      it("still refuses roles at or above the caller's position", async () => {
        for (const roleId of [adminRoleId, moderatorRoleId]) {
          const before = await roleIds(member.id);
          const { res, json } = await assign(route, member, roleId);
          assert.equal(res.status, 403);
          assert.equal(json.error.code, "insufficient_permissions");
          assert.deepEqual(await roleIds(member.id), before);
        }
      });

      it("allows lower roles containing only permissions the caller holds", async () => {
        const role = await createRole(
          "Assignable helper",
          serverPermissions.assign_roles,
          channelPermissions.view_channel,
        );
        for (const target of [moderator, member]) {
          const { res } = await assign(route, target, role.id);
          assert.equal(res.status, 200);
          assert.ok((await roleIds(target.id)).includes(role.id));
        }
      });

      it("allows the owner and a server administrator to grant administrator permissions", async () => {
        await ServerRoleService.setMemberRoles(serverId, moderator.id, [adminRoleId]);
        for (const actor of [owner, moderator]) {
          const role = await createRole(`Administrator granted by ${actor.id}`, serverPermissions.server_admin);
          const { res } = await assign(route, member, role.id, actor.token);
          assert.equal(res.status, 200);
          assert.ok((await roleIds(member.id)).includes(role.id));
          assert.ok(
            hasServerPermission(await PermissionService.getUserServerPermissions(serverId, member.id), "server_admin"),
          );
        }
      });
    });
  }

  it("rejects a mixed member-role replacement without adding safe roles or removing existing roles", async () => {
    const existing = await createRole("Existing helper");
    const safe = await createRole("New helper", 0n, channelPermissions.view_channel);
    const elevated = await createRole("Elevated helper", serverPermissions.server_admin);
    await ServerMemberService.assignRoleToMember(serverId, member.id, existing.id);
    const before = await roleIds(member.id);
    const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${member.guid}`, {
      method: "PUT",
      token: moderator.token,
      body: { roleIds: [...before.filter((id) => id !== existing.id), safe.id, elevated.id] },
    });
    assert.equal(res.status, 403);
    assert.equal(json.error.code, "permission_not_held");
    assert.deepEqual(await roleIds(member.id), before);
  });

  it("rejects a role-members replacement without removing an existing holder", async () => {
    const elevated = await createRole("Elevated helper", serverPermissions.server_admin);
    await ServerMemberService.assignRoleToMember(serverId, member.id, elevated.id);
    const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${elevated.id}/members`, {
      method: "PUT",
      token: moderator.token,
      body: { userGuids: [moderator.guid] },
    });
    assert.equal(res.status, 403);
    assert.equal(json.error.code, "permission_not_held");
    assert.deepEqual(await ServerRoleService.getRoleMemberIds(serverId, elevated.id), [member.id]);
    assert.ok(
      !hasServerPermission(await PermissionService.getUserServerPermissions(serverId, moderator.id), "server_admin"),
    );
  });

  for (const route of routes) {
    it(`${route} allows removal of a lower role with permissions the caller does not hold`, async () => {
      const elevated = await createRole("Elevated helper", serverPermissions.server_admin);
      await ServerMemberService.assignRoleToMember(serverId, member.id, elevated.id);
      const retained = (await roleIds(member.id)).filter((id) => id !== elevated.id);
      const { res } = await apiFetch(
        baseUrl,
        route === "single assignment"
          ? `/role/${serverId}/member/${member.guid}/${elevated.id}`
          : route === "member role replacement"
            ? `/role/${serverId}/member/${member.guid}`
            : `/role/${serverId}/${elevated.id}/members`,
        {
          method: route === "single assignment" ? "DELETE" : "PUT",
          token: moderator.token,
          ...(route === "member role replacement" ? { body: { roleIds: retained } } : {}),
          ...(route === "role member replacement" ? { body: { userGuids: [] } } : {}),
        },
      );
      assert.equal(res.status, 200);
      assert.deepEqual(await roleIds(member.id), retained);
      assert.ok(
        !hasServerPermission(await PermissionService.getUserServerPermissions(serverId, member.id), "server_admin"),
      );
    });
  }

  it("retains unchanged elevated grants while allowing a safe addition through member replacement", async () => {
    const elevated = await createRole("Elevated helper", serverPermissions.server_admin);
    const safe = await createRole("Safe helper", 0n, channelPermissions.view_channel);
    await ServerMemberService.assignRoleToMember(serverId, member.id, elevated.id);
    const before = await roleIds(member.id);
    const { res } = await assign("member role replacement", member, safe.id);
    assert.equal(res.status, 200);
    assert.deepEqual(
      await roleIds(member.id),
      [...before, safe.id].sort((a, b) => a - b),
    );
  });

  it("allows a role-members save that retains an existing elevated grant", async () => {
    const elevated = await createRole("Elevated helper", serverPermissions.server_admin);
    await ServerMemberService.assignRoleToMember(serverId, member.id, elevated.id);
    const { res } = await apiFetch(baseUrl, `/role/${serverId}/${elevated.id}/members`, {
      method: "PUT",
      token: moderator.token,
      body: { userGuids: [member.guid] },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await ServerRoleService.getRoleMemberIds(serverId, elevated.id), [member.id]);
  });
});
