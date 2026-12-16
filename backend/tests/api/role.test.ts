import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import PermissionService from "../../src/services/permission";
import { deserializePermissions } from "@refract-chat/sdk";

let httpServer: http.Server;
let baseUrl: string;

let admin: { id: number; guid: string; username: string; token: string };
let user1: { id: number; guid: string; username: string; token: string };
let user2: { id: number; guid: string; username: string; token: string };

let serverId: number;

describe("server role / permissions management api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    // create test users
    admin = await createTestUser("roleadmin@test.com");
    user1 = await createTestUser("roleuser1@test.com");
    user2 = await createTestUser("roleuser2@test.com");

    // admin creates a server
    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: admin.token,
      body: { name: "role test server", description: "test server for role management" },
    });

    serverId = serverJson.server.id;

    // add user1 to the server
    await joinServer(baseUrl, serverId, admin.token, user1.token);

    // add user2 to the server
    await joinServer(baseUrl, serverId, admin.token, user2.token);
  });

  after(() => {
    httpServer.close();
  });

  describe("list roles", () => {
    it("should list all roles in a server", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, { token: admin.token });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.roles));
      assert.ok(json.roles.length > 0);
    });

    it("should require server membership", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, { token: user2.token });

      // user2 is a member, so this should work
      assert.strictEqual(res.status, 200);
    });

    it("should fail for non-members", async () => {
      const nonMember = await createTestUser("nonmember@test.com");
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, { token: nonMember.token });

      assert.strictEqual(res.status, 403);
      assert.strictEqual(json.error.code, "insufficient_permissions");
    });
  });

  describe("get single role", () => {
    it("should get a single role by id", async () => {
      // first get list of roles
      const { json: listJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: admin.token });
      const roleId = listJson.roles[0].id;

      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${roleId}`, { token: admin.token });

      assert.strictEqual(res.status, 200);
      assert.ok(json.role);
      assert.strictEqual(json.role.id, roleId);
      assert.strictEqual(typeof json.role.serverPermissionMask, "string");
      assert.strictEqual(typeof json.role.defaultChannelPermissionMask, "string");
    });

    it("should return 404 for non-existent role", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/99999`, { token: admin.token });

      assert.strictEqual(res.status, 404);
      assert.strictEqual(json.error.code, "role_not_found");
    });

    it("should fail for invalid role id", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/invalid`, { token: admin.token });

      assert.strictEqual(res.status, 400);
    });
  });

  describe("create role", () => {
    it("should create a new role with permissions", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: {
          // not "Moderator": every server already has one, and names are unique
          name: "helper",
          color: "#FF5733",
          permissions: {
            manage_channels: true,
            manage_members: true,
          },
          defaultChannelPermissions: {
            view_channel: true,
            send_messages: true,
            manage_messages: true,
          },
        },
      });

      assert.strictEqual(res.status, 201);
      assert.ok(json.role);
      assert.strictEqual(json.role.name, "helper");
      assert.strictEqual(json.role.color, "#FF5733");
      assert.strictEqual(typeof json.role.serverPermissionMask, "string");
      assert.ok(deserializePermissions(json.role.serverPermissionMask) > 0n);
    });

    it("should create role with only name", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "simple role" },
      });

      assert.strictEqual(res.status, 201);
      assert.strictEqual(json.role.name, "simple role");
    });

    it("should fail without manage_roles permission", async () => {
      // user1 does not have manage_roles permission
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: user1.token,
        body: { name: "unauthorized role" },
      });

      assert.strictEqual(res.status, 403);
      assert.strictEqual(json.error.code, "insufficient_permissions");
    });

    it("should fail without role name", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { color: "#FF5733" },
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "name_required");
    });

    it("should fail with empty role name", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "   " },
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "name_required");
    });

    it("should fail with invalid color format", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "test role", color: "not-a-color" },
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_preferences");
    });

    it("should fail with color too long", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "test role", color: "#FF573300" },
      });

      assert.strictEqual(res.status, 400);
    });
  });

  describe("update role", () => {
    let testRoleId: number;

    beforeEach(async () => {
      // create a test role to update
      const { json: createJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "test role", color: "#000000" },
      });
      testRoleId = createJson.role.id;
    });

    it("should update role name", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${testRoleId}`, {
        method: "PATCH",
        token: admin.token,
        body: { name: "updated role" },
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.role.name, "updated role");
    });

    it("should update role color", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${testRoleId}`, {
        method: "PATCH",
        token: admin.token,
        body: { color: "#FF5733" },
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.role.color, "#FF5733");
    });

    it("should update role permissions", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${testRoleId}`, {
        method: "PATCH",
        token: admin.token,
        body: {
          permissions: {
            manage_channels: true,
            create_invites: true,
          },
        },
      });

      assert.strictEqual(res.status, 200);
      // verify permissions were set (mask should be non-zero)
      const maskValue = deserializePermissions(json.role.serverPermissionMask);
      assert.ok(maskValue > 0n, "permission mask should be non-zero after setting permissions");
    });

    it("should fail without manage_roles permission", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${testRoleId}`, {
        method: "PATCH",
        token: user1.token,
        body: { name: "unauthorized" },
      });

      assert.strictEqual(res.status, 403);
    });

    it("should fail for non-existent role", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/99999`, {
        method: "PATCH",
        token: admin.token,
        body: { name: "new name" },
      });

      assert.strictEqual(res.status, 404);
    });

    it("should remove color by setting to null", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${testRoleId}`, {
        method: "PATCH",
        token: admin.token,
        body: { color: null },
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.role.color, null);
    });
  });

  describe("delete role", () => {
    it("should delete a role", async () => {
      // create role to delete
      const { json: createJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "delete me", permissions: {} },
      });
      const roleId = createJson.role.id;

      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${roleId}`, {
        method: "DELETE",
        token: admin.token,
      });

      assert.strictEqual(res.status, 200);

      // verify it's deleted
      const { res: getRes } = await apiFetch(baseUrl, `/role/${serverId}/${roleId}`, { token: admin.token });
      assert.strictEqual(getRes.status, 404);
    });

    it("should fail without manage_roles permission", async () => {
      const { json: createJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "protected role" },
      });
      const roleId = createJson.role.id;

      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/${roleId}`, {
        method: "DELETE",
        token: user1.token,
      });

      assert.strictEqual(res.status, 403);
    });

    it("should fail for non-existent role", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/99999`, {
        method: "DELETE",
        token: admin.token,
      });

      assert.strictEqual(res.status, 404);
    });
  });

  describe("assign role to member", () => {
    let testRoleId: number;

    beforeEach(async () => {
      // create a test role
      const { json: createJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "test assignment role" },
      });
      testRoleId = createJson.role.id;
    });

    it("should assign a role to a member", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: testRoleId },
      });

      assert.strictEqual(res.status, 200);

      // verify the role was assigned
      const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        token: admin.token,
      });
      assert.ok(rolesJson.roles.some((r: any) => r.id === testRoleId));
    });

    it("should fail to assign same role twice", async () => {
      // first assignment
      await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: testRoleId },
      });

      // second assignment should fail
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: testRoleId },
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "member_already_has_role");
    });

    it("should fail without manage_roles permission", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: user2.token,
        body: { roleId: testRoleId },
      });

      assert.strictEqual(res.status, 403);
    });

    it("should fail with invalid role id", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: 99999 },
      });

      assert.strictEqual(res.status, 404);
      assert.strictEqual(json.error.code, "role_not_found");
    });
  });

  describe("remove role from member", () => {
    let testRoleId: number;

    beforeEach(async () => {
      // create and assign a test role
      const { json: createJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "test removal role" },
      });
      testRoleId = createJson.role.id;

      await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: testRoleId },
      });
    });

    it("should remove a role from a member", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}/${testRoleId}`, {
        method: "DELETE",
        token: admin.token,
      });

      assert.strictEqual(res.status, 200);

      // verify role was removed
      const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        token: admin.token,
      });
      assert.ok(!rolesJson.roles.some((r: any) => r.id === testRoleId));
    });

    it("should fail to remove role not assigned", async () => {
      // create another role that's not assigned
      const { json: createJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "unassigned role" },
      });
      const unassignedRoleId = createJson.role.id;

      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}/${unassignedRoleId}`, {
        method: "DELETE",
        token: admin.token,
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "member_does_not_have_role");
    });

    it("should fail without manage_roles permission", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}/${testRoleId}`, {
        method: "DELETE",
        token: user2.token,
      });

      assert.strictEqual(res.status, 403);
    });
  });

  describe("get member roles", () => {
    it("should get all roles for a member", async () => {
      // assign some roles first
      const { json: role1Json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "role1" },
      });

      const { json: role2Json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "role2" },
      });

      await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: role1Json.role.id },
      });

      await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        method: "POST",
        token: admin.token,
        body: { roleId: role2Json.role.id },
      });

      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
        token: admin.token,
      });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.roles));
      assert.ok(json.roles.length >= 2);
      assert.ok(json.roles.some((r: any) => r.id === role1Json.role.id));
      assert.ok(json.roles.some((r: any) => r.id === role2Json.role.id));
    });

    it("should return empty array if member has no roles", async () => {
      // user2 was added as a member earlier, so they have the default role
      // first get all roles for user2
      const { json: rolesBeforeJson } = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
        token: admin.token,
      });

      // remove all roles from user2
      for (const role of rolesBeforeJson.roles || []) {
        await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}/${role.id}`, {
          method: "DELETE",
          token: admin.token,
        });
      }

      // now check that user2 has no roles
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
        token: admin.token,
      });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.roles));
      assert.strictEqual(json.roles.length, 0);
    });
  });

  describe("permission checks", () => {
    it("admin should have server_admin permission", async () => {
      const userPerms = await PermissionService.getUserServerPermissions(serverId, admin.id);
      const server_admin = 1n << 0n;
      assert.ok((userPerms & server_admin) === server_admin);
    });

    it("non-admin should not have server_admin permission", async () => {
      const userPerms = await PermissionService.getUserServerPermissions(serverId, user1.id);
      const server_admin = 1n << 0n;
      assert.strictEqual(userPerms & server_admin, 0n);
    });
  });

  describe("role hierarchy enforcement", () => {
    let ownerRole: { id: number; position: number }; // position 1
    let adminRole: { id: number; position: number }; // position 2
    let modRole: { id: number; position: number }; // position 3
    let memberRole: { id: number; position: number }; // position 4

    // named tiers rather than Owner/Admin/...: every server already has the
    // standard roles by those names, and role names are unique per server
    beforeEach(async () => {
      // create roles with different positions
      // owner role - can manage all roles
      const ownerJson = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: {
          name: "Tier 1",
          permissions: { manage_roles: true },
        },
      });
      ownerRole = { id: ownerJson.json.role.id, position: 1 };

      // admin role - can manage mod and member roles
      const adminJson = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: {
          name: "Tier 2",
          permissions: { manage_roles: true },
        },
      });
      adminRole = { id: adminJson.json.role.id, position: 2 };

      // moderator role - can manage member roles
      const modJson = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: {
          name: "Tier 3",
          permissions: { manage_roles: true },
        },
      });
      modRole = { id: modJson.json.role.id, position: 3 };

      // member role - cannot manage roles
      const memberJson = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "Tier 4" },
      });
      memberRole = { id: memberJson.json.role.id, position: 4 };

      // get the default role at position 0
      const { json: listJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: admin.token });
      const defaultRole = listJson.roles.find((r: any) => r.position === 0).id;

      // update all roles to set their positions
      await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: ownerRole.id, position: 1 },
          { roleId: adminRole.id, position: 2 },
          { roleId: modRole.id, position: 3 },
          { roleId: memberRole.id, position: 4 },
        ],
      });
    });

    describe("assigning roles", () => {
      it("owner can assign any role", async () => {
        // admin is owner, should be able to assign owner, admin, mod, member
        const assignRes1 = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: adminRole.id },
        });
        assert.strictEqual(assignRes1.res.status, 200, "owner should assign admin role");

        const assignRes2 = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: modRole.id },
        });
        assert.strictEqual(assignRes2.res.status, 200, "owner should assign mod role");

        const assignRes3 = await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: memberRole.id },
        });
        assert.strictEqual(assignRes3.res.status, 200, "owner should assign member role");
      });

      it("admin can assign mod and member, but not owner or admin", async () => {
        // first assign admin role to user1
        await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: adminRole.id },
        });

        // user1 now has admin role (position 2)
        // can assign mod (position 3) and member (position 4), but not owner (position 1) or admin (position 2)

        // try to assign moderator - should succeed
        const assignMod = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: modRole.id },
        });
        assert.strictEqual(assignMod.res.status, 200, "admin should assign moderator role");

        // try to assign member - should succeed
        const assignMember = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: memberRole.id },
        });
        assert.strictEqual(assignMember.res.status, 200, "admin should assign member role");

        // try to assign owner - should fail
        const assignOwner = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: ownerRole.id },
        });
        assert.strictEqual(assignOwner.res.status, 403, "admin should not assign owner role");
        assert.strictEqual(assignOwner.json.error.code, "insufficient_permissions");

        // try to assign admin - should fail
        const assignAdmin = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: adminRole.id },
        });
        assert.strictEqual(assignAdmin.res.status, 403, "admin should not assign admin role");
        assert.strictEqual(assignAdmin.json.error.code, "insufficient_permissions");
      });

      it("moderator can only assign member role", async () => {
        // assign moderator role to user1
        await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: modRole.id },
        });

        // user1 now has moderator (position 3)
        // can only assign member (position 4)

        // try to assign member - should succeed
        const assignMember = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: memberRole.id },
        });
        assert.strictEqual(assignMember.res.status, 200, "moderator should assign member role");

        // try to assign admin - should fail
        const assignAdmin = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: adminRole.id },
        });
        assert.strictEqual(assignAdmin.res.status, 403, "moderator should not assign admin role");

        // try to assign moderator to self - should fail
        const assignSelf = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: modRole.id },
        });
        assert.strictEqual(assignSelf.res.status, 403, "moderator should not assign moderator role");
      });

      it("member cannot assign any role", async () => {
        // member has no special roles, cannot assign anything
        const result = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: user1.token,
          body: { roleId: memberRole.id },
        });

        assert.strictEqual(result.res.status, 403, "member without manage_roles should not assign roles");
      });
    });

    describe("removing roles", () => {
      it("cannot remove roles higher than own authority", async () => {
        // assign admin role to user1
        await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: adminRole.id },
        });

        // assign owner role to user2
        await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: ownerRole.id },
        });

        // user1 is admin (pos 2), try to remove owner (pos 1) from user2 - should fail
        const removeOwner = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}/${ownerRole.id}`, {
          method: "DELETE",
          token: user1.token,
        });

        assert.strictEqual(removeOwner.res.status, 403, "admin should not remove owner role");
        assert.strictEqual(removeOwner.json.error.code, "insufficient_permissions");
      });

      it("can remove roles lower than own authority", async () => {
        // assign moderator role to user1
        await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: modRole.id },
        });

        // assign member role to user2
        await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: memberRole.id },
        });

        // user1 is moderator (pos 3), can remove member (pos 4) from user2 - should succeed
        const removeMember = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}/${memberRole.id}`, {
          method: "DELETE",
          token: user1.token,
        });

        assert.strictEqual(removeMember.res.status, 200, "moderator should remove member role");
      });

      it("cannot remove equal-authority role", async () => {
        // assign admin role to both users
        await apiFetch(baseUrl, `/role/${serverId}/member/${user1.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: adminRole.id },
        });

        await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
          method: "POST",
          token: admin.token,
          body: { roleId: adminRole.id },
        });

        // user1 is admin (pos 2), try to remove admin (pos 2) from user2 - should fail
        const removeAdmin = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}/${adminRole.id}`, {
          method: "DELETE",
          token: user1.token,
        });

        assert.strictEqual(removeAdmin.res.status, 403, "admin should not remove equal authority role");
      });
    });
  });

  describe("update role positions", () => {
    let role1Id: number;
    let role2Id: number;
    let role3Id: number;
    let role4Id: number;
    let defaultRole: number; // position 0

    beforeEach(async () => {
      // get the default role at position 0
      const { json: listJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: admin.token });
      defaultRole = listJson.roles.find((r: any) => r.position === 0).id;

      // create 4 test roles
      const { json: role1Json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "role1" },
      });
      role1Id = role1Json.role.id;

      const { json: role2Json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "role2" },
      });
      role2Id = role2Json.role.id;

      const { json: role3Json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "role3" },
      });
      role3Id = role3Json.role.id;

      const { json: role4Json } = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: admin.token,
        body: { name: "role4" },
      });
      role4Id = role4Json.role.id;
    });

    it("should update multiple role positions", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1 },
          { roleId: role2Id, position: 2 },
          { roleId: role3Id, position: 3 },
        ],
      });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.roles));
      assert.strictEqual(json.roles[0].id, defaultRole);
      assert.strictEqual(json.roles[0].position, 0);
      assert.strictEqual(json.roles[1].id, role1Id);
      assert.strictEqual(json.roles[1].position, 1);
      assert.strictEqual(json.roles[2].id, role2Id);
      assert.strictEqual(json.roles[2].position, 2);
      assert.strictEqual(json.roles[3].id, role3Id);
      assert.strictEqual(json.roles[3].position, 3);
    });

    it("should reorder roles in reverse order", async () => {
      // initial setup
      await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1 },
          { roleId: role2Id, position: 2 },
          { roleId: role3Id, position: 3 },
          { roleId: role4Id, position: 4 },
        ],
      });

      // reverse order (keeping position 0 the same)
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role4Id, position: 1 },
          { roleId: role3Id, position: 2 },
          { roleId: role2Id, position: 3 },
          { roleId: role1Id, position: 4 },
        ],
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.roles[0].position, 0);
      assert.strictEqual(json.roles[1].id, role4Id);
      assert.strictEqual(json.roles[1].position, 1);
      assert.strictEqual(json.roles[4].id, role1Id);
      assert.strictEqual(json.roles[4].position, 4);
    });

    it("should handle partial updates (not all roles need to be included)", async () => {
      // initial setup with all roles
      await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1 },
          { roleId: role2Id, position: 2 },
          { roleId: role3Id, position: 3 },
          { roleId: role4Id, position: 4 },
        ],
      });

      // update only role2 and role3 positions, keeping others the same
      // but always send position 0 to satisfy validation
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role2Id, position: 1 },
          { roleId: role3Id, position: 2 },
        ],
      });

      assert.strictEqual(res.status, 200);
      // verify the updated positions
      assert.strictEqual(json.roles.find((r: any) => r.id === role2Id)?.position, 1);
      assert.strictEqual(json.roles.find((r: any) => r.id === role3Id)?.position, 2);
    });

    it("should return all updated roles in response", async () => {
      // update all 5 roles (default + role1, role2, role3, role4)
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1 },
          { roleId: role2Id, position: 2 },
          { roleId: role3Id, position: 3 },
          { roleId: role4Id, position: 4 },
        ],
      });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.roles), "response should contain roles array");
      assert.strictEqual(json.roles.length, 5, "response should contain all 5 updated roles");

      // verify each role is present with correct position
      assert.strictEqual(json.roles[0].id, defaultRole);
      assert.strictEqual(json.roles[0].position, 0);

      assert.strictEqual(json.roles[1].id, role1Id);
      assert.strictEqual(json.roles[1].position, 1);

      assert.strictEqual(json.roles[2].id, role2Id);
      assert.strictEqual(json.roles[2].position, 2);

      assert.strictEqual(json.roles[3].id, role3Id);
      assert.strictEqual(json.roles[3].position, 3);

      // verify the last role is included (issue was missing last role)
      assert.strictEqual(json.roles[4].id, role4Id, "last role should be included in response");
      assert.strictEqual(json.roles[4].position, 4);
    });

    it("should fail without position 0 in updates", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: role1Id, position: 1 },
          { roleId: role2Id, position: 2 },
        ],
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
      assert.ok(json.error.message.includes("position 0"));
    });

    it("should fail when position 0 is assigned to a different role", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: {
          updates: [
            { roleId: role1Id, position: 0 }, // trying to move a different role to position 0
            { roleId: role2Id, position: 1 },
          ],
        },
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
      assert.ok(json.error.message.includes("cannot move a different role to position 0"));
    });

    it("should fail with invalid roleId", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: "not-a-number", position: 1 },
        ],
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
    });

    it("should fail with negative position", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: -1 },
        ],
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
    });

    it("should fail with non-integer position", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1.5 },
        ],
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
    });

    it("should fail with empty updates array", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [],
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
    });

    it("should fail without manage_roles permission", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: user1.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1 },
        ],
      });

      assert.strictEqual(res.status, 403);
      assert.strictEqual(json.error.code, "insufficient_permissions");
    });

    it("should return roles sorted by position", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role3Id, position: 1 },
          { roleId: role1Id, position: 2 },
          { roleId: role2Id, position: 3 },
        ],
      });

      assert.strictEqual(res.status, 200);
      // verify roles are sorted by position
      for (let i = 0; i < json.roles.length - 1; i++) {
        assert.ok(json.roles[i].position <= json.roles[i + 1].position, `roles should be sorted by position`);
      }
    });

    it("should handle large position numbers", async () => {
      const { res, json } = await apiFetch(baseUrl, `/role/${serverId}/positions`, {
        method: "POST",
        token: admin.token,
        body: [
          { roleId: defaultRole, position: 0 },
          { roleId: role1Id, position: 1000 },
          { roleId: role2Id, position: 2000 },
        ],
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.roles.find((r: any) => r.id === role1Id)?.position, 1000);
      assert.strictEqual(json.roles.find((r: any) => r.id === role2Id)?.position, 2000);
    });
  });
});
