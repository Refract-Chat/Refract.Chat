import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { MAX_BADGES_PER_SCOPE } from "@refract-chat/sdk";

import { createTestServer, createTestUser, generateTestToken, apiFetch, joinServer, befriend } from "../helpers";
import { makeAnimatedGif, TINY_PNG, uploadBinary } from "../images";
import database from "../../models";
import UserService from "../../src/services/user";
import AutoBadgeService from "../../src/services/autoBadge";
import FriendshipService from "../../src/services/friendship";
import storage from "../../src/redis/redis";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

const api = (path: string, user: TestUser, options: { method?: string; body?: unknown } = {}) =>
  apiFetch(baseUrl, path, { ...options, token: user.token } as any);

const profileBadges = async (viewer: TestUser, target: TestUser) =>
  (await api(`/user/${target.guid}/profile`, viewer)).json.profile.badges;

describe("badges", () => {
  let owner: TestUser; // owns the server
  let member: TestUser; // an ordinary member
  let manager: TestUser; // a member whose role has manage_badges
  let outsider: TestUser; // not in the server
  let admin: TestUser; // instance admin, not in the server
  let serverId: number;

  const createServerBadge = (user: TestUser, body: Record<string, unknown>) =>
    api(`/badges/server/${serverId}`, user, { method: "POST", body });

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    owner = await createTestUser("badge-owner@test.com");
    member = await createTestUser("badge-member@test.com");
    manager = await createTestUser("badge-manager@test.com");
    outsider = await createTestUser("badge-outsider@test.com");
    admin = await createTestUser("badge-admin@test.com");
    await UserService.setInstanceRole(admin.id, "ADMIN");

    serverId = (await api("/server", owner, { method: "POST", body: { name: "Badged" } })).json.server.id;
    for (const user of [member, manager]) {
      await joinServer(baseUrl, serverId, owner.token, user.token);
    }
    const { json: role } = await api(`/role/${serverId}`, owner, {
      method: "POST",
      body: { name: "Badge wranglers", permissions: { manage_badges: true } },
    });
    assert.ok(role.role?.id, JSON.stringify(role));
    await api(`/role/${serverId}/member/${manager.guid}`, owner, { method: "POST", body: { roleId: role.role.id } });
  });

  describe("server badges", () => {
    it("can be made by the owner and by roles with manage_badges, and no one else", async () => {
      assert.equal((await createServerBadge(owner, { name: "Founder", emoji: "🏆" })).res.status, 201);
      assert.equal((await createServerBadge(manager, { name: "Helper", emoji: "🤝" })).res.status, 201);
      assert.equal((await createServerBadge(member, { name: "Nope" })).res.status, 403);
      assert.equal((await createServerBadge(outsider, { name: "Nope" })).res.status, 403);

      const { json } = await api(`/badges/server/${serverId}`, manager);
      assert.deepEqual(
        json.badges.map((badge: any) => badge.name),
        ["Founder", "Helper"],
      );
      assert.equal((await api(`/badges/server/${serverId}`, member)).res.status, 403);
    });

    it("checks names, emoji and colours", async () => {
      await createServerBadge(owner, { name: "Unique" });
      for (const [body, pattern] of [
        [{ name: "" }, /name/],
        [{ name: "x".repeat(33) }, /at most 32/],
        [{ name: "unique" }, /already a badge/],
        [{ name: "Bad emoji", emoji: "abc" }, /emoji/],
        [{ name: "Bad colour", color: "gold" }, /colour/],
        [{ name: "Long description", description: "d".repeat(191) }, /at most 190/],
      ] as const) {
        const { res, json } = await createServerBadge(owner, body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match(json.error.message, pattern);
      }
    });

    it("takes an uploaded picture, animated or not", async () => {
      const upload = await uploadBinary(
        baseUrl,
        manager.token,
        "badge_icon",
        "star.gif",
        await makeAnimatedGif(),
        "image/gif",
      );
      assert.equal(upload.status, 200);
      const { res, json } = await createServerBadge(manager, { name: "Star", icon: upload.json.media.id });
      assert.equal(res.status, 201);
      assert.equal(json.badge.icon.url, `/api/v1/media/badge_icon/${upload.json.media.guid}`);
      assert.equal((await database.Media.findByPk(upload.json.media.id)).status, "linked");

      // someone else's upload cannot be used
      const other = await uploadBinary(baseUrl, member.token, "badge_icon", "x.png", TINY_PNG);
      const refused = await createServerBadge(manager, { name: "Stolen", icon: other.json.media.id });
      assert.equal(refused.res.status, 400);
    });

    it("can only be given to members, and shows only to people who share the server", async () => {
      const { json } = await createServerBadge(manager, { name: "Helper", emoji: "🤝", color: "#F1C40F" });
      const badgeId = json.badge.id;

      const refused = await api(`/badges/${badgeId}/holders/${outsider.guid}`, manager, { method: "PUT" });
      assert.equal(refused.res.status, 400);
      assert.match(refused.json.error.message, /members/);

      const given = await api(`/badges/${badgeId}/holders/${member.guid}`, manager, {
        method: "PUT",
        body: { reason: "Answered 100 questions" },
      });
      assert.equal(given.res.status, 200);
      assert.equal(given.json.holder.reason, "Answered 100 questions");
      assert.equal(given.json.holder.assignedBy.id, manager.id);

      const seenByOwner = await profileBadges(owner, member);
      assert.equal(seenByOwner.length, 1);
      assert.equal(seenByOwner[0].name, "Helper");
      assert.equal(seenByOwner[0].serverName, "Badged");
      assert.equal(seenByOwner[0].color, "#f1c40f");
      assert.equal(seenByOwner[0].reason, "Answered 100 questions");
      assert.deepEqual(await profileBadges(outsider, member), []);

      // it stops showing when they leave, and would come back if they rejoined
      await database.ServerMember.destroy({ where: { serverId, userId: member.id } });
      assert.deepEqual(await profileBadges(owner, member), []);
      assert.equal(await database.UserBadge.count({ where: { badgeId } }), 1);
    });

    it("updates the reason when given again, and can be taken away", async () => {
      const { json } = await createServerBadge(owner, { name: "Helper" });
      const badgeId = json.badge.id;
      await api(`/badges/${badgeId}/holders/${member.guid}`, owner, { method: "PUT", body: { reason: "first" } });
      await api(`/badges/${badgeId}/holders/${member.guid}`, owner, { method: "PUT", body: { reason: "second" } });
      assert.equal(await database.UserBadge.count({ where: { badgeId } }), 1);
      const holders = (await api(`/badges/${badgeId}/holders`, owner)).json.holders;
      assert.equal(holders[0].reason, "second");

      assert.equal(
        (await api(`/badges/${badgeId}/holders/${member.guid}`, owner, { method: "DELETE" })).res.status,
        200,
      );
      assert.equal(
        (await api(`/badges/${badgeId}/holders/${member.guid}`, owner, { method: "DELETE" })).res.status,
        404,
      );
      assert.deepEqual(await profileBadges(owner, member), []);
    });

    it("cannot be managed from another server", async () => {
      const { json } = await createServerBadge(owner, { name: "Ours" });
      const otherServer = (await api("/server", outsider, { method: "POST", body: { name: "Other" } })).json.server.id;
      assert.ok(otherServer);
      for (const [method, path] of [
        ["PATCH", `/badges/${json.badge.id}`],
        ["DELETE", `/badges/${json.badge.id}`],
        ["GET", `/badges/${json.badge.id}/holders`],
        ["PUT", `/badges/${json.badge.id}/holders/${member.guid}`],
      ]) {
        const { res } = await api(path, outsider, {
          method,
          body: method === "PATCH" ? { name: "Theirs" } : undefined,
        });
        assert.equal(res.status, 403, `${method} ${path}`);
      }
    });

    it("goes away with its holders when deleted", async () => {
      const upload = await uploadBinary(baseUrl, owner.token, "badge_icon", "x.png", TINY_PNG);
      const { json } = await createServerBadge(owner, { name: "Doomed", icon: upload.json.media.id });
      await api(`/badges/${json.badge.id}/holders/${member.guid}`, owner, { method: "PUT" });

      assert.equal((await api(`/badges/${json.badge.id}`, owner, { method: "DELETE" })).res.status, 200);
      assert.equal(await database.Badge.count(), 0);
      assert.equal(await database.UserBadge.count(), 0);
      assert.equal((await database.Media.findByPk(upload.json.media.id)).status, "removed");
    });

    it("goes away with its server", async () => {
      const { json } = await createServerBadge(owner, { name: "Local" });
      await api(`/badges/${json.badge.id}/holders/${member.guid}`, owner, { method: "PUT" });
      const { res } = await api(`/server/${serverId}`, owner, { method: "DELETE" });
      assert.equal(res.status, 200);
      assert.equal(await database.Badge.count({ where: { serverId } }), 0);
      assert.equal(await database.UserBadge.count({ where: { serverId } }), 0);
    });

    it("is recorded in the audit log", async () => {
      const { json } = await createServerBadge(manager, { name: "Logged" });
      await api(`/badges/${json.badge.id}/holders/${member.guid}`, manager, { method: "PUT" });
      await api(`/badges/${json.badge.id}/holders/${member.guid}`, manager, { method: "DELETE" });
      const entries = await database.ServerAuditLog.findAll({ where: { serverId }, order: [["id", "ASC"]] });
      const badgeEntries = entries.filter((entry: any) => entry.action.startsWith("badge_"));
      assert.deepEqual(
        badgeEntries.map((entry: any) => entry.action),
        ["badge_create", "badge_assign", "badge_unassign"],
      );
      assert.equal(badgeEntries[1].targetId, member.id);
    });

    it("is limited in number per server", async () => {
      await database.Badge.bulkCreate(
        Array.from({ length: MAX_BADGES_PER_SCOPE }, (_value, index) => ({ serverId, name: `b${index}` })),
      );
      const { res, json } = await createServerBadge(owner, { name: "One too many" });
      assert.equal(res.status, 400);
      assert.match(json.error.message, /at most/);
    });
  });

  describe("instance badges", () => {
    it("are made and given out by instance admins only", async () => {
      assert.equal((await api("/badges/instance", owner, { method: "POST", body: { name: "Nope" } })).res.status, 403);
      assert.equal((await api("/badges/instance", owner)).res.status, 403);

      const { res, json } = await api("/badges/instance", admin, {
        method: "POST",
        body: { name: "Easter egg hunter", description: "Found the hidden egg", emoji: "🥚" },
      });
      assert.equal(res.status, 201);
      assert.equal(json.badge.serverId, 0);

      // a server manager cannot give out an instance badge
      assert.equal(
        (await api(`/badges/${json.badge.id}/holders/${member.guid}`, owner, { method: "PUT" })).res.status,
        403,
      );
      // but an admin can give it to anyone, in any server or none
      assert.equal(
        (await api(`/badges/${json.badge.id}/holders/${outsider.guid}`, admin, { method: "PUT" })).res.status,
        200,
      );
    });

    it("show on profiles to everyone, before server badges", async () => {
      const { json: server } = await createServerBadge(owner, { name: "Local" });
      const { json: instance } = await api("/badges/instance", admin, { method: "POST", body: { name: "Global" } });
      await api(`/badges/${server.badge.id}/holders/${member.guid}`, owner, { method: "PUT" });
      await api(`/badges/${instance.badge.id}/holders/${member.guid}`, admin, { method: "PUT" });

      assert.deepEqual(
        (await profileBadges(owner, member)).map((badge: any) => badge.name),
        ["Global", "Local"],
      );
      assert.deepEqual(
        (await profileBadges(outsider, member)).map((badge: any) => badge.name),
        ["Global"],
      );
    });

    it("let an instance admin manage any server's badges too", async () => {
      const { json } = await createServerBadge(owner, { name: "Local" });
      const { res } = await api(`/badges/${json.badge.id}`, admin, { method: "PATCH", body: { name: "Renamed" } });
      assert.equal(res.status, 200);
    });
  });

  describe("holding badges", () => {
    it("lets a holder hide a badge from their profile, and see it in their own list", async () => {
      const { json } = await createServerBadge(owner, { name: "Embarrassing" });
      await api(`/badges/${json.badge.id}/holders/${member.guid}`, owner, { method: "PUT" });

      const hidden = await api(`/user/badges/${json.badge.id}`, member, { method: "PATCH", body: { hidden: true } });
      assert.equal(hidden.res.status, 200);
      assert.equal(hidden.json.badge.hidden, true);
      assert.deepEqual(await profileBadges(owner, member), []);

      const own = (await api("/user/badges", member)).json.badges;
      assert.equal(own.length, 1);
      assert.equal(own[0].hidden, true);

      await api(`/user/badges/${json.badge.id}`, member, { method: "PATCH", body: { hidden: false } });
      assert.equal((await profileBadges(owner, member)).length, 1);
    });

    it("cannot hide a badge they do not hold", async () => {
      const { json } = await createServerBadge(owner, { name: "Theirs" });
      const { res } = await api(`/user/badges/${json.badge.id}`, member, { method: "PATCH", body: { hidden: true } });
      assert.equal(res.status, 404);
    });
  });

  describe("auto-assigned badges", () => {
    const buzzRule = { groups: [{ conditions: [{ field: "action.buzz", operator: "first_time" }] }] };
    const hexagonRule = {
      groups: [{ conditions: [{ field: "profile.avatar_shape", operator: "is", value: "hexagon" }] }],
    };
    const cakeRule = {
      groups: [{ conditions: [{ field: "account.created", operator: "years_at_least", value: 1 }] }],
    };

    const createInstanceBadge = async (body: Record<string, unknown>) => {
      const { res, json } = await api("/badges/instance", admin, { method: "POST", body });
      assert.equal(res.status, 201, JSON.stringify(json));
      await AutoBadgeService.idle();
      return json.badge;
    };
    const ownBadges = async (user: TestUser) => {
      await AutoBadgeService.idle();
      return (await api("/user/badges", user)).json.badges as any[];
    };

    it("are set up by instance admins, on instance badges, and only with a valid rule", async () => {
      const refused = [
        [{ name: "No rule", autoAssign: true }, /Build a rule/],
        [{ name: "Bad rule", autoAssign: true, autoRule: { groups: [] } }, /at least one condition/],
        [
          {
            name: "Bad count",
            autoAssign: true,
            autoRule: { groups: [{ conditions: [{ field: "action.message", operator: "at_least", value: 0 }] }] },
          },
          /whole number/,
        ],
      ] as const;
      for (const [body, pattern] of refused) {
        const { res, json } = await api("/badges/instance", admin, { method: "POST", body });
        assert.equal(res.status, 400, body.name);
        assert.match(json.error.message, pattern);
      }

      const server = await createServerBadge(owner, { name: "Server auto", autoAssign: true, autoRule: buzzRule });
      assert.equal(server.res.status, 400);
      assert.match(server.json.error.message, /Only instance badges/);

      // a rule can be kept while switched off, then switched on alone
      const badge = await createInstanceBadge({ name: "MSN Messenger", emoji: "📟", autoRule: buzzRule });
      assert.equal(badge.autoAssign, false);
      assert.deepEqual(badge.autoRule, buzzRule);
      const { json } = await api(`/badges/${badge.id}`, admin, { method: "PATCH", body: { autoAssign: true } });
      assert.equal(json.badge.autoAssign, true);
      assert.equal(
        (await api(`/badges/${badge.id}`, admin, { method: "PATCH", body: { autoRule: null } })).res.status,
        400,
      );
      assert.equal(
        (await api(`/badges/${badge.id}`, member, { method: "PATCH", body: { autoAssign: false } })).res.status,
        403,
      );
    });

    it("counts an action only once a rule asks about it, and awards it the first time after", async () => {
      await befriend(member.id, outsider.id);
      const dm = (await api("/channel/private", member, { method: "POST", body: { userGuids: [outsider.guid] } })).json
        .channel;
      const buzz = () => api(`/message/channel/${dm.id}/buzz`, member, { method: "POST" });

      assert.equal((await buzz()).res.status, 200);
      await AutoBadgeService.idle();
      assert.equal(await database.UserActionCount.count(), 0);

      const badge = await createInstanceBadge({ name: "MSN Messenger", autoAssign: true, autoRule: buzzRule });
      assert.deepEqual(await ownBadges(member), [], "buzzing before the rule existed does not count");

      // buzzing again needs the cooldown, a real redis key, out of the way
      await storage.client.del(`buzz_cooldown:${member.id}:${dm.id}`);
      assert.equal((await buzz()).res.status, 200);

      const [earned] = await ownBadges(member);
      assert.equal(earned.badgeId, badge.id);
      assert.equal(earned.auto, true);
      assert.equal(earned.seen, false);
      assert.deepEqual(await ownBadges(outsider), []);

      const { json } = await api(`/badges/${badge.id}/holders`, admin);
      assert.equal(json.holders[0].auto, true);
      assert.equal(json.holders[0].assignedBy, null);
    });

    it("awards profile rules when the profile is saved", async () => {
      const badge = await createInstanceBadge({
        name: "Bestagon",
        emoji: "🔷",
        autoAssign: true,
        autoRule: hexagonRule,
      });
      await api("/user", member, { method: "PATCH", body: { avatarShape: "square" } });
      assert.deepEqual(await ownBadges(member), []);
      await api("/user", member, { method: "PATCH", body: { avatarShape: "hexagon" } });
      assert.deepEqual(
        (await ownBadges(member)).map((held) => held.badgeId),
        [badge.id],
      );
    });

    it("gives a switched-on rule to everyone who already meets it, except accounts not yet approved", async () => {
      const yearAgo = new Date(Date.now() - 400 * 86_400_000);
      await database.User.update({ createdAt: yearAgo }, { where: { id: [member.id, outsider.id] }, silent: true });
      await UserService.setInstanceRole(outsider.id, "NEW");

      const badge = await createInstanceBadge({ name: "Cake", emoji: "🎂", autoAssign: true, autoRule: cakeRule });
      assert.deepEqual(
        (await ownBadges(member)).map((held) => held.badgeId),
        [badge.id],
      );
      assert.deepEqual(await ownBadges(owner), [], "a new account has no anniversary yet");
      assert.equal(await database.UserBadge.count({ where: { userId: outsider.id } }), 0);

      // switched off, nobody new gets it; the holder keeps theirs
      await api(`/badges/${badge.id}`, admin, { method: "PATCH", body: { autoAssign: false } });
      await database.User.update({ createdAt: yearAgo }, { where: { id: owner.id }, silent: true });
      assert.equal(await AutoBadgeService.sweep(), 0);
      assert.equal((await ownBadges(member)).length, 1);
    });

    it("announces every new badge until it has been seen, by rule or by hand", async () => {
      const handed = await createInstanceBadge({ name: "Handed out" });
      await api(`/badges/${handed.id}/holders/${member.guid}`, admin, { method: "PUT", body: {} });
      let [held] = await ownBadges(member);
      assert.equal(held.seen, false);
      assert.equal(held.auto, false);

      assert.equal(
        (await api("/user/badges/seen", member, { method: "POST", body: { badgeIds: [handed.id] } })).res.status,
        200,
      );
      [held] = await ownBadges(member);
      assert.equal(held.seen, true);
      assert.equal(
        (await api("/user/badges/seen", member, { method: "POST", body: { badgeIds: ["x"] } })).res.status,
        400,
      );

      // changing the reason on a badge already held is not a new award
      await api(`/badges/${handed.id}/holders/${member.guid}`, admin, { method: "PUT", body: { reason: "again" } });
      [held] = await ownBadges(member);
      assert.equal(held.seen, true);
    });
  });
});
