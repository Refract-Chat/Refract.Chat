import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { hasServerPermission } from "@refract-chat/sdk";

import storage from "../../src/redis/redis";
import PermissionCacheStore from "../../src/redis/permissionCache";
import PermissionService from "../../src/services/permission";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import { createTestUser } from "../helpers";
import database from "../../models";

describe("permission cache revisions", () => {
  for (const kind of ["member", "role", "channel", "server"] as const) {
    it(`${kind} invalidation refuses a late cache write from another worker`, async () => {
      const reader = new PermissionCacheStore(storage);
      const writer = new PermissionCacheStore(storage);
      const serverRevision = await reader.getServerRevision(1, 10);
      const channelRevision = await reader.getChannelRevision(1, 20, 10);
      const otherChannelRevision = await reader.getChannelRevision(1, 21, 10);
      const otherMemberRevision = await reader.getChannelRevision(1, 20, 11);
      const otherServerRevision = await reader.getChannelRevision(2, 20, 10);
      await reader.setServerPermissions(1, 10, 1n, serverRevision);
      await reader.setChannelPermissions(1, 20, 10, 1n, channelRevision);

      if (kind === "member") await writer.invalidateServerMember(1, 10);
      if (kind === "role") await writer.invalidateRolePermissions(1, 30);
      if (kind === "channel") await writer.invalidateChannelPermissions(1, 20);
      if (kind === "server") await writer.invalidateServer(1);

      assert.equal(await reader.setChannelPermissions(1, 20, 10, 0n, channelRevision), false);
      assert.equal(await writer.getChannelPermissions(1, 20, 10), null);
      assert.equal(await reader.setServerPermissions(1, 10, 0n, serverRevision), kind === "channel");
      assert.equal(await reader.setChannelPermissions(1, 21, 10, 1n, otherChannelRevision), kind === "channel");
      assert.equal(await reader.setChannelPermissions(1, 20, 11, 1n, otherMemberRevision), kind === "member");
      assert.equal(await reader.setChannelPermissions(2, 20, 10, 1n, otherServerRevision), true);

      const current = await writer.getChannelRevision(1, 20, 10);
      assert.equal(await writer.setChannelPermissions(1, 20, 10, 2n, current), true);
      assert.equal(await reader.getChannelPermissions(1, 20, 10), 2n);
    });
  }

  it("does not trust cache entries left by an older unversioned backend", async () => {
    await storage.putRedis("server_perm:1:10", { serverPermissionMask: "1" });
    await storage.putRedis("channel_perm:1:20:10", { channelPermissionMask: "1" });
    assert.equal(await storage.permissionCache.getServerPermissions(1, 10), null);
    assert.equal(await storage.permissionCache.getChannelPermissions(1, 20, 10), null);
  });

  it("recalculates a server permission response overtaken by role revocation", async () => {
    const owner = await createTestUser("cache-owner@test.com");
    const member = await createTestUser("cache-member@test.com");
    const created = await ServerService.create({ name: "Cache revocation", createdBy: owner.id });
    const serverId = created.server.id;
    await ServerMemberService.addMember(serverId, member.id);
    await ServerMemberService.assignRoleToMember(serverId, member.id, created.roles.admin.id);

    let signalStarted!: () => void;
    let releaseWrite!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const cache = storage.permissionCache;
    const original = cache.setServerPermissions;
    let held = false;
    cache.setServerPermissions = async (...args: Parameters<typeof original>) => {
      if (!held && args[0] === serverId && args[1] === member.id) {
        held = true;
        signalStarted();
        await release;
      }
      return original.apply(cache, args);
    };
    const reading = PermissionService.getUserServerPermissions(serverId, member.id);
    try {
      await started;
      await ServerMemberService.removeRoleFromMember(serverId, member.id, created.roles.admin.id);
      releaseWrite();
      assert.equal(hasServerPermission(await reading, "server_admin"), false);
      assert.equal(
        hasServerPermission(await PermissionService.getUserServerPermissions(serverId, member.id), "server_admin"),
        false,
      );
    } finally {
      releaseWrite();
      await reading.catch(() => undefined);
      cache.setServerPermissions = original;
    }
  });

  it("does not cache pre-change channel privacy under a newer revision", async () => {
    const owner = await createTestUser("privacy-owner@test.com");
    const member = await createTestUser("privacy-member@test.com");
    const created = await ServerService.create({ name: "Private transition", createdBy: owner.id });
    const serverId = created.server.id;
    const channelId = created.channels.text.id;
    await ServerMemberService.addMember(serverId, member.id);

    let signalStarted!: () => void;
    let releaseRead!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const original = database.Channel.findByPk;
    let held = false;
    database.Channel.findByPk = async function (...args: any[]) {
      const row = await original.apply(this, args);
      if (!held && Number(args[0]) === channelId) {
        held = true;
        signalStarted();
        await release;
      }
      return row;
    };
    const reading = PermissionService.getUserChannelPermissions(channelId, member.id);
    try {
      await started;
      await database.Channel.update({ isPrivate: true }, { where: { id: channelId } });
      await PermissionService.invalidateChannelPermissions(serverId, channelId);
      releaseRead();
      assert.equal(await reading, 0n);
      assert.equal(await storage.permissionCache.getChannelPermissions(serverId, channelId, member.id), 0n);
    } finally {
      releaseRead();
      await reading.catch(() => undefined);
      database.Channel.findByPk = original;
    }
  });
});
