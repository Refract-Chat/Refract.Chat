import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { apiFetch, createTestServer, createTestUser } from "../helpers";
import UserService from "../../src/services/user";
import database from "../../models";
import ServerService from "../../src/services/server";
import MediaService from "../../src/services/media";
import MessageService from "../../src/services/message";
import TokenService from "../../src/services/token";
import SocketService from "../../src/services/socket";
import redisStorage from "../../src/redis/redis";
import { TINY_PNG } from "../images";
import { generateGuid } from "../../src/lib/utils";
import { FriendshipStatus } from "@refract-chat/sdk";

let httpServer: http.Server;
let baseUrl: string;

let admin: { id: number; guid: string; username: string; token: string };
let mod: { id: number; guid: string; username: string; token: string };
let user: { id: number; guid: string; username: string; token: string };
let target: { id: number; guid: string; username: string; token: string };
let adminTarget: { id: number; guid: string; username: string; token: string };

describe("admin api role updates", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    const suffix = Date.now().toString();
    admin = await createTestUser(`admin-${suffix}@test.com`);
    mod = await createTestUser(`mod-${suffix}@test.com`);
    user = await createTestUser(`user-${suffix}@test.com`);
    target = await createTestUser(`target-${suffix}@test.com`);
    adminTarget = await createTestUser(`admin-target-${suffix}@test.com`);

    await UserService.setInstanceRole(admin.id, "ADMIN");
    await UserService.setInstanceRole(mod.id, "MOD");
    await UserService.setInstanceRole(adminTarget.id, "ADMIN");
  });

  it("should deny admin routes for regular users", async () => {
    const { res, json } = await apiFetch(baseUrl, `/admin/users/${target.guid}/role`, {
      method: "POST",
      token: user.token,
      body: { newRole: "MOD" },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("should block MOD from assigning ADMIN", async () => {
    const { res, json } = await apiFetch(baseUrl, `/admin/users/${target.guid}/role`, {
      method: "POST",
      token: mod.token,
      body: { newRole: "ADMIN" },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
    assert.strictEqual(await UserService.getInstanceRole(target.id), "USER");
  });

  it("should block MOD from changing an ADMIN user", async () => {
    const { res, json } = await apiFetch(baseUrl, `/admin/users/${adminTarget.guid}/role`, {
      method: "POST",
      token: mod.token,
      body: { newRole: "MOD" },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
    assert.strictEqual(await UserService.getInstanceRole(adminTarget.id), "ADMIN");
  });

  it("should allow MOD to assign MOD to non-admin users", async () => {
    const { res } = await apiFetch(baseUrl, `/admin/users/${target.guid}/role`, {
      method: "POST",
      token: mod.token,
      body: { newRole: "MOD" },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(await UserService.getInstanceRole(target.id), "MOD");
  });

  it("should allow ADMIN to assign ADMIN", async () => {
    const { res } = await apiFetch(baseUrl, `/admin/users/${target.guid}/role`, {
      method: "POST",
      token: admin.token,
      body: { newRole: "ADMIN" },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(await UserService.getInstanceRole(target.id), "ADMIN");
  });

  it("reports each user's instance role to admins", async () => {
    const { res, json } = await apiFetch(baseUrl, "/admin/users", { token: admin.token });

    assert.strictEqual(res.status, 200);
    const roleOf = (id: number) => json.users.find((listed: any) => listed.id === id)?.instanceRole;
    assert.strictEqual(roleOf(adminTarget.id), "ADMIN");
    assert.strictEqual(roleOf(mod.id), "MOD");
    assert.strictEqual(roleOf(target.id), "USER");

    const { json: promoted } = await apiFetch(baseUrl, `/admin/users/${target.guid}/role`, {
      method: "POST",
      token: admin.token,
      body: { newRole: "ADMIN" },
    });
    assert.strictEqual(promoted.user.instanceRole, "ADMIN");
  });

  it("applies bulk roles and revokes denied sessions", async () => {
    const { res, json } = await apiFetch(baseUrl, "/admin/users/bulk/role", {
      method: "POST",
      token: mod.token,
      body: { userGuids: [user.guid, target.guid], newRole: "DENIED" },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      json.users.map((entry) => entry.instanceRole),
      ["DENIED", "DENIED"],
    );
    assert.equal(await TokenService.validate(target.token), null);
    assert.equal(await TokenService.validate(user.token), null);
  });

  it("rejects invalid selections and missing targets without partially changing roles", async () => {
    for (const userGuids of [
      [],
      [target.guid, target.guid],
      [target.guid, "2"],
      [target.guid, target.id],
      [target.guid, "user:test.local:nobody"],
      Array.from({ length: 101 }, (_, i) => `user:test.local:${i}`),
    ]) {
      const { res } = await apiFetch(baseUrl, "/admin/users/bulk/role", {
        method: "POST",
        token: admin.token,
        body: { userGuids, newRole: "MOD" },
      });
      assert.ok([400, 404].includes(res.status));
      assert.equal(await UserService.getInstanceRole(target.id), "USER");
    }
  });

  it("rejects a moderator's entire batch when it contains an admin or assigns ADMIN", async () => {
    for (const [userGuids, newRole] of [
      [[target.guid, adminTarget.guid], "USER"],
      [[target.guid, user.guid], "ADMIN"],
    ]) {
      const { res } = await apiFetch(baseUrl, "/admin/users/bulk/role", {
        method: "POST",
        token: mod.token,
        body: { userGuids, newRole },
      });
      assert.equal(res.status, 403);
      assert.equal(await UserService.getInstanceRole(target.id), "USER");
      assert.equal(await UserService.getInstanceRole(adminTarget.id), "ADMIN");
    }
  });

  it("preserves the last administrator through single and bulk role endpoints", async () => {
    const bulk = await apiFetch(baseUrl, "/admin/users/bulk/role", {
      method: "POST",
      token: admin.token,
      body: { userGuids: [admin.guid, adminTarget.guid], newRole: "USER" },
    });
    assert.equal(bulk.res.status, 400);
    await UserService.setInstanceRole(adminTarget.id, "USER");
    const single = await apiFetch(baseUrl, `/admin/users/${admin.guid}/role`, {
      method: "POST",
      token: admin.token,
      body: { newRole: "USER" },
    });
    assert.equal(single.res.status, 400);
    assert.equal(await UserService.getInstanceRole(admin.id), "ADMIN");
    await assert.rejects(() => UserService.deleteUserAccount(admin.id), /at least one/);
  });

  it("serializes competing administrator demotions so one admin always remains", async () => {
    const results = await Promise.all([
      apiFetch(baseUrl, `/admin/users/${admin.guid}/role`, {
        method: "POST",
        token: admin.token,
        body: { newRole: "USER" },
      }),
      apiFetch(baseUrl, `/admin/users/${adminTarget.guid}/role`, {
        method: "POST",
        token: adminTarget.token,
        body: { newRole: "USER" },
      }),
    ]);
    assert.equal(results.filter(({ res }) => res.status === 200).length, 1);
    assert.equal(await database.User.count({ where: { instanceRole: "ADMIN" } }), 1);
  });

  it("limits deletion to admins and refuses self deletion", async () => {
    for (const token of [mod.token, user.token]) {
      const single = await apiFetch(baseUrl, `/admin/users/${target.guid}`, { method: "DELETE", token });
      const bulk = await apiFetch(baseUrl, "/admin/users/bulk/delete", {
        method: "POST",
        token,
        body: { userGuids: [target.guid] },
      });
      assert.equal(single.res.status, 403);
      assert.equal(bulk.res.status, 403);
    }
    const self = await apiFetch(baseUrl, "/admin/users/bulk/delete", {
      method: "POST",
      token: admin.token,
      body: { userGuids: [target.guid, admin.guid] },
    });
    assert.equal(self.res.status, 400);
    assert.ok(await database.User.findByPk(target.id));
  });

  it("preflights all deletions and requires server ownership transfer", async () => {
    await ServerService.create({ name: "Owned", createdBy: target.id });
    const owned = await apiFetch(baseUrl, "/admin/users/bulk/delete", {
      method: "POST",
      token: admin.token,
      body: { userGuids: [user.guid, target.guid] },
    });
    assert.equal(owned.res.status, 400);
    assert.match(owned.json.error.message, /ownership/i);
    assert.ok(await database.User.findByPk(user.id));
    const missing = await apiFetch(baseUrl, "/admin/users/bulk/delete", {
      method: "POST",
      token: admin.token,
      body: { userGuids: [user.guid, "user:test.local:nobody"] },
    });
    assert.equal(missing.res.status, 404);
    assert.ok(await database.User.findByPk(user.id));
  });

  it("deletes accounts and personal records while retaining shared messages, attachments, emoji, pins and polls", async () => {
    const created = await ServerService.create({ name: "Shared", createdBy: admin.id });
    const channelId = created.channels.text.id;
    const media = await MediaService.createPendingMedia(target.id, "user_icon", TINY_PNG, "shared.png");
    await UserService.updateUserMedia(target.id, { icon: media.id });
    await UserService.updateUserMedia(user.id, { icon: media.id });
    const message = await MessageService.create({
      channelId,
      createdBy: target.id,
      content: "Keep this",
      mediaIds: [media.id],
    });
    const pin = await database.ChannelPin.create({ channelId, messageId: message.id, createdBy: target.id });
    const pack = await database.EmojiPack.create({
      guid: generateGuid("pack"),
      name: "Shared",
      slug: "shared",
      createdBy: target.id,
    });
    const emoji = await database.CustomEmoji.create({
      guid: generateGuid("emoji"),
      name: "shared",
      serverId: 0,
      packId: pack.id,
      mediaId: media.id,
      createdBy: target.id,
    });
    const poll = await database.Poll.create({
      messageId: message.id,
      channelId,
      createdBy: target.id,
      question: "Keep?",
      options: [
        { id: 1, text: "Yes" },
        { id: 2, text: "No" },
      ],
      endsAt: new Date(Date.now() + 60000),
    });
    await database.PollVote.create({ pollId: poll.id, channelId, userId: target.id, optionId: 1 });
    await database.UserProfile.create({ userId: target.id, bio: "Remove me" });
    await database.UserActionCount.create({ userId: target.id, action: "buzz", count: 1 });
    await database.ServerMember.create({ serverId: created.server.id, userId: target.id });
    await database.ServerInvite.create({
      serverId: created.server.id,
      inviterId: target.id,
      inviteeId: user.id,
      messageId: message.id,
    });
    await database.ServerInvite.create({ serverId: created.server.id, inviterId: user.id, inviteeId: target.id });
    await database.Message.update({ inviteStatus: "pending" }, { where: { id: message.id } });
    await redisStorage.userLive.setUserLive(target.id, await UserService.getUserWithStandardFields(target.id));
    const { res, json } = await apiFetch(baseUrl, `/admin/users/${target.guid}`, {
      method: "DELETE",
      token: admin.token,
    });
    assert.equal(res.status, 200, JSON.stringify(json));
    assert.deepEqual(json.deletedUserIds, [target.id]);
    assert.equal(await database.User.findByPk(target.id), null);
    assert.equal(await database.UserToken.count({ where: { userId: target.id } }), 0);
    assert.equal(await database.UserAuthMethod.count({ where: { userId: target.id } }), 0);
    assert.equal(await database.UserProfile.count({ where: { userId: target.id } }), 0);
    assert.equal(await database.UserActionCount.count({ where: { userId: target.id } }), 0);
    assert.equal(await database.ServerMember.count({ where: { userId: target.id } }), 0);
    assert.equal(await database.PollVote.count({ where: { userId: target.id } }), 0);
    assert.equal(await database.ServerInvite.count(), 0);
    assert.equal(await redisStorage.userLive.getUserLive(target.id), null);
    assert.equal(await TokenService.validate(target.token), null);
    const savedMessage = await database.Message.findByPk(message.id);
    assert.equal(savedMessage.content, "Keep this");
    assert.equal(savedMessage.createdBy, null);
    assert.equal(savedMessage.inviteStatus, "cancelled");
    for (const row of [media, pin, pack, emoji, poll]) assert.equal((await row.reload()).createdBy, null);
    assert.equal(media.status, "linked");
    assert.equal(await database.MessageMedia.count({ where: { messageId: message.id, mediaId: media.id } }), 1);
  });

  it("rolls back every account and token when a later deletion fails", async () => {
    const destroy = database.User.destroy;
    database.User.destroy = async function (options) {
      if (options.where.id === target.id) throw new Error("injected second deletion failure");
      return destroy.call(this, options);
    };
    try {
      const { res } = await apiFetch(baseUrl, "/admin/users/bulk/delete", {
        method: "POST",
        token: admin.token,
        body: { userGuids: [user.guid, target.guid] },
      });
      assert.equal(res.status, 500);
    } finally {
      database.User.destroy = destroy;
    }
    for (const account of [user, target]) {
      assert.ok(await database.User.findByPk(account.id));
      assert.ok(await TokenService.validate(account.token));
    }
  });

  it("disconnects every deleted user even when one cache cleanup fails", async () => {
    const remove = redisStorage.userLive.removeUserLive;
    const disconnect = SocketService.disconnectUser;
    const disconnected: number[] = [];
    redisStorage.userLive.removeUserLive = async () => {
      throw new Error("cache unavailable");
    };
    SocketService.disconnectUser = (id) => {
      disconnected.push(id);
    };
    try {
      const { res } = await apiFetch(baseUrl, "/admin/users/bulk/delete", {
        method: "POST",
        token: admin.token,
        body: { userGuids: [user.guid, target.guid] },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(disconnected, [user.id, target.id]);
    } finally {
      redisStorage.userLive.removeUserLive = remove;
      SocketService.disconnectUser = disconnect;
    }
  });
  describe("user list counts and details", () => {
    const listed = async (token: string, id: number) => {
      const { res, json } = await apiFetch(baseUrl, "/admin/users", { token });
      assert.equal(res.status, 200);
      return json.users.find((entry: any) => entry.id === id);
    };

    it("counts servers, bans that have not run out, and the people who blocked each account", async () => {
      const before = await listed(admin.token, target.id);
      const created = await ServerService.create({ name: "Counted", createdBy: admin.id });
      const other = await ServerService.create({ name: "Also counted", createdBy: admin.id });
      await database.ServerMember.create({ serverId: created.server.id, userId: target.id });
      await database.ServerBan.create({ serverId: created.server.id, userId: target.id, bannedBy: admin.id });
      await database.ServerBan.create({
        serverId: other.server.id,
        userId: target.id,
        bannedBy: admin.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await database.ServerBan.create({
        serverId: other.server.id,
        userId: user.id,
        bannedBy: admin.id,
        expiresAt: new Date(Date.now() - 60_000),
      });
      // a block belongs to the blocker; only the one aimed at the account counts against it
      await database.Friendship.create({
        guid: generateGuid("friendship"),
        initiatorId: user.id,
        recipientId: target.id,
        status: FriendshipStatus.BLOCKED,
      });
      await database.Friendship.create({
        guid: generateGuid("friendship"),
        initiatorId: target.id,
        recipientId: user.id,
        status: FriendshipStatus.BLOCKED,
      });
      await database.Friendship.create({
        guid: generateGuid("friendship"),
        initiatorId: adminTarget.id,
        recipientId: target.id,
        status: FriendshipStatus.ACCEPTED,
      });

      const after = await listed(admin.token, target.id);
      assert.equal(after.serverCount, before.serverCount + 1);
      assert.equal(after.banCount, 2);
      assert.equal(after.blockedByCount, 1);
      const blocker = await listed(admin.token, user.id);
      assert.equal(blocker.banCount, 0, "an expired ban no longer counts");
      assert.equal(blocker.blockedByCount, 1);
    });

    it("gives only admins when an account was last seen", async () => {
      await apiFetch(baseUrl, "/user", { token: target.token });
      assert.equal(typeof (await listed(admin.token, target.id)).lastSeenAt, "number");
      assert.equal((await listed(admin.token, user.id)).lastSeenAt, null);

      const asMod = await listed(mod.token, target.id);
      assert.equal("lastSeenAt" in asMod, false);
      assert.equal(asMod.serverCount >= 0, true);
    });

    it("lists the servers an account is in, with its roles there, and the bans on it", async () => {
      const created = await ServerService.create({ name: "Details", createdBy: target.id });
      const banned = await ServerService.create({ name: "Banned from", createdBy: admin.id });
      await database.ServerBan.create({
        serverId: banned.server.id,
        userId: target.id,
        bannedBy: admin.id,
        reason: "spam",
      });

      const { res, json } = await apiFetch(baseUrl, `/admin/users/${target.guid}`, { token: admin.token });
      assert.equal(res.status, 200);
      const membership = json.memberships.find((entry: any) => entry.serverId === created.server.id);
      assert.equal(membership.serverName, "Details");
      assert.equal(membership.isOwner, true);
      assert.equal(membership.instance, null);
      assert.ok(membership.roles.length > 0, "the owner holds a role");
      assert.equal(typeof membership.joinedAt, "number");
      assert.equal(
        json.memberships.some((entry: any) => entry.serverId === banned.server.id),
        false,
      );
      assert.deepEqual(
        json.bans.map((ban: any) => [ban.serverName, ban.reason, ban.bannedByUsername, ban.expiresAt]),
        [["Banned from", "spam", admin.username, null]],
      );
    });

    it("keeps memberships to admins and reports a missing account", async () => {
      for (const token of [mod.token, user.token]) {
        const { res } = await apiFetch(baseUrl, `/admin/users/${target.guid}`, { token });
        assert.equal(res.status, 403);
      }
      // a GUID naming nobody, and anything that isn't a user GUID, are both a missing account
      for (const value of [encodeURIComponent(`${target.guid}-gone`), "999999"]) {
        const missing = await apiFetch(baseUrl, `/admin/users/${value}`, { token: admin.token });
        assert.equal(missing.res.status, 404);
        assert.equal(missing.json.error.code, "user_not_found");
      }
    });
  });
});
