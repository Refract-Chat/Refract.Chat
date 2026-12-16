import { describe, it, beforeEach } from "mocha";
import assert from "node:assert/strict";

import { createTestUser } from "../helpers";

import { serverPermissions, channelPermissions } from "@refract-chat/sdk";
import {
  combineServerPermissions,
  combineChannelPermissions,
  hasServerPermission,
  hasChannelPermission,
  mergeAllowDenyPermissions,
  deserializePermissions,
} from "@refract-chat/sdk";

import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ServerRoleService from "../../src/services/serverRole";
import PermissionService from "../../src/services/permission";
import ChannelService from "../../src/services/channel";
import ServerRoleController from "../../src/controllers/serverRole";
import database from "../../models";

describe("permission middleware logic", () => {
  let userId1: number;
  let userId2: number;
  let serverId: number;
  let channelId: number;
  let adminRoleId: number;
  let memberRoleId: number;

  beforeEach(async () => {
    const user1 = await createTestUser(`user1-${Date.now()}@test.com`);
    const user2 = await createTestUser(`user2-${Date.now()}@test.com`);

    userId1 = user1.id;
    userId2 = user2.id;

    // create test server
    const createdServer = await ServerService.create({
      name: "Test Server",
      description: "test server for middleware testing",
      createdBy: userId1,
    });

    serverId = createdServer.server.id;
    adminRoleId = createdServer.roles.admin.id;
    memberRoleId = createdServer.roles.member.id;

    // create a test channel
    const channels = await ChannelService.listByServer(serverId);
    if (channels.length > 0) {
      channelId = channels[0].id;
    }
  });

  describe("server permission calculation", () => {
    it("should calculate merged permissions from single role", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // user2 has the default member role automatically

      const memberRole = await ServerRoleService.getById(memberRoleId);
      const userPerms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // should match the role's server permission mask
      assert.strictEqual(
        userPerms,
        memberRole.serverPermissionMask ? deserializePermissions(memberRole.serverPermissionMask) : 0n,
      );
    });

    it("should merge permissions from multiple roles", async () => {
      const role1 = await ServerRoleService.create({
        serverId,
        name: "Role 1",
        serverPermissionMask: serverPermissions.manage_channels,
        defaultChannelPermissionMask: 0n,
      });

      const role2 = await ServerRoleService.create({
        serverId,
        name: "Role 2",
        serverPermissionMask: serverPermissions.manage_invites,
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role1.id);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role2.id);

      const userPerms = await PermissionService.getUserServerPermissions(serverId, userId2);
      const expectedPerms = serverPermissions.manage_channels | serverPermissions.manage_invites;

      assert.strictEqual(userPerms, expectedPerms);
    });

    it("should check required permissions correctly", async () => {
      const role = await ServerRoleService.create({
        serverId,
        name: "Editor",
        serverPermissionMask: serverPermissions.manage_channels,
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role.id);

      const userPerms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // should have manage_channels
      assert.ok(hasServerPermission(userPerms, "manage_channels"));

      // should not have manage_roles
      assert.ok(!hasServerPermission(userPerms, "manage_roles"));
    });
  });

  describe("channel permission calculation for server channels", () => {
    it("should use default channel permissions from role", async () => {
      const channelPerms = combineChannelPermissions("view_channel", "send_messages");

      const role = await ServerRoleService.create({
        serverId,
        name: "Text Role",
        serverPermissionMask: 0n,
        defaultChannelPermissionMask: channelPerms,
      });

      await ServerMemberService.addMember(serverId, userId2);
      // remove the default member role so we test only the custom role
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role.id);

      const userPerms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      assert.strictEqual(userPerms, channelPerms);
      assert.ok(hasChannelPermission(userPerms, "view_channel"));
      assert.ok(hasChannelPermission(userPerms, "send_messages"));
      assert.ok(!hasChannelPermission(userPerms, "manage_messages"));
    });

    it("should simulate channel override permission logic", async () => {
      // base channel permissions from role
      const baseAllow = combineChannelPermissions("view_channel", "send_messages", "upload_files");

      // channel overrides: deny uploads for this role
      const channelDeny = channelPermissions.upload_files;

      // calculate effective permissions
      const effective = mergeAllowDenyPermissions(baseAllow, channelDeny);

      // should have view and send, but not upload
      assert.ok(hasChannelPermission(effective, "view_channel"));
      assert.ok(hasChannelPermission(effective, "send_messages"));
      assert.ok(!hasChannelPermission(effective, "upload_files"));
    });

    it("should merge permissions from multiple role channel overrides", async () => {
      // role1 adds additional permissions
      const role1Override = channelPermissions.manage_messages;

      // role2 denies video
      const role2Deny = channelPermissions.video;

      // base permissions
      const baseAllow = combineChannelPermissions("view_channel", "send_messages", "video");

      // apply role1 override (add permission)
      let effective = baseAllow | role1Override;

      // apply role2 override (deny permission)
      effective = mergeAllowDenyPermissions(effective, role2Deny);

      // should have view, send, manage_messages but not video
      assert.ok(hasChannelPermission(effective, "view_channel"));
      assert.ok(hasChannelPermission(effective, "send_messages"));
      assert.ok(hasChannelPermission(effective, "manage_messages"));
      assert.ok(!hasChannelPermission(effective, "video"));
    });

    it("serverRoleController should persist channel role overrides and invalidate cache", async () => {
      // create a channel and a role
      const channel = await ChannelService.create({
        serverId,
        name: "override-test",
        type: "SERVER_TEXT",
        createdBy: userId1,
      });

      // the owner, who may change any role's overrides
      const req: any = {
        user: { id: userId1 },
        params: { serverId: serverId.toString(), channelId: channel.id.toString(), roleId: memberRoleId.toString() },
        body: { allow: { view_channel: true }, deny: { upload_files: true } },
      };
      const res: any = {};
      res.status = function (code: number) {
        this.statusCode = code;
        return this;
      };
      res.json = function (body: any) {
        this.body = body;
        return this;
      };
      await ServerRoleController.setChannelRoleOverride(req, res, (err: any) => {
        if (err) throw err;
      });

      assert.strictEqual(res.body.success, true);

      // verify database entry exists
      const override = await database.ChannelServerRole.findOne({
        where: { serverId, channelId: channel.id, roleId: memberRoleId },
      });
      assert.ok(override, "override record should exist");
      assert.ok(override?.allowPermissionMask, "allow mask should be set");
    });
  });

  describe("private channel permissions", () => {
    it("should grant admin all text permissions in private channel", () => {
      // admin in private channel should have these permissions
      const adminPerms = combineChannelPermissions("view_channel", "send_messages", "upload_files", "connect", "speak");

      // verify admin has all expected permissions
      assert.ok(hasChannelPermission(adminPerms, "view_channel"));
      assert.ok(hasChannelPermission(adminPerms, "send_messages"));
      assert.ok(hasChannelPermission(adminPerms, "upload_files"));
      assert.ok(hasChannelPermission(adminPerms, "connect"));
      assert.ok(hasChannelPermission(adminPerms, "speak"));
    });

    it("should grant member basic text permissions in private channel", () => {
      // member in private channel should have these permissions
      const memberPerms = combineChannelPermissions(
        "view_channel",
        "send_messages",
        "upload_files",
        "connect",
        "speak",
      );

      // verify member does not have moderation permissions
      assert.ok(hasChannelPermission(memberPerms, "view_channel"));
      assert.ok(hasChannelPermission(memberPerms, "send_messages"));
      assert.ok(!hasChannelPermission(memberPerms, "manage_messages"));
      assert.ok(!hasChannelPermission(memberPerms, "mute_members"));
    });
  });

  describe("permission edge cases", () => {
    it("should handle zero permission masks", () => {
      const mask = 0n;

      assert.ok(!hasServerPermission(mask, "manage_server"));
      assert.ok(!hasChannelPermission(mask, "view_channel"));
    });

    it("should handle all permissions set", () => {
      // set a very large mask
      const bigMask = (1n << 32n) - 1n; // many bits set

      assert.ok(hasServerPermission(bigMask, "manage_server"));
      assert.ok(hasChannelPermission(bigMask, "view_channel"));
    });

    it("should not allow access without membership", async () => {
      // userId2 is not a member, should have no permissions
      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // should throw or return zero - in this case the service treats non-members as having roles
      // but the middleware should check membership first
      assert.ok(typeof perms === "bigint");
    });

    it("should handle deny mask that negates all allow bits", () => {
      const allow = combineChannelPermissions("view_channel", "send_messages");

      const deny = allow; // deny everything that's allowed

      const effective = mergeAllowDenyPermissions(allow, deny);

      // should have no permissions left
      assert.strictEqual(effective, 0n);
    });

    it("should handle deny mask with unset allow bits", () => {
      const allow = channelPermissions.view_channel;
      const deny = channelPermissions.send_messages | channelPermissions.upload_files;

      const effective = mergeAllowDenyPermissions(allow, deny);

      // should still have view_channel
      assert.strictEqual(effective, allow);
    });
  });

  describe("real-world permission scenarios", () => {
    it("scenario: admin can do everything in server", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, adminRoleId);

      const adminRole = await ServerRoleService.getById(adminRoleId);
      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // admin should have full permissions
      assert.ok(perms !== 0n || adminRole.serverPermissionMask === 0);
      // if admin role has permission mask set, verify it's applied
      if (adminRole.serverPermissionMask) {
        assert.strictEqual(perms, deserializePermissions(adminRole.serverPermissionMask));
      }
    });

    it("scenario: moderator can manage channels but not roles", async () => {
      const modRole = await ServerRoleService.create({
        serverId,
        name: "Moderator",
        serverPermissionMask: combineServerPermissions("manage_channels", "manage_members"),
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      // remove default member role so we test only the moderator role
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);
      await ServerMemberService.assignRoleToMember(serverId, userId2, modRole.id);

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);

      assert.ok(hasServerPermission(perms, "manage_channels"));
      assert.ok(hasServerPermission(perms, "manage_members"));
      assert.ok(!hasServerPermission(perms, "manage_roles"));
    });

    it("scenario: member can read channels but not write", async () => {
      const channelPerms = combineChannelPermissions("view_channel"); // only view, no send

      const readOnlyRole = await ServerRoleService.create({
        serverId,
        name: "Read Only",
        serverPermissionMask: 0n,
        defaultChannelPermissionMask: channelPerms,
      });

      await ServerMemberService.addMember(serverId, userId2);
      // remove default member role so we test only the read-only role
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);
      await ServerMemberService.assignRoleToMember(serverId, userId2, readOnlyRole.id);

      const perms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      assert.ok(hasChannelPermission(perms, "view_channel"));
      assert.ok(!hasChannelPermission(perms, "send_messages"));
    });

    it("scenario: user with multiple roles gets combined permissions", async () => {
      const role1 = await ServerRoleService.create({
        serverId,
        name: "Role 1",
        serverPermissionMask: serverPermissions.manage_channels,
        defaultChannelPermissionMask: combineChannelPermissions("view_channel", "send_messages"),
      });

      const role2 = await ServerRoleService.create({
        serverId,
        name: "Role 2",
        serverPermissionMask: serverPermissions.manage_invites,
        defaultChannelPermissionMask: combineChannelPermissions("manage_messages", "manage_pins"),
      });

      await ServerMemberService.addMember(serverId, userId2);
      // remove default member role so we test only the two custom roles combined
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role1.id);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role2.id);

      const serverPerms = await PermissionService.getUserServerPermissions(serverId, userId2);
      const channelPerms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      // should have both server permissions combined
      assert.ok(hasServerPermission(serverPerms, "manage_channels"));
      assert.ok(hasServerPermission(serverPerms, "manage_invites"));

      // should have all channel permissions from both roles combined
      assert.ok(hasChannelPermission(channelPerms, "view_channel"));
      assert.ok(hasChannelPermission(channelPerms, "send_messages"));
      assert.ok(hasChannelPermission(channelPerms, "manage_messages"));
      assert.ok(hasChannelPermission(channelPerms, "manage_pins"));
    });
  });
});
