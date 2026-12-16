import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer, befriend } from "../helpers";
import database from "../../models";
import storage from "../../src/redis/redis";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let mod: TestUser; // holds the moderator role
let alice: TestUser; // an ordinary member
let outsider: TestUser; // not in the server
let serverId: number;
let generalId: number;
let voiceId: number;
let roles: Record<string, { id: number; position: number }>;

const api = (path: string, user: TestUser, options: { method?: string; body?: unknown } = {}) =>
  apiFetch(baseUrl, path, { ...options, token: user.token } as any);

const invite = (user: TestUser) => joinServer(baseUrl, serverId, owner.token, user.token);

const send = (user: TestUser, channelId: number, content: string) =>
  api(`/message/channel/${channelId}`, user, { method: "POST", body: { content } });

const listChannels = async (user: TestUser) => (await api(`/channel/server/${serverId}`, user)).json;

describe("server management", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("manage-owner@test.com");
    mod = await createTestUser("manage-mod@test.com");
    alice = await createTestUser("manage-alice@test.com");
    outsider = await createTestUser("manage-outsider@test.com");

    const { json } = await api("/server", owner, { method: "POST", body: { name: "managed" } });
    serverId = json.server.id;
    generalId = json.channels.text.id;
    voiceId = json.channels.voice.id;

    await invite(mod);
    await invite(alice);

    const { json: rolesJson } = await api(`/role/${serverId}`, owner);
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));
    await api(`/role/${serverId}/member/${mod.guid}`, owner, { method: "POST", body: { roleId: roles.moderator.id } });
  });

  after(() => {
    httpServer.close();
  });

  describe("welcome channel setting", () => {
    it("saves exactly one text destination, replaces or disables it, and preserves other configuration", async () => {
      const path = `/server/${serverId}`;
      const { json: other } = await api(`/channel/server/${serverId}`, owner, {
        method: "POST",
        body: { name: "welcome", type: "SERVER_TEXT" },
      });
      const first = await api(path, owner, {
        method: "PATCH",
        body: { welcomeChannelId: generalId, afkTimeoutSeconds: 60 },
      });
      assert.equal(first.res.status, 200);
      assert.deepEqual(JSON.parse(first.json.server.config), { welcomeChannelId: generalId, afkTimeoutSeconds: 60 });
      const second = await api(path, owner, { method: "PATCH", body: { welcomeChannelId: other.channel.id } });
      assert.equal(second.res.status, 200);
      assert.deepEqual(JSON.parse(second.json.server.config), {
        welcomeChannelId: other.channel.id,
        afkTimeoutSeconds: 60,
      });
      const afkOnly = await api(path, owner, { method: "PATCH", body: { afkTimeoutSeconds: 300 } });
      assert.equal(JSON.parse(afkOnly.json.server.config).welcomeChannelId, other.channel.id);
      const disabled = await api(path, owner, { method: "PATCH", body: { welcomeChannelId: null } });
      assert.equal(disabled.res.status, 200);
      assert.deepEqual(JSON.parse(disabled.json.server.config), { welcomeChannelId: null, afkTimeoutSeconds: 300 });
      const audit = await database.ServerAuditLog.findAll({ where: { serverId, action: "server_update" } });
      assert.ok(
        audit.some((record: any) => {
          const details = typeof record.details === "string" ? JSON.parse(record.details) : record.details;
          return details?.welcomeChannelId?.to === other.channel.id;
        }),
      );
    });

    it("rejects malformed ids, voice and private conversations, and destinations outside this server", async () => {
      const { json: another } = await api("/server", owner, { method: "POST", body: { name: "another server" } });
      await befriend(owner.id, alice.id);
      const { json: dm } = await api("/channel/private", owner, { method: "POST", body: { userGuids: [alice.guid] } });
      for (const welcomeChannelId of [
        0,
        -1,
        1.5,
        "1",
        true,
        [],
        {},
        999999,
        voiceId,
        another.channels.text.id,
        dm.channel.id,
      ]) {
        const changed = await api(`/server/${serverId}`, owner, { method: "PATCH", body: { welcomeChannelId } });
        assert.equal(changed.res.status, 400, JSON.stringify(welcomeChannelId));
      }
      assert.equal((await database.Server.findByPk(serverId)).config, null);
    });

    it("requires server management permission", async () => {
      for (const member of [alice, outsider]) {
        const changed = await api(`/server/${serverId}`, member, {
          method: "PATCH",
          body: { welcomeChannelId: generalId },
        });
        assert.equal(changed.res.status, 403);
      }
      assert.equal((await database.Server.findByPk(serverId)).config, null);
    });
  });

  describe("mark as read", () => {
    it("marks every channel of a server the member can see as read", async () => {
      const { json: other } = await api(`/channel/server/${serverId}`, owner, {
        method: "POST",
        body: { name: "other", type: "SERVER_TEXT" },
      });
      await send(owner, generalId, "one");
      await send(owner, other.channel.id, "two");

      const { json: before } = await api("/read", alice);
      assert.strictEqual(before.serverUnreadCounts[serverId], 2);

      const { res, json } = await api(`/read/server/${serverId}/mark-all`, alice, { method: "POST" });
      assert.strictEqual(res.status, 200);
      assert.ok(json.channelIds.includes(generalId) && json.channelIds.includes(other.channel.id));

      const { json: after } = await api("/read", alice);
      assert.strictEqual(after.serverUnreadCounts[serverId], 0);
    });

    it("is refused outside the server", async () => {
      const { res } = await api(`/read/server/${serverId}/mark-all`, outsider, { method: "POST" });
      assert.strictEqual(res.status, 403);
    });
  });

  describe("transferring ownership", () => {
    it("moves the owner role, keeps the old owner an admin, and lets them leave", async () => {
      const { res: notOwner } = await api(`/server/${serverId}/transfer`, mod, {
        method: "POST",
        body: { userGuid: mod.guid },
      });
      assert.strictEqual(notOwner.status, 403);
      const { res: stranger } = await api(`/server/${serverId}/transfer`, owner, {
        method: "POST",
        body: { userGuid: outsider.guid },
      });
      assert.strictEqual(stranger.status, 404);

      const { res } = await api(`/server/${serverId}/transfer`, owner, {
        method: "POST",
        body: { userGuid: alice.guid },
      });
      assert.strictEqual(res.status, 200);

      const server = await database.Server.findByPk(serverId);
      assert.strictEqual(server.createdBy, alice.id);
      const { json: aliceRoles } = await api(`/role/${serverId}/member/${alice.guid}`, owner);
      assert.ok(aliceRoles.roles.some((role: any) => role.systemKey === "owner"));
      const { json: ownerRoles } = await api(`/role/${serverId}/member/${owner.guid}`, owner);
      assert.deepStrictEqual(
        ownerRoles.roles.map((role: any) => role.systemKey),
        ["admin"],
      );

      // no longer the owner, so they may leave, and the server stays
      const { res: leave } = await api(`/server/${serverId}/leave`, owner, { method: "DELETE" });
      assert.strictEqual(leave.status, 200);
      assert.ok(await database.Server.findByPk(serverId));

      const { json: log } = await api(`/server/${serverId}/audit-log?action=ownership_transfer`, alice);
      assert.strictEqual(log.entries[0].targetId, alice.id);
    });
  });

  describe("nicknames", () => {
    const nickname = (actor: TestUser, target: TestUser, value: unknown) =>
      api(`/server/${serverId}/members/${target.guid}`, actor, { method: "PATCH", body: { nickname: value } });

    it("lets anyone set and clear their own", async () => {
      const { res, json } = await nickname(alice, alice, "  Ali  ");
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.member.nickname, "Ali");

      const { json: list } = await api("/server/list", alice);
      const member = list.servers[0].members.find((item: any) => item.userId === alice.id);
      assert.strictEqual(member.nickname, "Ali");

      const { json: cleared } = await nickname(alice, alice, "");
      assert.strictEqual(cleared.member.nickname, null);

      const { res: tooLong } = await nickname(alice, alice, "x".repeat(33));
      assert.strictEqual(tooLong.status, 400);
    });

    it("needs manage_nicknames and a higher role for someone else's", async () => {
      const { res: plain } = await nickname(alice, mod, "Mod");
      assert.strictEqual(plain.status, 403);

      const { res: below } = await nickname(mod, alice, "Alice the Great");
      assert.strictEqual(below.status, 200);

      const { res: owners } = await nickname(mod, owner, "Boss");
      assert.strictEqual(owners.status, 403);

      await api(`/role/${serverId}/member/${alice.guid}`, owner, { method: "POST", body: { roleId: roles.admin.id } });
      const { res: above } = await nickname(mod, alice, "Nope");
      assert.strictEqual(above.status, 403);

      const { json: log } = await api(`/server/${serverId}/audit-log?action=member_nickname_update`, mod);
      assert.strictEqual(log.entries.length, 1);
      assert.deepStrictEqual(log.entries[0].details, { from: null, to: "Alice the Great" });
    });
  });

  describe("invite links", () => {
    const create = (user: TestUser, body: Record<string, unknown>) =>
      api(`/server/${serverId}/invite-links`, user, { method: "POST", body });

    it("lets someone in until it expires or is used up, and not twice for one person", async () => {
      const { res: noPermission } = await create(alice, { expiresInSeconds: null, maxUses: null });
      assert.strictEqual(noPermission.status, 403);

      const { res, json } = await create(mod, { expiresInSeconds: 3600, maxUses: 1 });
      assert.strictEqual(res.status, 201);
      const { code } = json.link;
      assert.match(code, /^[A-Za-z0-9]{10}$/);

      const { json: preview } = await api(`/server/invite-links/${code}`, outsider);
      assert.strictEqual(preview.invite.server.id, serverId);
      assert.strictEqual(preview.invite.server.memberCount, 3);
      assert.strictEqual(preview.invite.isMember, false);
      assert.strictEqual(preview.invite.inviter.id, mod.id);

      const { json: joined } = await api(`/server/invite-links/${code}/join`, outsider, { method: "POST" });
      assert.deepStrictEqual(joined, { success: true, serverId, alreadyMember: false });

      // joining again changes nothing and does not count
      const { json: again } = await api(`/server/invite-links/${code}/join`, outsider, { method: "POST" });
      assert.strictEqual(again.alreadyMember, true);

      const late = await createTestUser("manage-late@test.com");
      const { res: usedUp, json: usedUpJson } = await api(`/server/invite-links/${code}/join`, late, {
        method: "POST",
      });
      assert.strictEqual(usedUp.status, 410);
      assert.strictEqual(usedUpJson.error.code, "invite_link_expired");

      const { json: open } = await create(owner, { expiresInSeconds: 60, maxUses: null });
      await database.ServerInviteLink.update(
        { expiresAt: new Date(Date.now() - 1000) },
        { where: { code: open.link.code } },
      );
      const { res: expired } = await api(`/server/invite-links/${open.link.code}`, late);
      assert.strictEqual(expired.status, 410);

      const { res: unknown } = await api("/server/invite-links/nosuchcode", late);
      assert.strictEqual(unknown.status, 404);
    });

    it("keeps banned people out", async () => {
      const { json } = await create(owner, { expiresInSeconds: null, maxUses: null });
      await api(`/moderation/servers/${serverId}/bans/${outsider.guid}`, owner, { method: "POST", body: {} });
      const { res } = await api(`/server/invite-links/${json.link.code}/join`, outsider, { method: "POST" });
      assert.strictEqual(res.status, 403);
    });

    it("shows and revokes only your own links unless you manage invites", async () => {
      const { json: ownersLink } = await create(owner, { expiresInSeconds: null, maxUses: 5 });
      const { json: modsLink } = await create(mod, { expiresInSeconds: null, maxUses: null });

      const { json: modList } = await api(`/server/${serverId}/invite-links`, mod);
      assert.deepStrictEqual(
        modList.links.map((link: any) => link.code),
        [modsLink.link.code],
      );
      const { json: ownerList } = await api(`/server/${serverId}/invite-links`, owner);
      assert.strictEqual(ownerList.links.length, 2);

      const { res: notTheirs } = await api(`/server/${serverId}/invite-links/${ownersLink.link.code}`, mod, {
        method: "DELETE",
      });
      assert.strictEqual(notTheirs.status, 403);
      const { res: revoked } = await api(`/server/${serverId}/invite-links/${modsLink.link.code}`, owner, {
        method: "DELETE",
      });
      assert.strictEqual(revoked.status, 200);
      const { res: gone } = await api(`/server/invite-links/${modsLink.link.code}`, outsider);
      assert.strictEqual(gone.status, 404);

      const { res: badExpiry } = await create(owner, { expiresInSeconds: 5, maxUses: null });
      assert.strictEqual(badExpiry.status, 400);
    });
  });

  describe("slow mode and user limits", () => {
    it("holds members to a text channel's slow mode, but not moderators", async () => {
      const { res: onVoice } = await api(`/channel/server/${serverId}/${voiceId}`, owner, {
        method: "PATCH",
        body: { slowModeSeconds: 30 },
      });
      assert.strictEqual(onVoice.status, 400);

      await api(`/channel/server/${serverId}/${generalId}`, owner, { method: "PATCH", body: { slowModeSeconds: 30 } });
      assert.strictEqual((await send(alice, generalId, "first")).res.status, 200);
      const { res, json } = await send(alice, generalId, "second");
      assert.strictEqual(res.status, 429);
      assert.strictEqual(json.error.code, "slow_mode");

      // moderators can delete others' messages, so slow mode does not apply to them
      assert.strictEqual((await send(mod, generalId, "one")).res.status, 200);
      assert.strictEqual((await send(mod, generalId, "two")).res.status, 200);

      await database.Message.update(
        { createdAt: new Date(Date.now() - 31_000) },
        { where: { createdBy: alice.id, channelId: generalId } },
      );
      assert.strictEqual((await send(alice, generalId, "later")).res.status, 200);
    });

    it("keeps a full voice channel closed except to those who can move members", async () => {
      await api(`/channel/server/${serverId}/${voiceId}`, owner, { method: "PATCH", body: { userLimit: 1 } });
      const channel = await database.Channel.findByPk(voiceId);
      await storage.channelLive.addUserToChannel(
        voiceId,
        channel.guid,
        { id: owner.id, guid: "owner-guid", username: owner.username, isMuted: false, isDeaf: false, streams: [] },
        serverId,
      );

      const { res, json } = await api(`/livekit/token/${voiceId}`, alice);
      assert.strictEqual(res.status, 403);
      assert.strictEqual(json.error.code, "channel_full");

      const { res: modRes } = await api(`/livekit/token/${voiceId}`, mod);
      assert.strictEqual(modRes.status, 200);
    });
  });

  describe("category permissions", () => {
    it("gives new channels their category's access, and passes on later changes to those that follow it", async () => {
      const { json: category } = await api(`/channel/server/${serverId}/categories`, owner, {
        method: "POST",
        body: { name: "Staff" },
      });
      const categoryId = category.category.id;
      const { res: made } = await api(`/channel/server/${serverId}/categories/${categoryId}`, owner, {
        method: "PATCH",
        body: { isPrivate: true, accessRoleIds: [roles.moderator.id] },
      });
      assert.strictEqual(made.status, 200);

      const { json: created } = await api(`/channel/server/${serverId}`, owner, {
        method: "POST",
        body: { name: "mod-chat", type: "SERVER_TEXT", categoryId },
      });
      const channelId = created.channel.id;
      assert.strictEqual(created.channel.isPrivate, true);
      assert.strictEqual(created.channel.syncedWithCategory, true);
      assert.deepStrictEqual(created.channel.accessRoleIds, [roles.moderator.id]);
      assert.ok(!(await listChannels(alice)).channels.some((channel: any) => channel.id === channelId));

      // an override on a private category needs the role on its list first
      const { res: sneaky } = await api(`/role/${serverId}/category/${categoryId}/role/${roles.member.id}`, owner, {
        method: "PATCH",
        body: { allow: { view_channel: true } },
      });
      assert.strictEqual(sneaky.status, 409);

      await api(`/channel/server/${serverId}/categories/${categoryId}`, owner, {
        method: "PATCH",
        body: { accessRoleIds: [roles.moderator.id, roles.member.id] },
      });
      assert.ok((await listChannels(alice)).channels.some((channel: any) => channel.id === channelId));

      const { res: override } = await api(`/role/${serverId}/category/${categoryId}/role/${roles.member.id}`, owner, {
        method: "PATCH",
        body: { deny: { send_messages: true } },
      });
      assert.strictEqual(override.status, 200);
      assert.strictEqual((await send(alice, channelId, "hello")).res.status, 403);

      // an override of its own takes the channel out of step
      await api(`/role/${serverId}/channel/${channelId}/role/${roles.member.id}`, owner, {
        method: "PATCH",
        body: {},
      });
      assert.strictEqual((await database.Channel.findByPk(channelId)).syncedWithCategory, false);
      assert.strictEqual((await send(alice, channelId, "hello")).res.status, 200);

      await api(`/channel/server/${serverId}/categories/${categoryId}`, owner, {
        method: "PATCH",
        body: { accessRoleIds: [roles.moderator.id] },
      });
      assert.ok(
        (await listChannels(alice)).channels.some((channel: any) => channel.id === channelId),
        "an unsynced channel keeps its own access",
      );

      // and syncing it again brings it back in line
      const { res: synced } = await api(`/channel/server/${serverId}/${channelId}`, owner, {
        method: "PATCH",
        body: { syncWithCategory: true },
      });
      assert.strictEqual(synced.status, 200);
      assert.ok(!(await listChannels(alice)).channels.some((channel: any) => channel.id === channelId));

      const { json: overrides } = await api(`/role/${serverId}/category/${categoryId}/overrides`, owner);
      assert.deepStrictEqual(
        overrides.overrides.map((row: any) => row.roleId),
        [roles.moderator.id],
      );
    });

    it("leaves a channel dragged into another category with its own permissions", async () => {
      const { json: first } = await api(`/channel/server/${serverId}/categories`, owner, {
        method: "POST",
        body: { name: "First" },
      });
      const { json: created } = await api(`/channel/server/${serverId}`, owner, {
        method: "POST",
        body: { name: "moving", type: "SERVER_TEXT", categoryId: first.category.id },
      });
      assert.strictEqual(created.channel.syncedWithCategory, true);

      await api(`/channel/server/${serverId}/${created.channel.id}`, owner, {
        method: "PATCH",
        body: { categoryId: null },
      });
      assert.strictEqual((await database.Channel.findByPk(created.channel.id)).syncedWithCategory, false);
    });
  });

  describe("duplicating a channel", () => {
    it("copies type, category, limits and permissions just below the original", async () => {
      const { json: secret } = await api(`/channel/server/${serverId}`, owner, {
        method: "POST",
        body: { name: "secret", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [roles.moderator.id] },
      });
      await api(`/channel/server/${serverId}/${secret.channel.id}`, owner, {
        method: "PATCH",
        body: { slowModeSeconds: 10, description: "for mods" },
      });

      const { res, json } = await api(`/channel/server/${serverId}/${secret.channel.id}/duplicate`, owner, {
        method: "POST",
        body: { name: "secret-2" },
      });
      assert.strictEqual(res.status, 200);
      const copy = json.channel;
      assert.strictEqual(copy.name, "secret-2");
      assert.strictEqual(copy.isPrivate, true);
      assert.strictEqual(copy.slowModeSeconds, 10);
      assert.strictEqual(copy.description, "for mods");
      assert.deepStrictEqual(copy.accessRoleIds, [roles.moderator.id]);

      const original = await database.Channel.findByPk(secret.channel.id);
      assert.strictEqual(copy.position, original.position + 1);

      // copying who can see it is handing out access
      await api(`/role/${serverId}/${roles.moderator.id}`, owner, {
        method: "PATCH",
        body: { permissions: { create_channels: true, ban_members: true, create_invites: true } },
      });
      const { res: refused } = await api(`/channel/server/${serverId}/${secret.channel.id}/duplicate`, mod, {
        method: "POST",
        body: {},
      });
      assert.strictEqual(refused.status, 403);
    });
  });

  describe("bans", () => {
    const ban = (target: TestUser, body: Record<string, unknown> = {}, actor = owner) =>
      api(`/moderation/servers/${serverId}/bans/${target.guid}`, actor, { method: "POST", body });

    it("bans someone by user id before they ever join", async () => {
      const { res } = await ban(outsider, { note: "known spammer" });
      assert.strictEqual(res.status, 200);
      const { res: added } = await invite(outsider);
      assert.strictEqual(added.status, 403);

      const { res: nobody } = await api(`/moderation/servers/${serverId}/bans/user:test.local:nobody`, owner, {
        method: "POST",
        body: {},
      });
      assert.strictEqual(nobody.status, 404);

      // someone never in the server is not sent a notice about it
      const { json: notices } = await api("/moderation/notices", outsider);
      assert.deepStrictEqual(notices.notices, []);
    });

    it("lifts a temporary ban by itself once it runs out", async () => {
      const { res } = await ban(alice, { durationSeconds: 3600 });
      assert.strictEqual(res.status, 200);
      const { json } = await api(`/moderation/servers/${serverId}/bans`, owner);
      assert.ok(Date.parse(json.bans[0].expiresAt) > Date.now());

      await database.ServerBan.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { userId: alice.id } });
      assert.strictEqual((await invite(alice)).res.status, 200);
      const { json: after } = await api(`/moderation/servers/${serverId}/bans`, owner);
      assert.deepStrictEqual(after.bans, []);

      const { res: tooShort } = await ban(alice, { durationSeconds: 5 });
      assert.strictEqual(tooShort.status, 400);
    });

    it("hides their recent messages rather than deleting them, and can show them again", async () => {
      await send(alice, generalId, "old");
      await database.Message.update(
        { createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
        { where: { createdBy: alice.id } },
      );
      await send(alice, generalId, "spam one");
      await send(alice, generalId, "spam two");

      const { json: before } = await api("/read", mod);
      assert.strictEqual(before.unreadCounts[generalId] >= 2, true);

      const { res } = await ban(alice, { hideMessagesSeconds: 3600, message: "spam" });
      assert.strictEqual(res.status, 200);

      const messages = await database.Message.findAll({ where: { createdBy: alice.id }, order: [["id", "ASC"]] });
      assert.strictEqual(messages.length, 3, "nothing is deleted");
      assert.deepStrictEqual(
        messages.map((message: any) => message.hiddenReason),
        [null, "ban", "ban"],
      );

      // the listing carries it, so clients can show it collapsed
      const { json: listing } = await api(`/message/channel/${generalId}`, mod);
      const spam = listing.items.find((item: any) => item.content === "spam one");
      assert.strictEqual(spam.hiddenReason, "ban");

      // and a hidden message is not waiting to be read
      const { json: counts } = await api("/read", mod);
      assert.strictEqual(counts.unreadCounts[generalId], before.unreadCounts[generalId] - 2);

      const { res: unban } = await api(
        `/moderation/servers/${serverId}/bans/${alice.guid}?unhideMessages=true`,
        owner,
        {
          method: "DELETE",
        },
      );
      assert.strictEqual(unban.status, 200);
      assert.strictEqual(await database.Message.count({ where: { hiddenReason: "ban" } }), 0);

      await invite(alice);
      const { res: hideAll } = await ban(alice, { hideMessagesSeconds: "all" });
      assert.strictEqual(hideAll.status, 200);
      assert.strictEqual(await database.Message.count({ where: { createdBy: alice.id, hiddenReason: "ban" } }), 3);

      const { res: bad } = await ban(mod, { hideMessagesSeconds: "some" });
      assert.strictEqual(bad.status, 400);
    });
  });

  describe("audit log", () => {
    it("records bans, role edits and channel deletions for those allowed to read it", async () => {
      await api(`/moderation/servers/${serverId}/bans/${outsider.guid}`, mod, {
        method: "POST",
        body: { message: "no" },
      });
      await api(`/role/${serverId}/${roles.member.id}`, owner, {
        method: "PATCH",
        body: { name: "Regulars", permissions: { create_invites: true } },
      });
      await api(`/channel/server/${serverId}/${voiceId}`, owner, { method: "DELETE" });

      const { res: denied } = await api(`/server/${serverId}/audit-log`, alice);
      assert.strictEqual(denied.status, 403);

      const { res, json } = await api(`/server/${serverId}/audit-log`, mod);
      assert.strictEqual(res.status, 200);
      const actions = json.entries.map((entry: any) => entry.action);
      assert.deepStrictEqual(actions.slice(0, 3), ["channel_delete", "role_update", "member_ban"]);

      const [deletion, roleEdit, banEntry] = json.entries;
      assert.strictEqual(deletion.targetName, "General Voice");
      assert.strictEqual(deletion.actor.id, owner.id);
      assert.deepStrictEqual(roleEdit.details.name, { from: "Member", to: "Regulars" });
      assert.deepStrictEqual(roleEdit.details.permissionsAdded, ["create_invites"]);
      assert.strictEqual(banEntry.actor.id, mod.id);
      assert.strictEqual(banEntry.targetId, outsider.id);

      // a page at a time, oldest pages after newest
      const { json: first } = await api(`/server/${serverId}/audit-log?limit=1`, mod);
      assert.strictEqual(first.entries.length, 1);
      assert.strictEqual(first.hasMore, true);
      const { json: second } = await api(`/server/${serverId}/audit-log?limit=1&before=${first.entries[0].id}`, mod);
      assert.strictEqual(second.entries[0].action, "role_update");

      const { json: filtered } = await api(`/server/${serverId}/audit-log?action=member_ban`, mod);
      assert.ok(filtered.entries.every((entry: any) => entry.action === "member_ban"));
    });
  });
});
