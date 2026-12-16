import { describe, it, beforeEach } from "mocha";
import assert from "node:assert/strict";

import { createTestUser } from "../helpers";

import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ServerRoleService from "../../src/services/serverRole";
import PermissionService from "../../src/services/permission";
import ChannelService from "../../src/services/channel";
import ChannelController from "../../src/controllers/channel";
import storage from "../../src/redis/redis";

import { serverPermissions, channelPermissions } from "@refract-chat/sdk";
import {
  combineServerPermissions,
  hasServerPermission,
  combineChannelPermissions,
  hasChannelPermission,
  deserializePermissions,
} from "@refract-chat/sdk";

describe("permissions system integration", () => {
  let userId1: number;
  let userId2: number;
  let userId3: number;

  let serverId: number;

  let adminRoleId: number;
  let memberRoleId: number;

  beforeEach(async () => {
    // create test users
    const user1 = await createTestUser(`user1-${Date.now()}@test.com`);
    const user2 = await createTestUser(`user2-${Date.now()}@test.com`);
    const user3 = await createTestUser(`user3-${Date.now()}@test.com`);

    userId1 = user1.id;
    userId2 = user2.id;
    userId3 = user3.id;

    // create test server
    const createdServer = await ServerService.create({
      name: "Test Server",
      description: "test server for permission system",
      createdBy: userId1,
    });

    serverId = createdServer.server.id;
    adminRoleId = createdServer.roles.admin.id;
    memberRoleId = createdServer.roles.member.id;
  });

  describe("ServerMemberService - bitmask permissions", () => {
    it("getUserServerPermissions - should return merged permissions for user with single role", async () => {
      await ServerMemberService.addMember(serverId, userId2);
      // user2 now has default member role automatically

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // member role should have basic permissions (typically 0n in test setup)
      assert.ok(typeof perms === "bigint");
    });

    it("getUserServerPermissions - should merge permissions from multiple roles", async () => {
      // create custom roles with specific permissions
      const role1 = await ServerRoleService.create({
        serverId,
        name: "Role 1",
        serverPermissionMask: serverPermissions.manage_channels,
        defaultChannelPermissionMask: 0n,
      });

      const role2 = await ServerRoleService.create({
        serverId,
        name: "Role 2",
        serverPermissionMask: serverPermissions.manage_roles,
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role1.id);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role2.id);

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);

      // should have both permissions merged
      assert.ok(hasServerPermission(perms, "manage_channels"));
      assert.ok(hasServerPermission(perms, "manage_roles"));
    });

    it("getUserDefaultChannelPermissions - should return merged channel permissions", async () => {
      const channelPerms = combineChannelPermissions("view_channel", "send_messages", "upload_files");

      const role = await ServerRoleService.create({
        serverId,
        name: "Custom Role",
        serverPermissionMask: 0n,
        defaultChannelPermissionMask: channelPerms,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role.id);

      const perms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      assert.ok(hasChannelPermission(perms, "view_channel"));
      assert.ok(hasChannelPermission(perms, "send_messages"));
      assert.ok(hasChannelPermission(perms, "upload_files"));
      assert.ok(!hasChannelPermission(perms, "manage_messages"));
    });

    it("checkUserHasServerPermission - should verify specific permission", async () => {
      const role = await ServerRoleService.create({
        serverId,
        name: "Moderator",
        serverPermissionMask: combineServerPermissions("manage_channels", "manage_members"),
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role.id);

      const hasManageChannels = await PermissionService.checkUserHasServerPermission(
        serverId,
        userId2,
        "manage_channels",
      );

      const hasManageRoles = await PermissionService.checkUserHasServerPermission(serverId, userId2, "manage_roles");

      assert.ok(hasManageChannels);
      assert.ok(!hasManageRoles);
    });

    it("should handle user with no roles", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      // remove the default member role so user has no roles
      await ServerMemberService.removeRoleFromMember(serverId, userId2, memberRoleId);

      const serverPerms = await PermissionService.getUserServerPermissions(serverId, userId2);
      const channelPerms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      assert.strictEqual(serverPerms, 0n);
      assert.strictEqual(channelPerms, 0n);
    });

    it("should track permissions with role changes", async () => {
      const role1 = await ServerRoleService.create({
        serverId,
        name: "Role 1",
        serverPermissionMask: serverPermissions.manage_channels,
        defaultChannelPermissionMask: 0n,
      });

      const role2 = await ServerRoleService.create({
        serverId,
        name: "Role 2",
        serverPermissionMask: serverPermissions.manage_roles,
        defaultChannelPermissionMask: 0n,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, role1.id);

      // check initial permissions
      let perms = await PermissionService.getUserServerPermissions(serverId, userId2);
      assert.ok(hasServerPermission(perms, "manage_channels"));
      assert.ok(!hasServerPermission(perms, "manage_roles"));

      // add second role
      await ServerMemberService.assignRoleToMember(serverId, userId2, role2.id);

      // check updated permissions
      perms = await PermissionService.getUserServerPermissions(serverId, userId2);
      assert.ok(hasServerPermission(perms, "manage_channels"));
      assert.ok(hasServerPermission(perms, "manage_roles"));

      // remove first role
      await ServerMemberService.removeRoleFromMember(serverId, userId2, role1.id);

      // check final permissions
      perms = await PermissionService.getUserServerPermissions(serverId, userId2);
      assert.ok(!hasServerPermission(perms, "manage_channels"));
      assert.ok(hasServerPermission(perms, "manage_roles"));
    });
  });

  describe("role permission masks", () => {
    it("should preserve server vs channel permissions separately", async () => {
      const serverPerms = combineServerPermissions("manage_server", "manage_channels");

      const channelPerms = combineChannelPermissions("view_channel", "send_messages");

      const role = await ServerRoleService.create({
        serverId,
        name: "Hybrid Role",
        serverPermissionMask: serverPerms,
        defaultChannelPermissionMask: channelPerms,
      });

      // verify the role was created correctly
      const retrieved = await ServerRoleService.getById(role.id);
      assert.strictEqual(deserializePermissions(retrieved.serverPermissionMask), serverPerms);
      assert.strictEqual(deserializePermissions(retrieved.defaultChannelPermissionMask), channelPerms);
    });

    it("should create admin role with full permissions", async () => {
      const fullServerPerms = serverPermissions.server_admin;
      const fullChannelPerms = combineChannelPermissions(
        "view_channel",
        "send_messages",
        "upload_files",
        "manage_messages",
        "manage_pins",
        "connect",
        "speak",
        "video",
        "stream",
        "mute_members",
        "deafen_members",
        "move_members",
      );

      const adminRole = await ServerRoleService.create({
        serverId,
        name: "Super Admin",
        serverPermissionMask: fullServerPerms,
        defaultChannelPermissionMask: fullChannelPerms,
      });

      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.assignRoleToMember(serverId, userId2, adminRole.id);

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);
      assert.ok(hasServerPermission(perms, "server_admin"));
    });

    it("should create mod role with limited permissions", async () => {
      const modServerPerms = combineServerPermissions("manage_channels", "manage_members");

      const modChannelPerms = combineChannelPermissions("view_channel", "send_messages", "manage_messages");

      const modRole = await ServerRoleService.create({
        serverId,
        name: "Moderator",
        serverPermissionMask: modServerPerms,
        defaultChannelPermissionMask: modChannelPerms,
      });

      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned
      // assign moderator role as well
      await ServerMemberService.assignRoleToMember(serverId, userId2, modRole.id);

      const serverPerms = await PermissionService.getUserServerPermissions(serverId, userId2);
      const channelPerms = await PermissionService.getUserDefaultChannelPermissions(serverId, userId2);

      // should have mod server permissions
      assert.ok(hasServerPermission(serverPerms, "manage_channels"));
      assert.ok(hasServerPermission(serverPerms, "manage_members"));
      assert.ok(!hasServerPermission(serverPerms, "manage_roles"));

      // should have mod channel permissions
      assert.ok(hasChannelPermission(channelPerms, "view_channel"));
      assert.ok(hasChannelPermission(channelPerms, "send_messages"));
      assert.ok(hasChannelPermission(channelPerms, "manage_messages"));
      assert.ok(!hasChannelPermission(channelPerms, "manage_pins"));
    });
  });

  describe("permission inheritance and defaults", () => {
    it("should initialize roles with default permissions", async () => {
      // get the default member role created by ServerService.create
      const memberRole = await ServerRoleService.getById(memberRoleId);

      // member role should have some default channel permissions
      const channelPerms = memberRole.defaultChannelPermissionMask
        ? deserializePermissions(memberRole.defaultChannelPermissionMask)
        : 0n;
      assert.ok(hasChannelPermission(channelPerms, "view_channel"));
    });

    it("should handle position-based role hierarchy", async () => {
      const adminRole = await ServerRoleService.getById(adminRoleId);
      const memberRole = await ServerRoleService.getById(memberRoleId);

      // admin should have lower position (higher priority in hierarchy)
      assert.ok(adminRole.position <= memberRole.position);
    });
  });

  describe("no-permission users", () => {
    it("should have zero permissions for user with no roles", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      const perms = await PermissionService.getUserServerPermissions(serverId, userId2);
      assert.strictEqual(perms, 0n);
    });

    it("should not have access to restricted actions", async () => {
      await ServerMemberService.addMember(serverId, userId2);

      const hasAccess = await PermissionService.checkUserHasServerPermission(serverId, userId2, "manage_channels");

      assert.ok(!hasAccess);
    });
  });

  // -----------------------------------------------------------------------
  // PermissionCacheService behavior
  // -----------------------------------------------------------------------
  describe("permission cache behaviour", () => {
    it("external cache keys track PermissionService results", async function () {
      await ServerMemberService.addMember(serverId, userId2);
      // user2 now has the default member role automatically

      // clear any lingering cache from earlier tests
      await storage.permissionCache.invalidateServerMember(serverId, userId2);

      // call the service to populate the cache
      const direct = await PermissionService.getUserServerPermissions(serverId, userId2);

      // now check that the cache was populated with the same value
      const cached = await storage.permissionCache.getServerPermissions(serverId, userId2);
      assert.strictEqual(cached, direct);
    });

    it("channel permission lookup fails closed when its cache is unavailable", async () => {
      const channel = await ChannelService.create({
        serverId,
        name: "test",
        type: "SERVER_TEXT",
        createdBy: userId1,
      });

      await ServerMemberService.addMember(serverId, userId2);
      const original = storage.permissionCache.getChannelPermissions;
      const outage = new Error("permission cache unavailable");
      let calls = 0;
      storage.permissionCache.getChannelPermissions = async () => {
        calls++;
        throw outage;
      };
      try {
        await assert.rejects(PermissionService.getUserChannelPermissions(channel.id, userId2), (err) => err === outage);
        assert.equal(calls, 1, "the permission lookup must actually exercise the failed cache");
      } finally {
        storage.permissionCache.getChannelPermissions = original;
      }
    });

    // what the cache answers, rather than its keys: invalidation moves entries
    // out of reach by revision instead of deleting them
    const cache = () => storage.permissionCache;

    it("invalidateServerMember should stop the cached mask being read", async function () {
      await storage.connect();

      const userId = userId2;
      await ServerMemberService.addMember(serverId, userId);
      // member role auto-assigned

      // prime the cache via service
      await PermissionService.getUserServerPermissions(serverId, userId);
      assert.notEqual(await cache().getServerPermissions(serverId, userId), null, "cached after prime");

      await PermissionService.invalidateServerMember(serverId, userId);
      assert.equal(await cache().getServerPermissions(serverId, userId), null, "not read after invalidation");
    });

    it("invalidateRolePermissions should clear all affected server and channel keys", async function () {
      await storage.connect();

      // add two users with the same role, prime both caches
      const userA = userId2;
      const userB = userId3;
      await ServerMemberService.addMember(serverId, userId2);
      await ServerMemberService.addMember(serverId, userB);
      // both have member role auto-assigned

      await PermissionService.getUserServerPermissions(serverId, userA);
      await PermissionService.getUserServerPermissions(serverId, userB);

      // also create a channel and prime channel perms so keys exist
      const channel = await ChannelService.create({
        serverId,
        name: "cache-test",
        type: "SERVER_TEXT",
        createdBy: userId1,
      });
      await PermissionService.getUserChannelPermissions(channel.id, userA);
      await PermissionService.getUserChannelPermissions(channel.id, userB);

      // ensure they are cached
      const cached = () =>
        Promise.all([
          cache().getServerPermissions(serverId, userA),
          cache().getServerPermissions(serverId, userB),
          cache().getChannelPermissions(serverId, channel.id, userA),
          cache().getChannelPermissions(serverId, channel.id, userB),
        ]);
      assert.ok((await cached()).every((mask) => mask !== null));

      await PermissionService.invalidateRolePermissions(serverId, memberRoleId);

      assert.ok((await cached()).every((mask) => mask === null));
    });

    it("invalidateChannelPermissions should clear only that channel's keys", async function () {
      await storage.connect();

      const userId = userId2;
      await ServerMemberService.addMember(serverId, userId);
      // member role auto-assigned

      const chan1 = await ChannelService.create({
        serverId,
        name: "chan1",
        type: "SERVER_TEXT",
        createdBy: userId1,
      });
      const chan2 = await ChannelService.create({
        serverId,
        name: "chan2",
        type: "SERVER_TEXT",
        createdBy: userId1,
      });

      await PermissionService.getUserChannelPermissions(chan1.id, userId);
      await PermissionService.getUserChannelPermissions(chan2.id, userId);

      assert.notEqual(await cache().getChannelPermissions(serverId, chan1.id, userId), null);
      assert.notEqual(await cache().getChannelPermissions(serverId, chan2.id, userId), null);

      await PermissionService.invalidateChannelPermissions(serverId, chan1.id);
      assert.equal(await cache().getChannelPermissions(serverId, chan1.id, userId), null);
      assert.notEqual(await cache().getChannelPermissions(serverId, chan2.id, userId), null);
    });
  });

  // -----------------------------------------------------------------------
  // controller response shape
  // -----------------------------------------------------------------------
  describe("ChannelController.getChannelMembers grading", () => {
    it("should include permissions and roles in the response", async () => {
      const channel = await ChannelService.create({
        serverId,
        name: "member-test",
        type: "SERVER_TEXT",
        createdBy: userId1,
      });
      await ServerMemberService.addMember(serverId, userId2);
      // member role auto-assigned

      const req: any = { params: { channelId: channel.id }, user: { id: userId1 } };
      const res: any = {};
      res.status = function (code) {
        this.statusCode = code;
        return this;
      };
      res.json = function (body) {
        this.body = body;
        return this;
      };
      await ChannelController.getChannelMembers(req, res, (err: any) => {
        if (err) throw err;
      });

      assert.strictEqual(res.body.success, true);
      assert.ok(Array.isArray(res.body.members));
      assert.ok(res.body.permissions && typeof res.body.permissions.byMemberId === "object");
      assert.ok(Array.isArray(res.body.roles));
    });
  });
});
