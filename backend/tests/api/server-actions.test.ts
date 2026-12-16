import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { access } from "node:fs/promises";

import { createTestServer, createTestUser, apiFetch, joinServer, befriend } from "../helpers";
import { TINY_PNG } from "../images";
import database from "../../models";
import LivekitRoomService from "../../src/services/livekitRoom";
import MediaService, { LocalStore } from "../../src/services/media";
import BadgeService from "../../src/services/badge";
import CustomEmojiService from "../../src/services/customEmoji";
import ServerService from "../../src/services/server";
import SoundboardService from "../../src/services/soundboard";
import { channelPermissions, parsePermissionMask, type IMediaType } from "@refract-chat/sdk";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let mod: TestUser; // holds the moderator role
let alice: TestUser; // an ordinary member
let serverId: number;
let generalId: number;
let roles: Record<string, { id: number; position: number }>;

const invite = (user: TestUser) => joinServer(baseUrl, serverId, owner.token, user.token);

const ban = (target: TestUser, token = owner.token, body: Record<string, unknown> = {}) =>
  apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${target.guid}`, { method: "POST", token, body });

describe("server actions", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("actions-owner@test.com");
    mod = await createTestUser("actions-mod@test.com");
    alice = await createTestUser("actions-alice@test.com");

    const { json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "actions server" },
    });
    serverId = json.server.id;
    generalId = json.channels.text.id;

    await invite(mod);
    await invite(alice);

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));
    await apiFetch(baseUrl, `/role/${serverId}/member/${mod.guid}`, {
      method: "POST",
      token: owner.token,
      body: { roleId: roles.moderator.id },
    });
  });

  after(() => {
    httpServer.close();
  });

  describe("bans", () => {
    it("lists bans with who banned them, the message they were sent and the moderators' note", async () => {
      const { res } = await ban(alice, mod.token, { message: "spamming", note: "third warning, see #reports" });
      assert.strictEqual(res.status, 200);

      const { res: listRes, json } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans`, {
        token: mod.token,
      });
      assert.strictEqual(listRes.status, 200);
      assert.strictEqual(json.bans.length, 1);
      const [entry] = json.bans;
      assert.strictEqual(entry.userId, alice.id);
      assert.strictEqual(entry.user.username, alice.username);
      assert.strictEqual(entry.bannedBy.id, mod.id);
      assert.strictEqual(entry.reason, "spamming");
      assert.strictEqual(entry.note, "third warning, see #reports");
      assert.strictEqual(entry.noteUpdatedBy.id, mod.id);
      assert.ok(entry.noteUpdatedAt);
    });

    it("lets moderators edit and clear a note, and keeps it from members without ban_members", async () => {
      const bob = await createTestUser("actions-bob@test.com");
      await invite(bob);
      await ban(alice);

      const { res: denied } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans`, { token: bob.token });
      assert.strictEqual(denied.status, 403);

      const { res, json } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "PATCH",
        token: mod.token,
        body: { note: "  appealed by email  " },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.ban.note, "appealed by email");
      assert.strictEqual(json.ban.noteUpdatedBy.id, mod.id);

      const { json: cleared } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "PATCH",
        token: mod.token,
        body: { note: "" },
      });
      assert.strictEqual(cleared.ban.note, null);
      assert.strictEqual(cleared.ban.noteUpdatedBy, null);

      const { res: missingBody } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "PATCH",
        token: mod.token,
        body: {},
      });
      assert.strictEqual(missingBody.status, 400);

      const { res: tooLong } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "PATCH",
        token: mod.token,
        body: { note: "x".repeat(2001) },
      });
      assert.strictEqual(tooLong.status, 400);
    });

    it("lifts a ban so they can be invited again, and says so when there is none", async () => {
      await ban(alice);
      const { res: refused } = await invite(alice);
      assert.strictEqual(refused.status, 403);

      const { res } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "DELETE",
        token: mod.token,
      });
      assert.strictEqual(res.status, 200);

      const { res: again } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "DELETE",
        token: mod.token,
      });
      assert.strictEqual(again.status, 404);

      const { res: invited } = await invite(alice);
      assert.strictEqual(invited.status, 200);
    });

    it("refuses to lift bans for a member without ban_members", async () => {
      const bob = await createTestUser("actions-bob2@test.com");
      await invite(bob);
      await ban(alice);

      const { res } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${alice.guid}`, {
        method: "DELETE",
        token: bob.token,
      });
      assert.strictEqual(res.status, 403);
      assert.strictEqual(await database.ServerBan.count(), 1);
    });
  });

  describe("deleting a server", () => {
    async function storedFile(type: IMediaType, linked = true) {
      // Cleanup must remove actual storage objects, not only change a database status.
      const sound = type === "soundboard_sound";
      const bytes = sound
        ? Buffer.from("UklGRiQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=", "base64")
        : TINY_PNG;
      const media = await MediaService.createPendingMedia(owner.id, type, bytes, sound ? "clip.wav" : "image.png");
      if (linked) await media.update({ status: "linked" });
      return { media, path: await LocalStore.getLocalFilePath(type, media.guid, media.extension) };
    }

    it("is refused to everyone but the owner, admins included, and the owner still cannot just leave", async () => {
      await apiFetch(baseUrl, `/role/${serverId}/member/${mod.guid}`, {
        method: "POST",
        token: owner.token,
        body: { roleId: roles.admin.id },
      });

      const { res: asAdmin } = await apiFetch(baseUrl, `/server/${serverId}`, { method: "DELETE", token: mod.token });
      assert.strictEqual(asAdmin.status, 403);

      const { res: leave, json } = await apiFetch(baseUrl, `/server/${serverId}/leave`, {
        method: "DELETE",
        token: owner.token,
      });
      assert.strictEqual(leave.status, 400);
      assert.strictEqual(json.error?.code ?? json.code, "owner_cannot_leave");

      const { res: missing } = await apiFetch(baseUrl, "/server/999999", { method: "DELETE", token: owner.token });
      assert.strictEqual(missing.status, 404);
    });

    it("removes everything that belonged to the server and nothing else", async () => {
      // something of every kind that hangs off a server
      await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hello" },
      });
      const { json: sent } = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: owner.token,
        body: { content: "pinned" },
      });
      await apiFetch(baseUrl, `/message/channel/${generalId}/pin/${sent.message.id}`, {
        method: "POST",
        token: owner.token,
      });
      await apiFetch(baseUrl, `/read/${generalId}/mark-all`, { method: "POST", token: alice.token });
      await apiFetch(baseUrl, `/notifications/server/${serverId}`, {
        method: "PATCH",
        token: alice.token,
        body: { muted: true },
      });
      const outsider = await createTestUser("actions-outsider@test.com");
      await invite(outsider);
      await ban(outsider, owner.token, { message: "bye" });

      // an invite card in a direct message, still waiting for an answer
      const friend = await createTestUser("actions-friend@test.com");
      await befriend(owner.id, friend.id);
      const { res: inviteRes, json: inviteJson } = await apiFetch(baseUrl, `/server/${serverId}/invites`, {
        method: "POST",
        token: owner.token,
        body: { userGuid: friend.guid },
      });
      assert.strictEqual(inviteRes.status, 200);
      const inviteMessageId = inviteJson.message.id;

      // a second server that must come through untouched
      const { json: other } = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: alice.token,
        body: { name: "survivor" },
      });

      const { res } = await apiFetch(baseUrl, `/server/${serverId}`, { method: "DELETE", token: owner.token });
      assert.strictEqual(res.status, 200);

      const inServer = { where: { serverId } };
      assert.strictEqual(await database.Server.count({ where: { id: serverId } }), 0);
      assert.strictEqual(await database.Channel.count(inServer), 0);
      assert.strictEqual(await database.ChannelCategory.count(inServer), 0);
      assert.strictEqual(await database.ServerRole.count(inServer), 0);
      assert.strictEqual(await database.ServerMember.count(inServer), 0);
      assert.strictEqual(await database.ServerMemberRole.count(inServer), 0);
      assert.strictEqual(await database.ServerBan.count(inServer), 0);
      assert.strictEqual(await database.ServerInvite.count(inServer), 0);
      assert.strictEqual(await database.UserNotificationSetting.count(inServer), 0);
      assert.strictEqual(await database.Message.count({ where: { channelId: generalId } }), 0);
      assert.strictEqual(await database.ChannelPin.count({ where: { channelId: generalId } }), 0);
      assert.strictEqual(await database.ChannelRead.count({ where: { channelId: generalId } }), 0);

      // the invite card stays in the conversation, cancelled
      const card = await database.Message.findByPk(inviteMessageId);
      assert.strictEqual(card?.inviteStatus, "cancelled");

      // nobody lists it any more; the other server is intact
      const { json: aliceServers } = await apiFetch(baseUrl, "/server/list", { token: alice.token });
      assert.deepStrictEqual(
        aliceServers.servers.map((server: any) => server.id),
        [other.server.id],
      );
      assert.strictEqual(await database.Channel.count({ where: { serverId: other.server.id } }), 2);
    });

    it("deletes server-owned files while preserving forwards, shared media, and instance assets", async () => {
      const { json: sent } = await apiFetch(baseUrl, `/message/channel/${generalId}`, {
        method: "POST",
        token: owner.token,
        body: { content: "files" },
      });
      const alone = await storedFile("message_attachment");
      const forwarded = await storedFile("message_attachment");
      await database.MessageMedia.bulkCreate([
        { messageId: sent.message.id, mediaId: alone.media.id },
        { messageId: sent.message.id, mediaId: forwarded.media.id },
      ]);

      // a forward into a direct message reuses the original's media row
      await befriend(owner.id, alice.id);
      const { json: dm } = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: owner.token,
        body: { userGuids: [alice.guid] },
      });
      const forward = await database.Message.create({
        guid: "message:forward",
        channelId: dm.channel.id,
        createdBy: owner.id,
        content: "files",
      });
      await database.MessageMedia.create({ messageId: forward.id, mediaId: forwarded.media.id });

      const icon = await storedFile("server_icon");
      const banner = await storedFile("server_banner");
      await database.Server.update({ icon: icon.media.id, banner: banner.media.id }, { where: { id: serverId } });
      const badge = await storedFile("badge_icon");
      await database.Badge.create({ serverId, name: "Server badge", icon: badge.media.id, createdBy: owner.id });
      const sound = await storedFile("soundboard_sound");
      await database.ServerSound.create({
        guid: "sound:server-cleanup",
        serverId,
        name: "Clip",
        mediaId: sound.media.id,
        durationMs: 100,
        createdBy: owner.id,
      });
      const emoji = await storedFile("custom_emoji");
      const pack = await database.EmojiPack.create({
        guid: "pack:server-cleanup",
        serverId,
        name: "Server emoji",
        slug: "server",
        createdBy: owner.id,
      });
      const scopedEmoji = await database.CustomEmoji.create({
        guid: "emoji:server-cleanup",
        serverId,
        name: "server",
        packId: pack.id,
        mediaId: emoji.media.id,
        createdBy: owner.id,
      });
      // Even a reaction outside the deleted server must not retain a dangling emoji reference.
      await database.MessageReaction.create({
        channelId: dm.channel.id,
        messageId: forward.id,
        createdBy: owner.id,
        emojiKey: `custom:${scopedEmoji.id}`,
        customEmojiId: scopedEmoji.id,
      });

      const botIcon = await storedFile("user_icon");
      const botBanner = await storedFile("user_banner");
      const botBackground = await storedFile("user_background");
      const bot = await database.User.create({
        guid: "user:cleanup-bot",
        username: "cleanup-bot",
        instanceRole: "USER",
        isBot: true,
        icon: botIcon.media.id,
        banner: botBanner.media.id,
        background: botBackground.media.id,
      });
      const botIdentity = await database.ServerBot.create({
        guid: "bot:server-cleanup",
        serverId,
        userId: bot.id,
        name: "Cleanup bot",
        createdBy: owner.id,
        authorizedBy: owner.id,
      });

      const humanIcon = await storedFile("user_icon");
      await database.User.update({ icon: humanIcon.media.id }, { where: { id: alice.id } });
      const instanceEmoji = await storedFile("custom_emoji");
      const globalEmoji = await database.CustomEmoji.create({
        guid: "emoji:instance-kept",
        serverId: 0,
        name: "instance",
        mediaId: instanceEmoji.media.id,
        createdBy: owner.id,
      });
      const { json: other } = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: alice.token,
        body: { name: "Surviving server" },
      });
      // Legacy shared media must remain when another server still references it.
      const sharedIcon = await storedFile("server_icon");
      await database.Server.update({ icon: sharedIcon.media.id }, { where: { id: other.server.id } });
      await database.Badge.create({ serverId, name: "Shared picture", icon: sharedIcon.media.id, createdBy: owner.id });

      const { res } = await apiFetch(baseUrl, `/server/${serverId}`, { method: "DELETE", token: owner.token });
      assert.strictEqual(res.status, 200);

      for (const file of [alone, icon, banner, badge, sound, emoji, botIcon, botBanner, botBackground]) {
        assert.equal(await database.Media.findByPk(file.media.id), null, file.media.mediaType);
        await assert.rejects(access(file.path), { code: "ENOENT" });
      }
      for (const file of [forwarded, humanIcon, instanceEmoji, sharedIcon]) {
        assert.equal((await database.Media.findByPk(file.media.id)).status, "linked", file.media.mediaType);
        await access(file.path);
      }
      for (const model of [database.Badge, database.ServerSound, database.CustomEmoji, database.EmojiPack])
        assert.equal(await model.count({ where: { serverId } }), 0);
      assert.equal(await database.MessageReaction.count({ where: { customEmojiId: scopedEmoji.id } }), 0);
      assert.ok(await database.CustomEmoji.findByPk(globalEmoji.id));
      assert.equal((await database.User.findByPk(alice.id)).icon, humanIcon.media.id);
      await bot.reload();
      assert.deepEqual([bot.isBot, bot.icon, bot.banner, bot.background], [true, null, null, null]);
      await botIdentity.reload();
      assert.equal(botIdentity.enabled, false);
      assert.ok(botIdentity.deletedAt);
      assert.strictEqual(await database.MessageMedia.count({ where: { messageId: forward.id } }), 1);
    });

    it("rejects uploads validated before their server was deleted without stranding linked files", async () => {
      const writes: Array<{
        name: string;
        type: IMediaType;
        write: (scope: number, mediaId: number) => Promise<unknown>;
      }> = [
        {
          name: "emoji",
          type: "custom_emoji",
          write: (scope, mediaId) =>
            CustomEmojiService.create({ name: "late", serverId: scope, mediaId, createdBy: owner.id }),
        },
        {
          name: "sound",
          type: "soundboard_sound",
          write: (scope, mediaId) =>
            SoundboardService.create(scope, { name: "Late", mediaId, durationMs: 100 }, owner.id),
        },
        {
          name: "badge",
          type: "badge_icon",
          write: (scope, mediaId) => BadgeService.create(scope, { name: "Late", icon: mediaId }, owner.id),
        },
        {
          name: "badge update",
          type: "badge_icon",
          write: async (scope, mediaId) =>
            BadgeService.update(
              await database.Badge.create({ serverId: scope, name: "Existing", createdBy: owner.id }),
              { icon: mediaId },
              owner.id,
            ),
        },
        {
          name: "server picture",
          type: "server_icon",
          write: (scope, mediaId) => ServerService.updateWithMedia(scope, { icon: mediaId }, [mediaId], []),
        },
      ];
      for (const entry of writes) {
        const { json: created } = await apiFetch(baseUrl, "/server", {
          method: "POST",
          token: owner.token,
          body: { name: entry.name },
        });
        const scope = created.server.id;
        const file = await storedFile(entry.type, false);
        let resume!: () => void;
        let reached!: () => void;
        const paused = new Promise<void>((resolve) => (reached = resolve));
        const released = new Promise<void>((resolve) => (resume = resolve));
        const transaction = database.sequelize.transaction;
        // Hold only this writer, after validation but before its transaction.
        // Deletion then commits through the real API and database.
        database.sequelize.transaction = function (...args: any[]) {
          database.sequelize.transaction = transaction;
          reached();
          return released.then(() => transaction.apply(this, args));
        };
        const pending = entry.write(scope, file.media.id).then(
          (value) => ({ value, error: null }),
          (error) => ({ value: undefined, error }),
        );
        try {
          await paused;
          const deleted = await apiFetch(baseUrl, `/server/${scope}`, { method: "DELETE", token: owner.token });
          assert.equal(deleted.res.status, 200, entry.name);
          resume();
          const outcome = await pending;
          if (entry.name === "server picture") assert.equal(outcome.value, null);
          else assert.equal(outcome.error?.code, "server_not_found", entry.name);
          for (const model of [database.Badge, database.CustomEmoji, database.ServerSound])
            assert.equal(await model.count({ where: { serverId: scope } }), 0, entry.name);
          assert.equal((await file.media.reload()).status, "pending", entry.name);
          await MediaService.cleanupUnlinkedMedia(0);
          assert.equal(await database.Media.findByPk(file.media.id), null, entry.name);
          await assert.rejects(access(file.path), { code: "ENOENT" });
        } finally {
          database.sequelize.transaction = transaction;
          resume();
          await pending;
        }
      }
    });

    it("commits deletion during storage and voice outages, then retries the remaining cleanup", async () => {
      const icon = await storedFile("server_icon");
      await database.Server.update({ icon: icon.media.id }, { where: { id: serverId } });
      const voiceChannel = await database.Channel.findOne({ where: { serverId, type: "SERVER_VOICE" } });
      assert.equal(
        (await apiFetch(baseUrl, `/livekit/token/${voiceChannel.id}`, { token: owner.token })).res.status,
        200,
      );
      const token = await database.UserToken.findOne({ where: { userId: owner.id, tokenType: "LIVEKIT" } });
      // No live Redis participant: a previously issued token still needs revocation.
      const getClient = LivekitRoomService.getClient;
      const deleteStorageObject = MediaService.deleteStorageObject;
      const rooms: string[] = [];
      let voiceAvailable = false;
      LivekitRoomService.getClient = () =>
        ({
          deleteRoom: async (name: string) => {
            rooms.push(name);
            if (!voiceAvailable) throw new Error("Voice unavailable");
          },
        }) as any;
      MediaService.deleteStorageObject = async () => {
        throw new Error("Storage unavailable");
      };
      try {
        const deleted = await apiFetch(baseUrl, `/server/${serverId}`, { method: "DELETE", token: owner.token });
        assert.equal(deleted.res.status, 200, JSON.stringify(deleted.json));
        assert.equal(await database.Server.findByPk(serverId), null);
        assert.equal(await database.Channel.count({ where: { serverId } }), 0);
        assert.equal(await database.UserToken.findByPk(token.id), null);
        const retry = await database.VoiceEnforcement.findOne({
          where: { roomName: voiceChannel.guid, action: "delete" },
        });
        assert.equal(retry.attempts, 1);
        assert.deepEqual(rooms, [voiceChannel.guid]);
        assert.equal((await icon.media.reload()).status, "removed");
        await access(icon.path);

        MediaService.deleteStorageObject = deleteStorageObject;
        assert.equal(await MediaService.cleanupUnlinkedMedia(), 1);
        assert.equal(await database.Media.findByPk(icon.media.id), null);
        await assert.rejects(access(icon.path), { code: "ENOENT" });
        voiceAvailable = true;
        await retry.update({ nextAttemptAt: new Date(0) });
        await LivekitRoomService.retryPending();
        assert.equal(await database.VoiceEnforcement.findByPk(retry.id), null);
        assert.deepEqual(rooms, [voiceChannel.guid, voiceChannel.guid]);
      } finally {
        LivekitRoomService.getClient = getClient;
        MediaService.deleteStorageObject = deleteStorageObject;
      }
    });
  });

  describe("categories", () => {
    it("keeps a deleted category's channels, out of any category", async () => {
      const { json: category } = await apiFetch(baseUrl, `/channel/server/${serverId}/categories`, {
        method: "POST",
        token: owner.token,
        body: { name: "Archive" },
      });
      const categoryId = category.category.id;
      await apiFetch(baseUrl, `/channel/server/${serverId}/${generalId}`, {
        method: "PATCH",
        token: owner.token,
        body: { categoryId },
      });

      const { res } = await apiFetch(baseUrl, `/channel/server/${serverId}/categories/${categoryId}`, {
        method: "DELETE",
        token: owner.token,
      });
      assert.strictEqual(res.status, 200);

      const { json } = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: owner.token });
      const general = json.channels.find((channel: any) => channel.id === generalId);
      assert.ok(general, "the channel survives its category");
      assert.strictEqual(general.categoryId, null);
      assert.ok(!json.categories.some((item: any) => item.id === categoryId));
    });
  });

  describe("channel overrides", () => {
    const overridesOf = async (channelId: number, token = owner.token) =>
      apiFetch(baseUrl, `/role/${serverId}/channel/${channelId}/overrides`, { token });

    const setOverride = (channelId: number, roleId: number, allow = {}, deny = {}) =>
      apiFetch(baseUrl, `/role/${serverId}/channel/${channelId}/role/${roleId}`, {
        method: "PATCH",
        token: owner.token,
        body: { allow, deny },
      });

    it("lists a channel's overrides, and removes one cleared on a channel that is not private", async () => {
      const { res } = await setOverride(generalId, roles.member.id, {}, { send_messages: true });
      assert.strictEqual(res.status, 200);

      const { json } = await overridesOf(generalId, alice.token);
      assert.strictEqual(json.overrides.length, 1);
      const [override] = json.overrides;
      assert.strictEqual(override.roleId, roles.member.id);
      assert.strictEqual(parsePermissionMask(override.allowPermissionMask), 0n);
      assert.strictEqual(parsePermissionMask(override.denyPermissionMask), channelPermissions.send_messages);

      await setOverride(generalId, roles.member.id);
      const { json: cleared } = await overridesOf(generalId);
      assert.deepStrictEqual(cleared.overrides, []);
    });

    it("will not add a role to a private channel through an override, nor show it to those who cannot see it", async () => {
      const { json: secret } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
        method: "POST",
        token: owner.token,
        body: { name: "staff", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [roles.moderator.id] },
      });
      const staffId = secret.channel.id;

      const { res: sneaky } = await setOverride(staffId, roles.member.id, { view_channel: true });
      assert.strictEqual(sneaky.status, 409);

      // a role on the list keeps its place when its override is cleared
      await setOverride(staffId, roles.moderator.id, {}, { add_reactions: true });
      await setOverride(staffId, roles.moderator.id);
      const { json } = await overridesOf(staffId);
      assert.deepStrictEqual(
        json.overrides.map((override: any) => override.roleId),
        [roles.moderator.id],
      );

      const { res: hidden } = await overridesOf(staffId, alice.token);
      assert.strictEqual(hidden.status, 404);
    });
  });
});
