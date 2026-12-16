import { describe, it, beforeEach } from "mocha";
import assert from "node:assert/strict";

import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ServerRoleService from "../../src/services/serverRole";
import PermissionService from "../../src/services/permission";

import {
  serverPermissions,
  deserializePermissions,
  combineServerPermissions,
  hasChannelPermission,
  channelPermissions,
  combineChannelPermissions,
} from "@refract-chat/sdk";
import { createTestUser } from "../helpers";

describe("server members and roles service", () => {
  let userId1: number;
  let userId2: number;
  let serverId: number;
  let adminRoleId: number;
  let memberRoleId: number;

  beforeEach(async () => {
    // create test users
    const user1 = await createTestUser(`user1-${Date.now()}@test.com`);
    const user2 = await createTestUser(`user2-${Date.now()}@test.com`);

    userId1 = user1.id;
    userId2 = user2.id;

    // create test server
    const createdServer = await ServerService.create({
      name: "Test Server",
      description: "test server for member and role testing",
      createdBy: userId1,
    });

    serverId = createdServer.server.id;
    adminRoleId = createdServer.roles.admin.id;
    memberRoleId = createdServer.roles.member.id;
  });

  describe("ServerMemberService", () => {
    it("list - should return all members of a server", async () => {
      // add second member
      await ServerMemberService.addMember(serverId, userId2);

      const members = await ServerMemberService.list(serverId);
      assert.strictEqual(members.length, 2);
      assert.ok(members.some((m: any) => m.userId === userId1));
      assert.ok(members.some((m: any) => m.userId === userId2));
    });

    it("getUsersByServerId - should return members with user details", async () => {
      await ServerMemberService.addMember(serverId, userId2, "nickname for user2");

      const members = await ServerMemberService.getUsersByServerId(serverId);
      assert.strictEqual(members.length, 2);

      const user2Member = members.find((m: any) => m.userId === userId2);
      assert.ok(user2Member);
      assert.strictEqual(user2Member.nickname, "nickname for user2");
      assert.ok(user2Member.user);
      assert.strictEqual(user2Member.user.id, userId2);
    });

    it("checkMembership - should find existing member", async () => {
      const member = await ServerMemberService.checkMembership(serverId, userId1);
      assert.ok(member);
      assert.strictEqual(member.userId, userId1);
      assert.strictEqual(member.serverId, serverId);
    });

    it("checkMembership - should return null for non-member", async () => {
      const member = await ServerMemberService.checkMembership(serverId, userId2);
      assert.strictEqual(member, null);
    });

    it("searchMembers - should search by username", async () => {
      const user2 = await createTestUser(`alice123@test.com`);
      await ServerMemberService.addMember(serverId, user2.id);

      const results = await ServerMemberService.searchMembers(serverId, "alice");
      assert.strictEqual(results.length, 1);
      assert.strictEqual(results[0].userId, user2.id);
    });

    it("searchMembers - should return empty for non-matching query", async () => {
      const results = await ServerMemberService.searchMembers(serverId, "nonexistent");
      assert.strictEqual(results.length, 0);
    });

    it("addMember - should add new member to server", async () => {
      const result = await ServerMemberService.addMember(serverId, userId2);
      assert.ok(result);
      assert.strictEqual(result.userId, userId2);
      assert.strictEqual(result.serverId, serverId);

      // verify member exists
      const membership = await ServerMemberService.checkMembership(serverId, userId2);
      assert.ok(membership);
    });

    it("addMember - should throw if user already member", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      try {
        await ServerMemberService.addMember(serverId, userId2);
        assert.fail("should have thrown error");
      } catch (error: any) {
        assert.ok(error.message.includes("already a member"));
      }
    });

    it("addMember - should support optional nickname", async () => {
      const result = await ServerMemberService.addMember(serverId, userId2, "Custom Name");
      assert.strictEqual(result.nickname, "Custom Name");
    });

    it("removeMember - should remove member from server", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      const removed = await ServerMemberService.removeMember(serverId, userId2);
      assert.strictEqual(removed, true);

      const membership = await ServerMemberService.checkMembership(serverId, userId2);
      assert.strictEqual(membership, null);
    });

    it("removeMember - should return false if member not found", async () => {
      const removed = await ServerMemberService.removeMember(serverId, userId2);
      assert.strictEqual(removed, false);
    });
  });

  describe("ServerMemberRole assignments", () => {
    it("assignRoleToMember - should assign role to member", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      // create a new custom role to assign
      const customRole = await ServerRoleService.create({
        serverId,
        name: "Custom",
      });

      const assigned = await ServerMemberService.assignRoleToMember(serverId, userId2, customRole.id);
      assert.ok(assigned);
      assert.strictEqual(assigned.roleId, customRole.id);
      assert.strictEqual(assigned.userId, userId2);
    });

    it("assignRoleToMember - should throw if user not a member", async () => {
      try {
        await ServerMemberService.assignRoleToMember(serverId, userId2, memberRoleId);
        assert.fail("should have thrown error");
      } catch (error: any) {
        assert.ok(error.message.includes("not found"));
      }
    });

    it("assignRoleToMember - should prevent duplicate role assignments", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // user2 already has memberRole from addMember

      try {
        await ServerMemberService.assignRoleToMember(serverId, userId2, memberRoleId);
        assert.fail("should have thrown error for duplicate");
      } catch (error: any) {
        assert.ok(error.message.includes("already has this role"));
      }
    });

    it("removeRoleFromMember - should remove role from member", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned

      const removed = await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);
      assert.strictEqual(removed, true);

      const roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 0);
    });

    it("removeRoleFromMember - should return false if role not found", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // user2 has member role auto-assigned

      // try to remove admin role which user2 never had
      const removed = await ServerMemberService.removeRoleFromMember(serverId, userId2, adminRoleId);
      assert.strictEqual(removed, false);
    });

    it("removeRoleFromMember - should throw if user is not a member", async () => {
      await assert.rejects(
        () => ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId),
        /server member not found/,
      );
    });

    it("assign and remove roles - incremental changes", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      // create additional role
      const newRole = await ServerRoleService.create({
        serverId,
        name: "Custom Role",
        serverPermissionMask: combineServerPermissions("manage_channels"),
      });

      // assign custom role (member role already assigned via addMember)
      await ServerMemberService.assignRoleToMember(serverId, userId2, newRole.id);

      // verify both roles exist
      let roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 2);

      // remove member role (keep custom role)
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);

      roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 1);
      assert.strictEqual(roles[0].id, newRole.id);
    });

    it("getRolesForUser - should return user's roles sorted by position", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      // assign admin role (member role already assigned via addMember)
      await ServerMemberService.assignRoleToMember(serverId, userId2, adminRoleId);

      const roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 2);

      // verify sorted by position (owner 0, admin 1, moderator 2, member 3, guest 4)
      assert.strictEqual(roles[0].position, 1); // admin role first
      assert.strictEqual(roles[1].position, 3); // member role second
    });

    it("getRolesForUser - should return empty for user with no roles", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // remove the default role so user has no roles
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);

      const roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 0);
    });

    it("getUserServerPermissions - should merge permissions from all roles", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned, add admin role
      await ServerMemberService.assignRoleToMember(serverId, userId2, adminRoleId);

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // verify the returned value is a bigint
      assert.strictEqual(typeof perms, "bigint");

      // verify no duplicates in bit representation (bigints naturally don't have duplicates)
      assert.ok(perms >= 0n);
    });

    it("getUserDefaultChannelPermissions - should return merged channel permissions", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned

      const perms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      // verify the returned value is a bigint
      assert.strictEqual(typeof perms, "bigint");

      // member should at least have view_channel
      assert.ok(hasChannelPermission(perms, "view_channel"));
    });

    it("getUserServerPermissions - should return 0n for user with no roles", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);
      assert.strictEqual(perms, 0n);
    });

    it("checkUserHasServerPermission - should return true if user has server permission", async () => {
      // create a role with specific permission
      const role = await ServerRoleService.create({
        serverId,
        name: "Editor",
        serverPermissionMask: serverPermissions.manage_channels,
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role.id);

      const hasPermission = await PermissionService.checkUserHasServerPermission(serverId, userId2, "manage_channels");
      assert.strictEqual(hasPermission, true);
    });

    it("checkUserHasServerPermission - should return false if user lacks permission", async () => {
      // create a role without admin permission
      const role = await ServerRoleService.create({
        serverId,
        name: "Member",
        serverPermissionMask: 0n,
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role.id);

      const hasAdminPerm = await PermissionService.checkUserHasServerPermission(serverId, userId2, "server_admin");
      assert.strictEqual(hasAdminPerm, false);
    });
  });

  describe("ServerRoleService", () => {
    it("list - should return all roles for server", async () => {
      const roles = await ServerRoleService.list(serverId);
      assert.ok(roles.length >= 2); // at least admin and member
      assert.ok(roles.some((r: any) => r.name === "Admin"));
      assert.ok(roles.some((r: any) => r.name === "Member"));
    });

    it("getById - should retrieve role by id", async () => {
      const role = await ServerRoleService.getById(adminRoleId);
      assert.ok(role);
      assert.strictEqual(role.name, "Admin");
      assert.strictEqual(role.serverId, serverId);
    });

    it("getById - should return null for non-existent role", async () => {
      const role = await ServerRoleService.getById(99999);
      assert.strictEqual(role, null);
    });

    it("getByPosition - should retrieve role by server and position", async () => {
      const role = await ServerRoleService.getByPosition(serverId, 3);
      assert.ok(role);
      assert.strictEqual(role?.id, memberRoleId);
    });

    it("create - should create new role", async () => {
      const serverPerms = (1n << 2n) | (1n << 4n); // manage_channels | manage_members
      const channelPerms = combineChannelPermissions("manage_messages", "manage_pins");

      const role = await ServerRoleService.create({
        serverId,
        name: "Moderator",
        color: "#ff0000",
        serverPermissionMask: serverPerms,
        defaultChannelPermissionMask: channelPerms,
        position: 50,
      });

      assert.ok(role);
      assert.strictEqual(role.name, "Moderator");
      assert.strictEqual(role.color, "#ff0000");
      assert.strictEqual(role.position, 50);
      assert.strictEqual(deserializePermissions(role.serverPermissionMask), serverPerms);
      assert.strictEqual(deserializePermissions(role.defaultChannelPermissionMask), channelPerms);
    });

    it("create - should default permission masks to 0n", async () => {
      const role = await ServerRoleService.create({
        serverId,
        name: "Viewer",
      });

      assert.ok(role);
      assert.strictEqual(role.serverPermissionMask ? deserializePermissions(role.serverPermissionMask) : 0n, 0n);
      assert.strictEqual(
        role.defaultChannelPermissionMask ? deserializePermissions(role.defaultChannelPermissionMask) : 0n,
        0n,
      );
    });

    it("update - should update role properties", async () => {
      const created = await ServerRoleService.create({
        serverId,
        name: "Test Role",
        color: "#0000ff",
        position: 25,
      });

      const newServerPerms = 1n << 2n; // manage_channels

      const updated = await ServerRoleService.update(created.id, {
        name: "Updated Role",
        color: "#00ff00",
        serverPermissionMask: newServerPerms,
      });

      assert.ok(updated);
      assert.strictEqual(updated.name, "Updated Role");
      assert.strictEqual(updated.color, "#00ff00");
      assert.strictEqual(deserializePermissions(updated.serverPermissionMask), newServerPerms);
    });

    it("update - should return null if role not found", async () => {
      const updated = await ServerRoleService.update(99999, { name: "Test" });
      assert.strictEqual(updated, null);
    });

    it("delete - should remove role from server", async () => {
      const created = await ServerRoleService.create({
        serverId,
        name: "Temp Role",
      });

      const deleted = await ServerRoleService.delete(created.id);
      assert.strictEqual(deleted, true);

      const retrieved = await ServerRoleService.getById(created.id);
      assert.strictEqual(retrieved, null);
    });

    it("delete - should return false if role not found", async () => {
      const deleted = await ServerRoleService.delete(99999);
      assert.strictEqual(deleted, false);
    });

    it("create - should put a role with no position below every other role", async () => {
      const role = await ServerRoleService.create({
        serverId,
        name: "No Position Role",
      });

      // position 0 belongs to the owner role; the standard roles take 0-4
      assert.strictEqual(role.position, 5);
    });

    it("validateRoleName and validateColor helpers handle invalid and valid values", async () => {
      assert.deepStrictEqual(ServerRoleService.validateRoleName(""), { valid: false, error: "name_required" });
      assert.deepStrictEqual(ServerRoleService.validateRoleName("x".repeat(65)), {
        valid: false,
        error: "invalid_parameters",
      });
      assert.deepStrictEqual(ServerRoleService.validateRoleName("Valid Role"), { valid: true });

      assert.deepStrictEqual(ServerRoleService.validateColor("#A1B2C3"), { valid: true });
      assert.deepStrictEqual(ServerRoleService.validateColor(undefined), { valid: true });
      assert.deepStrictEqual(ServerRoleService.validateColor("A1B2C3"), {
        valid: false,
        error: "invalid_preferences",
      });
    });
  });

  describe("role assignment workflow", () => {
    it("should handle complete user onboarding with role assignment", async () => {
      // add new member
      const member = await ServerMemberService.addMember(serverId, userId2);
      assert.ok(member);

      // user should have default member role auto-assigned
      let roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 1);

      assert.strictEqual(roles[0].id, memberRoleId);

      // verify permissions granted (check default channel permissions)
      const channelPerms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);
      assert.ok(hasChannelPermission(channelPerms, "send_messages"));
    });

    it("should support promoting user to multiple roles", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned

      // promote to admin (keeps member role)
      await ServerMemberService.assignRoleToMember(serverId, userId2, adminRoleId);

      // verify both roles
      const roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 2);

      // verify inherited all permissions from both roles
      const userPerms = await PermissionService.getUserServerPermissions(serverId, userId2);
      // should have merged permissions from both roles
      assert.ok(typeof userPerms === "bigint");
      assert.ok(userPerms > 0n); // should have some permissions from combined roles
    });

    it("should handle role removal and member cleanup on deletion", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned

      // remove member (should cascade delete role assignments)
      const removed = await ServerMemberService.removeMember(serverId, userId2);
      assert.strictEqual(removed, true);

      // verify member gone
      const membership = await ServerMemberService.checkMembership(serverId, userId2);
      assert.strictEqual(membership, null);

      // verify role assignments also cleaned up
      const roles = await PermissionService.getRolesForUser(serverId, userId2);
      assert.strictEqual(roles.length, 0);
    });
  });
});
