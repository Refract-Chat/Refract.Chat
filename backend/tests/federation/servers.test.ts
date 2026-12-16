import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import {
  IFederatedServerSnapshot,
  SocketEventType,
  combineChannelPermissions,
  guidInstance,
  hasChannelPermission,
  serializePermissions,
} from "@refract-chat/sdk";

import database from "../../models";
import { STANDARD_ROLES } from "../../src/lib/standardRoles";
import FederationAvailability from "../../src/federation/availability";
import { FederationRequestError } from "../../src/federation/client";
import FederationServers from "../../src/federation/servers";
import { MANAGED_ROUTES } from "../../src/federation/manage";
import { serverRouter } from "../../src/routes/api/server";
import { serverRoleRouter } from "../../src/routes/api/role";
import { channelRouter } from "../../src/routes/api/channel";
import { moderationRouter } from "../../src/routes/api/moderation";
import { livekitRouter } from "../../src/routes/api/livekit";
import { soundboardRouter } from "../../src/routes/api/soundboard";
import { calendarRouter } from "../../src/routes/api/calendar";
import { botRouter } from "../../src/routes/api/bot";
import { BOT_RATE_LIMITS } from "../../src/services/botRateLimit";
import BotAccessService from "../../src/services/botAccess";
import PermissionService from "../../src/services/permission";
import storage from "../../src/redis/redis";
import { checkActivity } from "../../src/federation/schema";
import { TINY_PNG } from "../images";
import FederationMessages from "../../src/federation/messages";
import FederationOutgoing from "../../src/federation/outgoing";
import SocketService from "../../src/services/socket";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  LOCAL,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
  wireMessage,
} from "./fixtures";

let httpServer: http.Server;
let baseUrl: string;
let origin: string;
let remote: FakeInstance;
let alice: { id: number; guid: string; username: string; token: string };
let aliceGuid: string;

describe("federation: servers and messages", () => {
  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-server-${Date.now()}@test.com`);
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });

  afterEach(resetFederationStubs);

  after(() => {
    httpServer.close();
  });

  describe("a server we own, with a member from elsewhere", () => {
    let serverId: number;
    let channelId: number;
    let channelGuid: string;
    let code: string;
    let bob: ReturnType<FakeInstance["user"]>;

    beforeEach(async () => {
      bob = remote.user("bob");
      const created = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: alice.token,
        body: { name: "Home" },
      });
      serverId = created.json.server.id;
      const channels = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: alice.token });
      const text = channels.json.channels.find((channel: any) => channel.type === "SERVER_TEXT");
      channelId = text.id;
      channelGuid = text.guid;
      const link = await apiFetch(baseUrl, `/server/${serverId}/invite-links`, {
        method: "POST",
        token: alice.token,
        body: {},
      });
      code = link.json.link.code;
    });

    it("lets them join with an invite, sending their instance the server and its recent messages", async () => {
      await apiFetch(baseUrl, `/message/channel/${channelId}`, {
        method: "POST",
        token: alice.token,
        body: { content: "before" },
      });
      const { delivered } = captureFederation((domain, method, path) => {
        assert.equal(path, `/users/${encodeURIComponent(bob.guid)}`);
        return { success: true, user: bob };
      });

      const preview = await remote.send(origin, "GET", `/invites/${code}`, undefined, { actor: bob.guid });
      assert.equal(preview.res.status, 200, JSON.stringify(preview.json));
      assert.equal(preview.json.invite.server.name, "Home");

      const joined = await remote.send(origin, "POST", `/invites/${code}/join`, undefined, { actor: bob.guid });
      assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
      const snapshot: IFederatedServerSnapshot = joined.json.snapshot;
      assert.equal(snapshot.server.ownerGuid, aliceGuid);
      assert.deepEqual(new Set(snapshot.members.map((member) => member.userGuid)), new Set([aliceGuid, bob.guid]));
      assert.ok(snapshot.channels.some((channel) => channel.guid === channelGuid));
      assert.equal(snapshot.roles.length, STANDARD_ROLES.length);
      assert.deepEqual(
        joined.json.messages.map((message: any) => message.content),
        ["before"],
      );

      // bob is now a member here, as his copy
      const shadow = await database.User.findOne({ where: { guid: bob.guid } });
      assert.ok(await database.ServerMember.findOne({ where: { serverId, userId: shadow.id } }));
      // and his instance is sent the server as it changes
      assert.ok(
        delivered.some((entry) => entry.activity.type === "server.snapshot" && entry.domain === "remote.example"),
      );
    });

    describe("once they have joined", () => {
      let delivered: ReturnType<typeof captureFederation>["delivered"];

      beforeEach(async () => {
        ({ delivered } = captureFederation(() => ({ success: true, user: bob })));
        await remote.send(origin, "POST", `/invites/${code}/join`, undefined, { actor: bob.guid });
        delivered.length = 0;
      });

      it("serves bounded history pages with both cursors and a maximum of 100 messages", async () => {
        const start = Date.now() - 200_000;
        await database.Message.bulkCreate(
          Array.from({ length: 105 }, (_, index) => ({
            guid: `message:${LOCAL}:${crypto.randomUUID()}`,
            channelId,
            createdBy: alice.id,
            content: `page ${index}`,
            createdAt: new Date(start + index * 1000),
            updatedAt: new Date(start + index * 1000),
          })),
        );
        const path = `/channels/${encodeURIComponent(channelGuid)}/messages`;
        const latest = await remote.send(origin, "GET", `${path}?limit=500`, undefined, { actor: bob.guid });
        assert.equal(latest.res.status, 200, JSON.stringify(latest.json));
        assert.equal(latest.json.messages.length, 100);
        assert.equal(latest.json.messages[0].content, "page 104");
        const after = encodeURIComponent(new Date(start + 98_000).toISOString());
        const before = encodeURIComponent(new Date(start + 102_000).toISOString());
        const bounded = await remote.send(
          origin,
          "GET",
          `${path}?limit=100&after=${after}&before=${before}`,
          undefined,
          { actor: bob.guid },
        );
        assert.equal(bounded.res.status, 200, JSON.stringify(bounded.json));
        assert.deepEqual(
          bounded.json.messages.map((message: any) => message.content),
          ["page 101", "page 100", "page 99"],
        );
      });

      it("sends their instance each message, edit and deletion", async () => {
        const sent = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
          method: "POST",
          token: alice.token,
          body: { content: "hi bob" },
        });
        const created = delivered.find((entry) => entry.activity.type === "message.created");
        assert.equal(created?.domain, "remote.example");
        assert.equal((created!.activity.payload as any).message.content, "hi bob");
        assert.equal((created!.activity.payload as any).message.channelGuid, channelGuid);

        await apiFetch(baseUrl, `/message/channel/${channelId}/${sent.json.message.id}`, {
          method: "PATCH",
          token: alice.token,
          body: { content: "hi bob!" },
        });
        assert.equal(
          (delivered.find((entry) => entry.activity.type === "message.updated")!.activity.payload as any).message
            .content,
          "hi bob!",
        );

        await apiFetch(baseUrl, `/message/channel/${channelId}/${sent.json.message.id}`, {
          method: "DELETE",
          token: alice.token,
        });
        const deleted = delivered.find((entry) => entry.activity.type === "message.deleted")!;
        assert.equal((deleted.activity.payload as any).messageGuid, sent.json.message.guid);
      });

      it("takes their messages under the same rules as ours, with mentions by GUID", async () => {
        const guid = remote.guid("message");
        const res = await remote.send(
          origin,
          "POST",
          `/channels/${encodeURIComponent(channelGuid)}/messages`,
          { guid, content: `hello <@guid:${aliceGuid}>` },
          { actor: bob.guid },
        );
        assert.equal(res.res.status, 200, JSON.stringify(res.json));
        assert.equal(res.json.message.content, `hello <@guid:${aliceGuid}>`);
        // stored under the name bob's instance gave it
        assert.equal(res.json.message.guid, guid);

        // bob's instance hears of it as everyone does, in case our answer never reached it
        assert.ok(
          delivered.some((entry) => entry.activity.type === "message.created" && entry.domain === remote.domain),
        );

        const stored = await database.Message.findOne({ where: { guid: res.json.message.guid } });
        assert.equal(stored.content, `hello <@user:${alice.id}>`);
        assert.deepEqual(stored.mentionUserIds, [alice.id]);

        // bob may edit his own message, not alice's
        const edited = await remote.send(
          origin,
          "PATCH",
          `/messages/${encodeURIComponent(stored.guid)}`,
          { content: "edited" },
          { actor: bob.guid },
        );
        assert.equal(edited.json.message.content, "edited");
        const mine = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
          method: "POST",
          token: alice.token,
          body: { content: "mine" },
        });
        const refused = await remote.send(
          origin,
          "PATCH",
          `/messages/${encodeURIComponent(mine.json.message.guid)}`,
          { content: "nope" },
          { actor: bob.guid },
        );
        assert.equal(refused.res.status, 403);

        const deleted = await remote.send(origin, "DELETE", `/messages/${encodeURIComponent(stored.guid)}`, undefined, {
          actor: bob.guid,
        });
        assert.equal(deleted.res.status, 200);
        assert.equal(await database.Message.count({ where: { guid: stored.guid } }), 0);
      });

      it("stores a message sent again under the same name once, and refuses a name already taken", async () => {
        const guid = remote.guid("message");
        const send = (body: object, actor = bob.guid, path = `/channels/${encodeURIComponent(channelGuid)}/messages`) =>
          remote.send(origin, "POST", path, body, { actor });
        const first = await send({ guid, content: "once" });
        assert.equal(first.res.status, 200, JSON.stringify(first.json));
        const created = () => delivered.filter((entry) => entry.activity.type === "message.created").length;
        const events = created();

        const again = await send({ guid, content: "once" });
        assert.equal(again.res.status, 200);
        assert.equal(again.json.message.guid, guid);
        assert.equal(await database.Message.count({ where: { guid } }), 1);
        assert.equal(created(), events);

        // someone else can't take the name, nor can it be used in another channel
        const carol = remote.user("carol");
        captureFederation(() => ({ success: true, user: carol }));
        await remote.send(origin, "POST", `/invites/${code}/join`, undefined, { actor: carol.guid });
        const taken = await send({ guid, content: "mine now" }, carol.guid);
        assert.equal(taken.res.status, 409);
        assert.equal(taken.json.error.code, "guid_conflict");

        // and only bob's own instance names bob's messages
        const named = await send({ guid: `message:other.example:${guid.split(":").at(-1)}`, content: "x" });
        assert.equal(named.res.status, 400);
        const unnamed = await send({ content: "x" });
        assert.equal(unnamed.res.status, 400);
      });

      it("refuses messages to channels they can't see, or without someone to act for", async () => {
        const noActor = await remote.send(origin, "POST", `/channels/${encodeURIComponent(channelGuid)}/messages`, {
          guid: remote.guid("message"),
          content: "x",
        });
        assert.equal(noActor.res.status, 403);
        const stranger = remote.user("mallory");
        captureFederation(() => ({ success: true, user: stranger }));
        const notMember = await remote.send(
          origin,
          "POST",
          `/channels/${encodeURIComponent(channelGuid)}/messages`,
          { guid: remote.guid("message"), content: "x" },
          { actor: stranger.guid },
        );
        assert.equal(notMember.res.status, 404);
      });

      it("tells their instance they are gone when they leave", async () => {
        const left = await remote.send(
          origin,
          "POST",
          `/servers/${encodeURIComponent((await database.Server.findByPk(serverId)).guid)}/leave`,
          undefined,
          { actor: bob.guid },
        );
        assert.equal(left.res.status, 200);
        const removed = delivered.find((entry) => entry.activity.type === "server.removed");
        assert.deepEqual((removed!.activity.payload as any).userGuids, [bob.guid]);
      });

      describe("managing it from their own instance", () => {
        let serverGuid: string;
        let bobId: number;
        const manage = (body: Record<string, unknown>, actor: string | null = bob.guid) =>
          remote.send(origin, "POST", `/servers/${encodeURIComponent(serverGuid)}/manage`, body, { actor });
        const grant = async (systemKey: string) => {
          const role = await database.ServerRole.findOne({ where: { serverId, systemKey } });
          const granted = await apiFetch(baseUrl, `/role/${serverId}/member/${bob.guid}`, {
            method: "POST",
            token: alice.token,
            body: { roleId: role.id },
          });
          assert.equal(granted.res.status, 200, JSON.stringify(granted.json));
        };

        beforeEach(async () => {
          serverGuid = (await database.Server.findByPk(serverId)).guid;
          bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
        });

        it("refuses what their roles here don't allow, as it would one of ours", async () => {
          const refused = await manage({
            route: "role.create",
            params: { serverId: serverGuid },
            query: {},
            body: { name: "Helpers" },
          });
          assert.equal(refused.res.status, 403, JSON.stringify(refused.json));
          assert.equal(refused.json.error.code, "insufficient_permissions");
          assert.equal(await database.ServerRole.count({ where: { serverId, name: "Helpers" } }), 0);
        });

        it("does what their roles allow, answering in GUIDs with the server as it now is", async () => {
          await grant("admin");
          const category = await database.ChannelCategory.create({
            guid: `category:${LOCAL}:${randomUUID()}`,
            serverId,
            name: "Far",
            position: 0,
          });
          const made = await manage({
            route: "channel.create",
            params: { serverId: serverGuid },
            query: {},
            body: { name: "from-afar", type: "SERVER_TEXT", categoryId: category.guid },
          });
          assert.equal(made.res.status, 200, JSON.stringify(made.json));
          assert.equal(made.json.status, 200);
          const channel = await database.Channel.findOne({ where: { serverId, name: "from-afar" } });
          assert.equal(channel.categoryId, category.id);
          assert.equal(channel.createdBy, bobId);
          assert.deepEqual(made.json.body, { channel: channel.guid });
          // their instance is given the server as it is now, without being told one of its own made the channel
          const held = made.json.snapshot.channels.find((entry: any) => entry.guid === channel.guid);
          assert.equal(held.categoryGuid, category.guid);
          assert.equal(held.createdByGuid, null);
          // and it is on record here as theirs
          const entry = await database.ServerAuditLog.findOne({ where: { serverId, action: "channel_create" } });
          assert.equal(entry.actorId, bobId);

          const renamed = await manage({
            route: "role.update",
            params: {
              serverId: serverGuid,
              roleId: (await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } })).guid,
            },
            query: {},
            body: { name: "Regulars" },
          });
          assert.equal(renamed.res.status, 200, JSON.stringify(renamed.json));
          assert.ok(renamed.json.snapshot.roles.some((role: any) => role.name === "Regulars"));
        });

        it("names nothing outside the server, and takes no id as it stands", async () => {
          await grant("admin");
          const other = await apiFetch(baseUrl, "/server", {
            method: "POST",
            token: alice.token,
            body: { name: "Another" },
          });
          const foreignRole = await database.ServerRole.findOne({
            where: { serverId: other.json.server.id, systemKey: "member" },
          });
          const elsewhere = await manage({
            route: "role.update",
            params: { serverId: serverGuid, roleId: foreignRole.guid },
            query: {},
            body: { name: "Taken over" },
          });
          assert.equal(elsewhere.res.status, 404, JSON.stringify(elsewhere.json));
          assert.equal(elsewhere.json.error.code, "role_not_found");
          assert.notEqual((await foreignRole.reload()).name, "Taken over");

          // an id from their side would name something else here
          const ownRole = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
          const byId = await manage({
            route: "role.assign",
            params: { serverId: serverGuid, userId: bob.guid },
            query: {},
            body: { roleId: ownRole.id },
          });
          assert.equal(byId.res.status, 400, JSON.stringify(byId.json));
          const unlisted = await manage({
            route: "server.update",
            params: { serverId: serverGuid },
            query: {},
            body: { name: "Renamed", ownerId: 1 },
          });
          assert.equal(unlisted.res.status, 400, JSON.stringify(unlisted.json));
          assert.equal((await database.Server.findByPk(serverId)).name, "Home");

          const unknown = await manage({ route: "server.delete", params: { serverId: serverGuid }, query: {} });
          assert.equal(unknown.res.status, 409);
          assert.equal(unknown.json.error.code, "federation_manage_unsupported");
          const nobody = await manage({ route: "role.delete", params: { serverId: serverGuid }, query: {} }, null);
          assert.equal(nobody.res.status, 400);
        });

        it("reads them what only the owner keeps, when their roles allow it, naming people by GUID", async () => {
          const carol = await createTestUser(`fed-manage-carol-${Date.now()}@test.com`);
          const carolGuid = (await database.User.findByPk(carol.id)).guid;
          const banned = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${carol.guid}`, {
            method: "POST",
            token: alice.token,
            body: { message: "spam" },
          });
          assert.equal(banned.res.status, 200, JSON.stringify(banned.json));
          const read = { route: "moderation.bans", params: { serverId: serverGuid }, query: {} };
          assert.equal((await manage(read)).res.status, 403);

          await grant("admin");
          const bans = await manage(read);
          assert.equal(bans.res.status, 200, JSON.stringify(bans.json));
          assert.equal(bans.json.snapshot, undefined);
          assert.equal(bans.json.body.bans.length, 1);
          const [ban] = bans.json.body.bans;
          assert.deepEqual(
            { serverId: ban.serverId, userId: ban.userId, user: ban.user, bannedBy: ban.bannedBy, reason: ban.reason },
            { serverId: serverGuid, userId: carolGuid, user: carolGuid, bannedBy: aliceGuid, reason: "spam" },
          );

          const log = await manage({
            route: "server.audit",
            params: { serverId: serverGuid },
            query: { action: "member_ban" },
          });
          assert.equal(log.res.status, 200, JSON.stringify(log.json));
          assert.deepEqual(
            log.json.body.entries.map((entry: any) => [entry.action, entry.actor, entry.targetType, entry.targetId]),
            [["member_ban", aliceGuid, "user", carolGuid]],
          );
        });

        it("keeps a file they uploaded at home as its own: the server's picture is never another instance's file", async () => {
          const upload = {
            guid: remote.guid("media"),
            mediaType: "server_icon",
            extension: "png",
            fileName: "icon.png",
            size: TINY_PNG.length,
          };
          const { requests } = captureFederation((domain, method, path, options) =>
            options?.bytes ? TINY_PNG : { success: true, user: bob },
          );
          // nothing is fetched for someone whose roles wouldn't let them use it
          const refused = await manage({
            route: "server.update",
            params: { serverId: serverGuid },
            query: {},
            body: { icon: upload },
          });
          assert.equal(refused.res.status, 403, JSON.stringify(refused.json));
          assert.equal(requests.filter((request) => request.options?.bytes).length, 0);
          await grant("admin");
          const pictured = await manage({
            route: "server.update",
            params: { serverId: serverGuid },
            query: {},
            body: { icon: upload },
          });
          assert.equal(pictured.res.status, 200, JSON.stringify(pictured.json));
          // fetched once from the instance that held it, and stored here as theirs
          assert.deepEqual(
            requests.filter((request) => request.options?.bytes).map((request) => [request.domain, request.path]),
            [["remote.example", `/media/${encodeURIComponent(upload.guid)}`]],
          );
          const server = await database.Server.findByPk(serverId);
          const icon = await database.Media.findByPk(server.icon);
          assert.deepEqual(
            [icon.instanceId, icon.createdBy, icon.status, icon.mediaType],
            [null, bobId, "linked", "server_icon"],
          );
          assert.ok(icon.guid.startsWith(`media:${LOCAL}:`));
          assert.equal(pictured.json.snapshot.server.icon.guid, icon.guid);

          // a file held anywhere but the instance asking is never fetched
          const elsewhere = await manage({
            route: "server.update",
            params: { serverId: serverGuid },
            query: {},
            body: { icon: { ...upload, guid: `media:third.example:${randomUUID()}` } },
          });
          assert.equal(elsewhere.res.status, 400, JSON.stringify(elsewhere.json));
          assert.equal((await database.Server.findByPk(serverId)).icon, icon.id);
        });

        it("runs its calendar for them: events are made and read here, in GUIDs, and their instance is told of changes", async () => {
          await grant("admin");
          const enabled = await apiFetch(baseUrl, `/server/${serverId}`, {
            method: "PATCH",
            token: alice.token,
            body: { calendarsEnabled: true },
          });
          assert.equal(enabled.res.status, 200, JSON.stringify(enabled.json));
          delivered.length = 0;
          const startsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          const endsAt = new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString();
          const made = await manage({
            route: "calendar.create",
            params: { serverId: serverGuid },
            query: {},
            body: { name: "Movie night", startsAt, endsAt, channelId: channelGuid, attendeeIds: [aliceGuid] },
          });
          assert.equal(made.res.status, 200, JSON.stringify(made.json));
          const { event } = made.json.body;
          assert.deepEqual(
            [event.serverId, event.createdBy, event.channelId, event.name],
            [serverGuid, bob.guid, channelGuid, "Movie night"],
          );
          assert.deepEqual(new Set(event.attendeeIds), new Set([bob.guid, aliceGuid]));
          assert.deepEqual(event.attendeeResponses, { [bob.guid]: "accepted", [aliceGuid]: "pending" });
          const row = await database.CalendarEvent.findByPk(event.id);
          assert.deepEqual([row.serverId, row.createdBy, row.channelId], [serverId, bobId, channelId]);
          // their instance holds no events: it is told one changed, and asks
          const told = delivered.find((entry) => entry.activity.type === "server.calendar.updated")!;
          const nudge = checkActivity(LOCAL, remote.domain, told.activity) as any;
          assert.deepEqual(nudge.payload, { serverGuid, eventId: event.id, change: "created" });
          // and the snapshot says there is a calendar to ask for
          assert.equal(made.json.snapshot.server.calendarsEnabled, true);

          const listed = await manage({
            route: "calendar.list",
            params: { serverId: serverGuid },
            query: { from: new Date().toISOString(), to: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() },
          });
          assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
          assert.deepEqual(
            listed.json.body.events.map((entry: any) => entry.id),
            [event.id],
          );
          const removed = await manage({
            route: "calendar.delete",
            params: { serverId: serverGuid, eventId: String(event.id) },
            query: {},
          });
          assert.equal(removed.res.status, 200, JSON.stringify(removed.json));
          assert.equal(await database.CalendarEvent.count({ where: { serverId } }), 0);
        });

        describe("and its bots", () => {
          let member: any;
          let settings: Record<string, unknown>;
          const params = (botId?: number) => ({ serverId: serverGuid, ...(botId ? { botId: String(botId) } : {}) });
          const create = () => manage({ route: "bots.create", params: params(), query: {}, body: settings });
          const post = (token: string) =>
            apiFetch(baseUrl, `/message/channel/${channelId}`, { method: "POST", token, body: { content: "beep" } });
          const refuses = async (token: string, why: string) =>
            assert.ok([401, 403, 404].includes((await post(token)).res.status), why);

          beforeEach(async () => {
            member = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
            settings = {
              name: "Helper",
              roleIds: [member.guid],
              serverPermissionMask: "0",
              channelPermissionMask: serializePermissions(combineChannelPermissions("view_channel", "send_messages")),
            };
          });

          it("lets them make one their roles allow and hands them its token, good for as long as they could give it", async () => {
            const refused = await create();
            assert.equal(refused.res.status, 403, JSON.stringify(refused.json));
            assert.equal(await database.ServerBot.count({ where: { serverId } }), 0);

            await grant("admin");
            const made = await create();
            assert.equal(made.res.status, 200, JSON.stringify(made.json));
            assert.equal(made.json.status, 201);
            const { bot, token } = made.json.body;
            // in GUIDs, with them as who made it and who stands behind it
            assert.deepEqual(
              [bot.serverId, bot.createdBy, bot.authorizedBy, bot.roleIds, bot.status],
              [serverGuid, bob.guid, bob.guid, [member.guid], "active"],
            );
            const row = await database.ServerBot.findByPk(bot.id);
            assert.deepEqual([row.serverId, row.createdBy, row.authorizedBy], [serverId, bobId, bobId]);
            // the account it acts as is one of ours, and a member their instance is told of
            const account = await database.User.findByPk(row.userId);
            assert.deepEqual([account.guid, account.isBot, account.instanceId], [bot.userId, true, null]);
            assert.ok(made.json.snapshot.members.some((entry: any) => entry.userGuid === bot.userId));
            // and told it is a bot, where they themselves are a person
            const told = (guid: string) => made.json.snapshot.users.find((user: any) => user.guid === guid);
            assert.deepEqual([told(bot.userId).isBot, told(bob.guid).isBot], [true, false]);

            // the token is this instance's: here the bot speaks with it
            const posted = await post(token);
            assert.equal(posted.res.status, 200, JSON.stringify(posted.json));
            assert.equal(posted.json.message.createdBy, row.userId);

            // reading asks here too, and changes nothing: the list, a preview in GUIDs, a handle
            const listed = await manage({ route: "bots.list", params: params(), query: {} });
            assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
            assert.deepEqual(
              listed.json.body.bots.map((entry: any) => entry.id),
              [bot.id],
            );
            assert.equal(listed.json.body.limits.server.used, 1);
            assert.equal(listed.json.snapshot, undefined);
            assert.ok(!JSON.stringify(listed.json).includes(token), "a list never holds a token");
            const { name: _name, ...access } = settings;
            const preview = await manage({ route: "bots.preview", params: params(), query: {}, body: access });
            assert.equal(preview.res.status, 200, JSON.stringify(preview.json));
            assert.ok(preview.json.body.preview.channels.some((channel: any) => channel.id === channelGuid));
            assert.equal(preview.json.snapshot, undefined);
            const handle = await manage({
              route: "bots.username",
              params: params(),
              query: { username: bot.username },
            });
            assert.deepEqual(handle.json.body, { username: bot.username, available: false });

            // a new token ends the old one
            const rotated = await manage({ route: "bots.rotate", params: params(bot.id), query: {} });
            assert.equal(rotated.res.status, 200, JSON.stringify(rotated.json));
            const fresh = rotated.json.body.token;
            await refuses(token, "the token before it was regenerated");
            assert.equal((await post(fresh)).res.status, 200);

            // the bot goes by their standing here. An instance this one refuses vouches for no one,
            enableFederation({ blockedInstances: ["remote.example"] });
            try {
              await refuses(fresh, "a bot answering to an account from a refused instance");
            } finally {
              enableFederation({ blockedInstances: [] });
            }
            assert.equal((await post(fresh)).res.status, 200);
            // and without the role that let them make it, it is suspended, as one of ours' would be
            const admin = await database.ServerRole.findOne({ where: { serverId, systemKey: "admin" } });
            const taken = await apiFetch(baseUrl, `/role/${serverId}/member/${bob.guid}/${admin.id}`, {
              method: "DELETE",
              token: alice.token,
            });
            assert.equal(taken.res.status, 200, JSON.stringify(taken.json));
            await refuses(fresh, "a bot whose approver lost the role");
            const seen = await apiFetch(baseUrl, `/server/${serverId}/bots`, { token: alice.token });
            assert.deepEqual(
              seen.json.bots.map((entry: any) => [entry.id, entry.status, entry.authorizedBy]),
              [[bot.id, "suspended", bobId]],
            );
            const gone = await manage({ route: "bots.delete", params: params(bot.id), query: {} });
            assert.equal(gone.res.status, 403, JSON.stringify(gone.json));
          });

          it("counts what they ask against the server's own budget, whatever their instance let through", async () => {
            await grant("admin");
            const limit = BOT_RATE_LIMITS["manage-create"].max;
            await storage.client.set(`bot-rate:{${serverId}}:manage-create:user:${bobId}`, String(limit), { EX: 60 });
            const slowed = await create();
            assert.equal(slowed.res.status, 429, JSON.stringify(slowed.json));
            assert.equal(await database.ServerBot.count({ where: { serverId } }), 0);
          });

          it("shows a picture they uploaded at home on their bot, kept here as its own", async () => {
            await grant("admin");
            const { bot } = (await create()).json.body;
            const upload = {
              guid: remote.guid("media"),
              mediaType: "user_icon",
              extension: "png",
              fileName: "bot.png",
              size: TINY_PNG.length,
            };
            const { requests } = captureFederation((domain, method, path, options) =>
              options?.bytes ? TINY_PNG : { success: true, user: bob },
            );
            const pictured = await manage({
              route: "bots.profile",
              params: params(bot.id),
              query: {},
              body: { bio: "Says beep.", icon: upload },
            });
            assert.equal(pictured.res.status, 200, JSON.stringify(pictured.json));
            assert.deepEqual(
              requests.filter((request) => request.options?.bytes).map((request) => [request.domain, request.path]),
              [["remote.example", `/media/${encodeURIComponent(upload.guid)}`]],
            );
            const account = await database.User.findOne({ where: { guid: bot.userId } });
            const icon = await database.Media.findByPk(account.icon);
            assert.deepEqual(
              [icon.instanceId, icon.createdBy, icon.status, icon.mediaType],
              [null, bobId, "linked", "user_icon"],
            );
            assert.equal(pictured.json.body.bot.icon.guid, icon.guid);

            const cleared = await manage({ route: "bots.avatar.remove", params: params(bot.id), query: {} });
            assert.equal(cleared.res.status, 200, JSON.stringify(cleared.json));
            assert.equal(cleared.json.body.bot.icon, null);
            assert.equal((await account.reload()).icon, null);
          });
        });
      });
    });
  });

  describe("a server another instance owns", () => {
    let bob: ReturnType<FakeInstance["user"]>;
    let snapshot: IFederatedServerSnapshot;

    beforeEach(async () => {
      bob = remote.user("bob");
      snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
    });

    async function join() {
      const { requests } = captureFederation((domain, method, path, options) => {
        if (path === "/invites/CODE/join") {
          assert.equal(options.actor, aliceGuid);
          return {
            success: true,
            alreadyMember: false,
            snapshot,
            messages: [wireMessage(snapshot.channels[0].guid, bob.guid, "welcome")],
          };
        }
        throw new Error(`unexpected ${method} ${path}`);
      });
      const joined = await apiFetch(baseUrl, "/server/invite-links/CODE/join", {
        method: "POST",
        token: alice.token,
        body: { instance: "https://Remote.Example/invite/CODE" },
      });
      assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
      // joining also asks for its soundboard, in the background (answered above as unexpected, so
      // nothing is applied): wait for it here, or it lands among what a test asks for next
      for (let waited = 0; !requests.some((request) => request.path.endsWith("/soundboard")); waited += 10) {
        if (waited >= 5000) throw new Error("joining never asked for the soundboard");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return { serverId: joined.json.serverId as number, requests };
    }

    it("joins it there and keeps a copy, marked with its owner", async () => {
      const { serverId } = await join();
      const list = await apiFetch(baseUrl, "/server/list", { token: alice.token });
      const server = list.json.servers.find((entry: any) => entry.id === serverId);
      assert.equal(server.instance, "remote.example");
      assert.equal(server.name, "Over There");
      assert.equal(server.instanceId, undefined);
      const bobMember = server.members.find((member: any) => member.user.guid === bob.guid);
      assert.equal(bobMember.user.username, "bob@remote.example");
      assert.equal(bobMember.user.instance, "remote.example");

      const channels = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: alice.token });
      const general = channels.json.channels.find((channel: any) => channel.name === "general");
      assert.equal(general.instance, "remote.example");
      const messages = await apiFetch(baseUrl, `/message/channel/${general.id}`, { token: alice.token });
      assert.deepEqual(
        messages.json.items.map((message: any) => message.content),
        ["welcome"],
      );
    });

    it("sends our messages there and keeps the copy it answers with", async () => {
      const { serverId } = await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      let sentBody: any = null;
      captureFederation((domain, method, path, options) => {
        assert.equal(path, `/channels/${encodeURIComponent(general.guid)}/messages`);
        assert.equal(options.actor, aliceGuid);
        sentBody = options.body;
        return {
          success: true,
          message: { ...wireMessage(general.guid, aliceGuid, options.body.content), guid: options.body.guid },
        };
      });
      const sent = await apiFetch(baseUrl, `/message/channel/${general.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: `hey <@user:${alice.id}>` },
      });
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
      assert.equal(sentBody.content, `hey <@guid:${aliceGuid}>`);
      assert.equal(sent.json.message.content, `hey <@user:${alice.id}>`);
      assert.equal(sent.json.message.createdBy, alice.id);
      // named here, as all our users' messages are, wherever they are sent
      assert.equal(guidInstance(sentBody.guid), LOCAL);
      assert.equal(sent.json.message.guid, sentBody.guid);
      assert.ok(serverId);
    });

    describe("when an answer about our message is lost", () => {
      let general: any;
      let bodies: any[];
      let failures: number;

      beforeEach(async () => {
        await join();
        general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
        bodies = [];
        failures = 0;
        captureFederation((domain, method, path, options) => {
          bodies.push(options.body);
          if (failures > 0) {
            failures--;
            throw new FederationRequestError(domain, 502, "federation_instance_unreachable", "no answer", true);
          }
          return {
            success: true,
            message: { ...wireMessage(general.guid, aliceGuid, options.body.content), guid: options.body.guid },
          };
        });
      });

      const send = (body: object) =>
        apiFetch(baseUrl, `/message/channel/${general.id}`, { method: "POST", token: alice.token, body });

      it("sends it once more under the same name", async () => {
        failures = 1;
        const sent = await send({ content: "again" });
        assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
        assert.equal(bodies.length, 2);
        assert.equal(bodies[0].guid, bodies[1].guid);
      });

      it("gives a message sent again with its nonce the same name", async () => {
        failures = 2;
        const nonce = "c0ffee00-1234-4abc-9def-0123456789ab";
        assert.equal((await send({ content: "hello", nonce })).res.status, 502);
        const retried = await send({ content: "hello", nonce });
        assert.equal(retried.res.status, 200, JSON.stringify(retried.json));
        assert.equal(new Set(bodies.map((body) => body.guid)).size, 1);
        assert.equal(await database.Message.count({ where: { guid: bodies[0].guid } }), 1);
      });

      it("takes it from the owner's event instead, in the words we sent", async () => {
        failures = 2;
        assert.equal((await send({ content: `ours <@user:${alice.id}>` })).res.status, 502);
        const guid = bodies[0].guid;
        const told = { ...wireMessage(general.guid, aliceGuid, "words we never sent"), guid };
        await remote.deliver(
          origin,
          remote.activity("message.created", {
            message: told,
            author: { ...bob, guid: aliceGuid, username: alice.username },
          }),
        );
        const stored = await database.Message.findOne({ where: { guid } });
        assert.equal(stored?.content, `ours <@user:${alice.id}>`);
        assert.equal(stored?.createdBy, alice.id);
      });

      it("never takes words for our user we didn't send", async () => {
        const forged = wireMessage(general.guid, aliceGuid, "forged");
        await remote.deliver(
          origin,
          remote.activity("message.created", {
            message: forged,
            author: { ...bob, guid: aliceGuid, username: alice.username },
          }),
        );
        assert.equal(await database.Message.count({ where: { guid: forged.guid } }), 0);
      });
    });

    describe("when the owner can't be reached, for a client that shows held messages", () => {
      const emitToUser = SocketService.emitToUser;
      let general: any;
      /** each message the owner was asked to store */
      let bodies: any[];
      /** how the owner answers: stores what it is sent, gives no answer at all, or refuses */
      let owner: "takes" | "down" | "refuses";
      /** what the writer's devices were told of their held messages */
      let told: any[];

      beforeEach(async () => {
        await join();
        general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
        bodies = [];
        owner = "down";
        captureFederation((domain, method, path, options) => {
          const noAnswer = () =>
            new FederationRequestError(domain, 502, "federation_instance_unreachable", "no answer", true, true);
          // asked whether it is there
          if (path === "/ping") {
            if (owner === "down") throw noAnswer();
            return { success: true };
          }
          // its history isn't what these are about: what is held here is shown
          if (method !== "POST") throw noAnswer();
          bodies.push(options.body);
          if (owner === "down") throw noAnswer();
          if (owner === "refuses") {
            throw new FederationRequestError(domain, 403, "insufficient_permissions", "You can't post here.", false);
          }
          return {
            success: true,
            message: {
              ...wireMessage(general.guid, aliceGuid, options.body.content),
              guid: options.body.guid,
              attachments: options.body.attachments,
            },
          };
        });
        told = [];
        SocketService.emitToUser = async (userId: number, event: string, data: any) => {
          if (event === SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED) told.push({ userId, ...data });
        };
      });

      afterEach(() => {
        SocketService.emitToUser = emitToUser;
      });

      const send = (content: string, nonce: string = randomUUID(), more: object = {}) =>
        apiFetch(baseUrl, `/message/channel/${general.id}`, {
          method: "POST",
          token: alice.token,
          body: { content, nonce, queueIfUnreachable: true, ...more },
        });
      const latest = async () =>
        (await apiFetch(baseUrl, `/message/channel/${general.id}`, { token: alice.token })).json;
      /** The owner answers again: what waited for it goes, without waiting for a retry to come round. */
      const ownerIsBack = async (answering: typeof owner = "takes") => {
        owner = answering;
        await FederationAvailability.reached(await remote.row.reload());
      };

      it("keeps the message here instead of handing it back, and sends it when the owner answers", async () => {
        const nonce = randomUUID();
        const sent = await send("held", nonce);
        assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
        assert.equal(sent.json.message, undefined);
        const queued = sent.json.queued;
        assert.equal(queued.state, "queued");
        assert.equal(queued.domain, "remote.example");
        assert.equal(queued.content, "held");
        assert.equal(queued.nonce, nonce);
        assert.equal(guidInstance(queued.guid), LOCAL);
        // four hours unless the admin says otherwise
        assert.equal(queued.expiresAt - queued.queuedAt, 4 * 60 * 60 * 1000);

        // it is in no channel yet: only its writer sees it, with the channel's latest messages
        assert.equal(await database.Message.count({ where: { guid: queued.guid } }), 0);
        assert.deepEqual(
          (await latest()).queued.map((entry: any) => entry.guid),
          [queued.guid],
        );
        assert.deepEqual(
          told.map((update) => [update.userId, update.state, update.guid]),
          [[alice.id, "queued", queued.guid]],
        );

        await ownerIsBack();
        const stored = await database.Message.findOne({ where: { guid: queued.guid } });
        assert.equal(stored.content, "held");
        assert.equal(stored.createdBy, alice.id);
        assert.equal((await latest()).queued, undefined);
        // its writer's devices get the message it became, found by the nonce it was sent with
        const last = told.at(-1);
        assert.equal(last.state, "sent");
        assert.equal(last.nonce, nonce);
        assert.equal(last.message.id, stored.id);
        // and every try went under the one name
        assert.equal(new Set(bodies.map((body) => body.guid)).size, 1);
      });

      it("sends what waits in the order it was written, a later message going after an earlier one", async () => {
        await send("one");
        const asked = bodies.length;
        const second = await send("two");
        assert.equal(second.json.queued.state, "queued");
        // the later one wasn't tried ahead of the one already waiting
        assert.ok(bodies.slice(asked).every((body) => body.content === "one"));

        await ownerIsBack();
        assert.deepEqual(
          bodies.slice(-2).map((body) => body.content),
          ["one", "two"],
        );
        assert.equal(await database.Message.count({ where: { channelId: general.id, createdBy: alice.id } }), 2);
        assert.equal((await latest()).queued, undefined);
      });

      it("holds a message once, however often it is sent again with its nonce", async () => {
        const nonce = randomUUID();
        const first = await send("once", nonce);
        const again = await send("once", nonce);
        assert.equal(again.json.queued.guid, first.json.queued.guid);
        assert.equal(again.json.queued.queuedAt, first.json.queued.queuedAt);
        assert.equal((await latest()).queued.length, 1);
      });

      it("fails a message the owner refuses, with its reason, and lets only its writer discard it", async () => {
        const { json } = await send("unwelcome");
        await ownerIsBack("refuses");
        const [failed] = (await latest()).queued;
        assert.equal(failed.state, "failed");
        assert.equal(failed.code, "insufficient_permissions");
        assert.equal(failed.message, "You can't post here.");
        assert.equal(told.at(-1).state, "failed");
        assert.equal(await database.Message.count({ where: { guid: json.queued.guid } }), 0);

        const path = `/message/channel/${general.id}/queued/${encodeURIComponent(json.queued.guid)}`;
        const stranger = await createTestUser(`fed-held-${Date.now()}@test.com`);
        assert.equal((await apiFetch(baseUrl, path, { method: "DELETE", token: stranger.token })).res.status, 404);
        assert.equal((await apiFetch(baseUrl, path, { method: "DELETE", token: alice.token })).res.status, 200);
        assert.equal((await latest()).queued, undefined);
        assert.equal(told.at(-1).state, "discarded");
        assert.equal((await apiFetch(baseUrl, path, { method: "DELETE", token: alice.token })).res.status, 404);
      });

      it("gives up on a message that waited as long as one may, and sends it when its writer tries again", async () => {
        const nonce = randomUUID();
        const { json } = await send("late", nonce);
        assert.equal(await FederationOutgoing.expire(json.queued.expiresAt - 1), 0);
        assert.equal(await FederationOutgoing.expire(json.queued.expiresAt), 1);
        const [failed] = (await latest()).queued;
        assert.equal(failed.state, "failed");
        assert.match(failed.message, /remote\.example couldn't be reached for 4 hours/);
        assert.equal(told.at(-1).state, "failed");

        // the owner answering later doesn't send what was given up on
        await ownerIsBack();
        assert.equal(await database.Message.count({ where: { guid: json.queued.guid } }), 0);

        // its writer sends it again: it goes at once, under the name it always had
        const retried = await send("late", nonce);
        assert.equal(retried.res.status, 200, JSON.stringify(retried.json));
        assert.equal(retried.json.message.guid, json.queued.guid);
        assert.equal((await latest()).queued, undefined);
        assert.equal(told.at(-1).state, "sent");
      });

      it("keeps a held message's files in use while it waits, and gives them back when it is discarded", async () => {
        const upload = await apiFetch(baseUrl, "/media/pending", {
          method: "POST",
          token: alice.token,
          body: { mediaType: "message_attachment", file: "data:text/plain;base64,SGVsbG8=", filename: "hi.txt" },
        });
        const mediaId = upload.json.media.id;
        const status = async () => (await database.Media.findByPk(mediaId)).status;
        const { json } = await send("a file", randomUUID(), { mediaIds: [mediaId] });
        assert.deepEqual(json.queued.mediaIds, [mediaId]);
        // linked, so the cleanup of uploads nobody used leaves it alone for as long as the message waits
        assert.equal(await status(), "linked");

        await apiFetch(baseUrl, `/message/channel/${general.id}/queued/${encodeURIComponent(json.queued.guid)}`, {
          method: "DELETE",
          token: alice.token,
        });
        assert.equal(await status(), "pending");
      });

      it("sends a held message with its files once the owner answers", async () => {
        const upload = await apiFetch(baseUrl, "/media/pending", {
          method: "POST",
          token: alice.token,
          body: { mediaType: "message_attachment", file: "data:text/plain;base64,SGVsbG8=", filename: "hi.txt" },
        });
        const { json } = await send("a file", randomUUID(), { mediaIds: [upload.json.media.id] });
        await ownerIsBack();
        assert.equal(bodies.at(-1).attachments[0].guid, upload.json.media.guid);
        const stored = await database.Message.findOne({ where: { guid: json.queued.guid } });
        assert.equal(await database.MessageMedia.count({ where: { messageId: stored.id } }), 1);
      });

      it("stops holding a message its owner turns out to have stored, when the owner tells us of it", async () => {
        const nonce = randomUUID();
        const { json } = await send("stored after all", nonce);
        // its answer to us was lost, but it stored the message, and its event about it reaches us
        await remote.deliver(
          origin,
          remote.activity("message.created", {
            message: { ...wireMessage(general.guid, aliceGuid, "stored after all"), guid: json.queued.guid },
            author: { ...bob, guid: aliceGuid, username: alice.username },
          }),
        );
        const stored = await database.Message.findOne({ where: { guid: json.queued.guid } });
        assert.equal(stored.content, "stored after all");
        // its writer sees the message, not one still waiting beside it
        assert.equal((await latest()).queued, undefined);
        assert.deepEqual([told.at(-1).state, told.at(-1).nonce, told.at(-1).message.id], ["sent", nonce, stored.id]);
      });

      it("still hands a refusal straight back: only an owner that can't take it now makes it wait", async () => {
        owner = "refuses";
        const sent = await send("no");
        assert.equal(sent.res.status, 403);
        assert.equal(sent.json.error.code, "insufficient_permissions");
        assert.equal((await latest()).queued, undefined);
      });

      it("fails as before for a client that doesn't ask for messages to be held", async () => {
        const sent = await apiFetch(baseUrl, `/message/channel/${general.id}`, {
          method: "POST",
          token: alice.token,
          body: { content: "plain", nonce: randomUUID() },
        });
        assert.equal(sent.res.status, 502);
        assert.equal((await latest()).queued, undefined);
      });
    });

    it("applies the owner's messages and changes, and ignores another instance's", async () => {
      await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const message = wireMessage(general.guid, bob.guid, "news");
      await remote.deliver(origin, remote.activity("message.created", { message, author: bob }));
      // a repeat delivery changes nothing
      await remote.deliver(origin, remote.activity("message.created", { message, author: bob }));
      assert.equal(await database.Message.count({ where: { guid: message.guid } }), 1);

      await remote.deliver(
        origin,
        remote.activity("message.updated", { message: { ...message, content: "news!", isEdited: true } }),
      );
      assert.equal((await database.Message.findOne({ where: { guid: message.guid } })).content, "news!");

      const other = await new FakeInstance("other.example").register();
      await other.deliver(
        origin,
        other.activity("message.deleted", { messageGuid: message.guid, channelGuid: general.guid }),
      );
      assert.equal(await database.Message.count({ where: { guid: message.guid } }), 1);

      await remote.deliver(
        origin,
        remote.activity("message.deleted", { messageGuid: message.guid, channelGuid: general.guid }),
      );
      assert.equal(await database.Message.count({ where: { guid: message.guid } }), 0);
    });

    it("asks the owner for each page of history people scroll back through, keeping it as the owner has it", async () => {
      await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const welcome = await database.Message.findOne({ where: { channelId: general.id } });
      const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
      const older = { ...wireMessage(general.guid, bob.guid, "from before"), createdAt: at(60), updatedAt: at(60) };
      const oldest = {
        ...wireMessage(general.guid, bob.guid, "the very start"),
        createdAt: at(120),
        updatedAt: at(120),
      };
      // held here, but deleted there while we weren't told
      const deleted = await database.Message.create({
        guid: remote.guid("message"),
        channelId: general.id,
        createdBy: welcome.createdBy,
        content: "deleted there",
        createdAt: new Date(Date.now() - 90_000),
      });

      const asked: string[] = [];
      captureFederation((_domain, _method, path) => {
        asked.push(path);
        const before = new URL(path, "https://remote.example").searchParams.get("before");
        const welcomeWire = { ...wireMessage(general.guid, bob.guid, "welcome"), guid: welcome.guid };
        const all = [welcomeWire, older, oldest];
        const page = before ? all.filter((message) => Date.parse(message.createdAt) < Date.parse(before)) : all;
        return { success: true, messages: page, users: [bob] };
      });
      const contents = (page: any) => page.json.items.map((message: any) => message.content);

      // holding little of it, opening it asks for the latest page
      const latest = await apiFetch(baseUrl, `/message/channel/${general.id}`, { token: alice.token });
      assert.deepEqual(contents(latest), ["welcome", "from before", "the very start"]);
      assert.equal(await database.Message.count({ where: { id: deleted.id } }), 0);

      // scrolling back asks for the page before what is on screen, by time
      const before = Date.parse(older.createdAt);
      const back = await apiFetch(baseUrl, `/message/channel/${general.id}?beforeTimestamp=${before}`, {
        token: alice.token,
      });
      assert.deepEqual(contents(back), ["the very start"]);
      assert.match(asked.at(-1)!, /[?&]before=/);

      // the same page isn't asked for again straight away
      const count = asked.length;
      await apiFetch(baseUrl, `/message/channel/${general.id}?beforeTimestamp=${before}`, { token: alice.token });
      assert.equal(asked.length, count);
    });

    it("serves a full held page without asking the owner, and forwards both cursors for a short one", async () => {
      await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const author = await database.User.findOne({ where: { guid: bob.guid } });
      const start = Date.now() - 200_000;
      const history = Array.from({ length: 101 }, (_, index) => ({
        ...wireMessage(general.guid, bob.guid, `page ${index}`),
        createdAt: new Date(start + index * 1000).toISOString(),
        updatedAt: new Date(start + index * 1000).toISOString(),
      }));
      await database.Message.bulkCreate(
        history.slice(0, 100).map((message) => ({
          guid: message.guid,
          channelId: general.id,
          createdBy: author.id,
          content: message.content,
          createdAt: new Date(message.createdAt),
          updatedAt: new Date(message.updatedAt),
          remoteVersion: new Date(message.updatedAt),
        })),
      );
      const asked: URL[] = [];
      captureFederation((_domain, _method, path) => {
        const url = new URL(path, "https://remote.example");
        asked.push(url);
        const before = url.searchParams.get("before");
        const after = url.searchParams.get("after");
        const messages = history
          .filter(
            (message) =>
              (!before || Date.parse(message.createdAt) < Date.parse(before)) &&
              (!after || Date.parse(message.createdAt) > Date.parse(after)),
          )
          .reverse()
          .slice(0, Number(url.searchParams.get("limit")));
        return { success: true, messages, users: [bob] };
      });
      const latest = await apiFetch(baseUrl, `/message/channel/${general.id}`, { token: alice.token });
      assert.equal(latest.res.status, 200, JSON.stringify(latest.json));
      assert.equal(latest.json.items.length, 100);
      // the owner delivers what is new; a full page held here is not asked for again
      assert.ok(!latest.json.items.some((message: any) => message.content === "page 100"));
      assert.equal(asked.length, 0);
      // two held between these cursors, short of the ten asked for
      const before = start + 99_000;
      const after = start + 96_000;
      const bounded = await apiFetch(
        baseUrl,
        `/message/channel/${general.id}?limit=10&beforeTimestamp=${before}&afterTimestamp=${after}`,
        { token: alice.token },
      );
      assert.deepEqual(
        bounded.json.items.map((message: any) => message.content),
        ["page 98", "page 97"],
      );
      assert.equal(asked.length, 1);
      assert.equal(asked[0].searchParams.get("limit"), "10");
      assert.equal(asked[0].searchParams.get("before"), new Date(before).toISOString());
      assert.equal(asked[0].searchParams.get("after"), new Date(after).toISOString());
    });

    it("shows what is held when the owner is down, without each reader waiting on it", async () => {
      await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      let asked = 0;
      captureFederation(() => {
        asked++;
        throw new FederationRequestError("remote.example", 502, "federation_instance_unreachable", "down", true);
      });
      const first = await apiFetch(baseUrl, `/message/channel/${general.id}`, { token: alice.token });
      assert.equal(first.res.status, 200, JSON.stringify(first.json));
      const second = await apiFetch(baseUrl, `/message/channel/${general.id}`, { token: alice.token });
      assert.equal(second.res.status, 200, JSON.stringify(second.json));
      assert.deepEqual(second.json.items, first.json.items);
      assert.equal(asked, 1);
    });

    it("waits for an identical page already loading before answering another reader", async () => {
      await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const reader = await database.User.findByPk(alice.id);
      const message = wireMessage(general.guid, bob.guid, "arrived with the page");
      let answer!: (value: unknown) => void;
      let asked = 0;
      captureFederation(() => {
        asked++;
        return new Promise((resolve) => {
          answer = resolve;
        });
      });
      const first = FederationMessages.fetchPage(reader, general, null, 100);
      const second = FederationMessages.fetchPage(reader, general, null, 100);
      assert.equal(first, second);
      while (!answer) await new Promise((resolve) => setTimeout(resolve, 1));
      answer({ success: true, messages: [message], users: [bob] });
      await Promise.all([first, second]);
      assert.equal(asked, 1);
      assert.equal(await database.Message.count({ where: { guid: message.guid } }), 1);
    });

    it("catches up from its owner: what was said, and what was deleted, while we weren't told", async () => {
      const { serverId } = await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const welcome = await database.Message.findOne({ where: { channelId: general.id } });
      const missed = wireMessage(general.guid, bob.guid, "missed");
      const deleted = await database.Message.create({
        guid: remote.guid("message"),
        channelId: general.id,
        createdBy: welcome.createdBy,
        content: "deleted there",
      });
      captureFederation(() => ({
        success: true,
        snapshot: { ...snapshot, version: Date.now() + 1000 },
        messages: [{ ...wireMessage(general.guid, bob.guid, "welcome"), guid: welcome.guid }, missed],
      }));
      await FederationServers.refresh(await database.Server.findByPk(serverId));
      assert.equal(await database.Message.count({ where: { guid: missed.guid } }), 1);
      assert.equal(await database.Message.count({ where: { id: deleted.id } }), 0);
      assert.equal(await database.Message.count({ where: { id: welcome.id } }), 1);
    });

    it("shows what it holds of a page when the owner can't be reached", async () => {
      await join();
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      captureFederation(() => {
        throw new FederationRequestError("remote.example", 502, "federation_instance_unreachable", "down", true);
      });
      const page = await apiFetch(baseUrl, `/message/channel/${general.id}?beforeTimestamp=${Date.now()}`, {
        token: alice.token,
      });
      assert.equal(page.res.status, 200);
      assert.deepEqual(
        page.json.items.map((message: any) => message.content),
        ["welcome"],
      );
    });

    it("follows the owner's changes, ignoring older snapshots", async () => {
      await join();
      const voiceGuid = snapshot.channels[1].guid;
      const newer = {
        ...snapshot,
        version: snapshot.version + 10,
        channels: [{ ...snapshot.channels[0], isNsfw: true }],
        server: { ...snapshot.server, name: "Renamed" },
      };
      await remote.deliver(origin, remote.activity("server.snapshot", { snapshot: newer }));
      const server = await database.Server.findOne({ where: { guid: snapshot.server.guid } });
      assert.equal(server.name, "Renamed");
      assert.equal((await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } })).isNsfw, true);
      assert.equal(await database.Channel.count({ where: { guid: voiceGuid } }), 0);

      await remote.deliver(
        origin,
        remote.activity("server.snapshot", { snapshot: { ...snapshot, version: snapshot.version + 5 } }),
      );
      assert.equal((await database.Server.findByPk(server.id)).name, "Renamed");
      assert.equal((await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } })).isNsfw, true);
    });

    describe("managed from here, by a member with roles there", () => {
      const managePath = () => `/servers/${encodeURIComponent(snapshot.server.guid)}/manage`;

      it("passes a change to its owner in GUIDs, and answers from the copy once it holds the owner's snapshot", async () => {
        const { serverId } = await join();
        const role = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
        const { requests } = captureFederation((domain, method, path, options) => {
          assert.deepEqual([domain, method, path, options.actor], ["remote.example", "POST", managePath(), aliceGuid]);
          return {
            status: 200,
            body: {},
            snapshot: {
              ...snapshot,
              version: snapshot.version + 10,
              roles: snapshot.roles.map((entry) => (entry.guid === role.guid ? { ...entry, name: "Regulars" } : entry)),
            },
          };
        });
        const renamed = await apiFetch(baseUrl, `/role/${serverId}/${role.id}`, {
          method: "PATCH",
          token: alice.token,
          body: { name: "Regulars" },
        });
        assert.equal(renamed.res.status, 200, JSON.stringify(renamed.json));
        assert.deepEqual(requests[0].options.body, {
          route: "role.update",
          params: { serverId: snapshot.server.guid, roleId: role.guid },
          query: {},
          body: { name: "Regulars" },
        });
        // the answer is our own copy of the role, as it is now
        assert.equal(renamed.json.role.id, role.id);
        assert.equal(renamed.json.role.name, "Regulars");
        assert.equal((await role.reload()).name, "Regulars");
      });

      it("answers with what the owner made, found here by its GUID", async () => {
        const { serverId } = await join();
        const category = await database.ChannelCategory.findOne({ where: { serverId } });
        const added = { ...snapshot.channels[0], guid: remote.guid("channel"), name: "from-here", createdByGuid: null };
        const { requests } = captureFederation(() => ({
          status: 201,
          body: { channel: added.guid, somethingElse: 7 },
          snapshot: { ...snapshot, version: snapshot.version + 10, channels: [...snapshot.channels, added] },
        }));
        const made = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
          method: "POST",
          token: alice.token,
          body: { name: "from-here", type: "SERVER_TEXT", categoryId: category.id },
        });
        assert.equal(made.res.status, 201, JSON.stringify(made.json));
        assert.deepEqual(requests[0].options.body, {
          route: "channel.create",
          params: { serverId: snapshot.server.guid },
          query: {},
          body: { name: "from-here", type: "SERVER_TEXT", categoryId: snapshot.categories[0].guid },
        });
        const copy = await database.Channel.findOne({ where: { guid: added.guid } });
        assert.equal(made.json.channel.id, copy.id);
        assert.equal(made.json.channel.serverId, serverId);
        assert.equal(made.json.channel.name, "from-here");
        assert.equal(made.json.somethingElse, undefined);
      });

      it("reads what only the owner keeps, describing people as this instance knows them", async () => {
        const { serverId } = await join();
        const { requests } = captureFederation(() => ({
          status: 200,
          body: {
            bans: [
              {
                serverId: snapshot.server.guid,
                userId: bob.guid,
                user: bob.guid,
                bannedBy: aliceGuid,
                reason: "spam",
                note: null,
                noteUpdatedBy: null,
                noteUpdatedAt: null,
                expiresAt: null,
                createdAt: new Date().toISOString(),
              },
            ],
          },
        }));
        const bans = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans`, { token: alice.token });
        assert.equal(bans.res.status, 200, JSON.stringify(bans.json));
        assert.equal(requests[0].options.body.route, "moderation.bans");
        const [ban] = bans.json.bans;
        const bobCopy = await database.User.findOne({ where: { guid: bob.guid } });
        assert.equal(ban.serverId, serverId);
        assert.equal(ban.userId, bobCopy.id);
        assert.deepEqual(
          [ban.user.id, ban.user.username, ban.user.instance],
          [bobCopy.id, "bob@remote.example", "remote.example"],
        );
        assert.deepEqual(
          [ban.bannedBy.id, ban.bannedBy.username, ban.bannedBy.instance],
          [alice.id, alice.username, undefined],
        );
        assert.equal(ban.reason, "spam");
      });

      it("answers with the owner's refusal, and says when its instance can't be asked at all", async () => {
        const { serverId } = await join();
        const role = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
        captureFederation(() => {
          throw new FederationRequestError(
            "remote.example",
            403,
            "insufficient_permissions",
            "Not with your roles.",
            false,
          );
        });
        const refused = await apiFetch(baseUrl, `/role/${serverId}/${role.id}`, {
          method: "DELETE",
          token: alice.token,
        });
        assert.equal(refused.res.status, 403);
        assert.deepEqual(refused.json.error, { code: "insufficient_permissions", message: "Not with your roles." });
        assert.ok(await database.ServerRole.findByPk(role.id));

        // an instance from before managed routes answers its own "no such page"
        captureFederation(() => {
          throw new FederationRequestError(
            "remote.example",
            502,
            "federation_instance_unreachable",
            "remote.example could not be reached.",
            false,
            false,
            404,
          );
        });
        const older = await apiFetch(baseUrl, `/role/${serverId}/${role.id}`, {
          method: "DELETE",
          token: alice.token,
        });
        assert.equal(older.res.status, 409);
        assert.equal(older.json.error.code, "federation_manage_unsupported");
      });

      it("asks the owner nothing for what stays its own, or names something that isn't the server's", async () => {
        const { serverId } = await join();
        const { requests } = captureFederation(() => {
          throw new Error("nothing should be asked");
        });
        const refusals = [
          await apiFetch(baseUrl, `/server/${serverId}`, { method: "DELETE", token: alice.token }),
          // a field of the server no route passes on
          await apiFetch(baseUrl, `/server/${serverId}`, {
            method: "PATCH",
            token: alice.token,
            body: { name: "x", ownerId: 1 },
          }),
          // badges don't cross instances
          await apiFetch(baseUrl, `/badges/server/${serverId}`, {
            method: "POST",
            token: alice.token,
            body: { name: "x" },
          }),
        ];
        assert.deepEqual(
          refusals.map((refusal) => [refusal.res.status, refusal.json.error.code]),
          Array(3).fill([409, "remote_object_readonly"]),
        );

        const mine = await apiFetch(baseUrl, "/server", {
          method: "POST",
          token: alice.token,
          body: { name: "Mine" },
        });
        const myRole = await database.ServerRole.findOne({
          where: { serverId: mine.json.server.id, systemKey: "member" },
        });
        const mixed = await apiFetch(baseUrl, `/role/${serverId}/${myRole.id}`, {
          method: "PATCH",
          token: alice.token,
          body: { name: "x" },
        });
        assert.equal(mixed.res.status, 404);
        assert.equal(mixed.json.error.code, "role_not_found");

        // and someone of ours who isn't in it has nothing to ask its owner
        const dave = await createTestUser(`fed-manage-dave-${Date.now()}@test.com`);
        const outsider = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans`, { token: dave.token });
        assert.equal(outsider.res.status, 403);
        assert.equal(requests.length, 0);
      });
    });

    it("uses its calendar from here: what the owner keeps is read in our ids, and its switch follows the owner", async () => {
      const { serverId } = await join();
      const text = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const stamp = new Date().toISOString();
      const { requests } = captureFederation(() => ({
        status: 200,
        body: {
          events: [
            {
              id: 7,
              serverId: snapshot.server.guid,
              createdBy: bob.guid,
              name: "Movie night",
              banner: null,
              startsAt: stamp,
              endsAt: stamp,
              allDay: false,
              description: null,
              location: null,
              channelId: text.guid,
              attendeeIds: [bob.guid, aliceGuid],
              attendeeResponses: { [bob.guid]: "accepted", [aliceGuid]: "pending" },
              createdAt: stamp,
              updatedAt: stamp,
            },
          ],
        },
      }));
      const range = `from=${encodeURIComponent(stamp)}&to=${encodeURIComponent(stamp)}`;
      const listed = await apiFetch(baseUrl, `/calendar/servers/${serverId}/events?${range}`, { token: alice.token });
      assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
      assert.deepEqual(requests[0].options.body, {
        route: "calendar.list",
        params: { serverId: snapshot.server.guid },
        query: { from: stamp, to: stamp },
      });
      const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
      const [event] = listed.json.events;
      assert.deepEqual(
        [event.id, event.serverId, event.createdBy, event.channelId, event.attendeeIds],
        [7, serverId, bobId, text.id, [bobId, alice.id]],
      );
      assert.deepEqual(event.attendeeResponses, { [bobId]: "accepted", [alice.id]: "pending" });

      // whether there is a calendar at all is the owner's to say, in its snapshot
      const config = async () => JSON.parse((await database.Server.findByPk(serverId)).config);
      assert.equal((await config()).calendarsEnabled, false);
      await remote.deliver(
        origin,
        remote.activity("server.snapshot", {
          snapshot: {
            ...snapshot,
            version: snapshot.version + 5,
            server: { ...snapshot.server, calendarsEnabled: true },
          },
        }),
      );
      assert.equal((await config()).calendarsEnabled, true);
    });

    it("hands a sound uploaded here to its owner, shows it from the owner's soundboard, and lets go of the upload", async () => {
      const { serverId } = await join();
      const upload = await database.Media.create({
        guid: `media:${LOCAL}:${randomUUID()}`,
        storageKey: randomUUID(),
        mediaType: "soundboard_sound",
        extension: "wav",
        fileName: "ding.wav",
        mediaSize: 64,
        status: "pending",
        createdBy: alice.id,
      });
      let linkedWhileAsked: string | null = null;
      const { requests } = captureFederation(async () => {
        // the owner fetches the file while it works: by then it has to be one we serve
        linkedWhileAsked = (await database.Media.findByPk(upload.id)).status;
        return {
          status: 201,
          body: { sound: 5 },
          snapshot: { ...snapshot, version: snapshot.version + 10 },
          soundboard: {
            serverGuid: snapshot.server.guid,
            version: Date.now(),
            categories: [],
            sounds: [
              {
                id: 5,
                guid: remote.guid("sound"),
                categoryId: null,
                name: "Ding",
                emoji: null,
                volume: 100,
                durationMs: 500,
                media: {
                  guid: remote.guid("media"),
                  mediaType: "soundboard_sound",
                  extension: "wav",
                  fileName: "ding.wav",
                  size: 64,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          },
        };
      });
      const made = await apiFetch(baseUrl, `/soundboard/server/${serverId}`, {
        method: "POST",
        token: alice.token,
        body: { name: "Ding", mediaId: upload.id, durationMs: 500 },
      });
      assert.equal(made.res.status, 201, JSON.stringify(made.json));
      assert.deepEqual(requests[0].options.body.body, {
        name: "Ding",
        mediaId: { guid: upload.guid, mediaType: "soundboard_sound", extension: "wav", fileName: "ding.wav", size: 64 },
        durationMs: 500,
      });
      assert.equal(linkedWhileAsked, "linked");
      assert.deepEqual([made.json.sound.id, made.json.sound.serverId, made.json.sound.name], [5, serverId, "Ding"]);
      const board = await apiFetch(baseUrl, `/soundboard/server/${serverId}`, { token: alice.token });
      assert.deepEqual(
        board.json.sounds.map((sound: any) => sound.id),
        [5],
      );
      // the owner has its own copy now
      const left = await database.Media.findByPk(upload.id);
      assert.ok(!left || left.status === "removed");

      // someone else's upload, or a custom emoji of ours, is never passed on
      const dave = await createTestUser(`fed-manage-sound-${Date.now()}@test.com`);
      const theirs = await database.Media.create({
        guid: `media:${LOCAL}:${randomUUID()}`,
        storageKey: randomUUID(),
        mediaType: "soundboard_sound",
        extension: "wav",
        status: "pending",
        createdBy: dave.id,
      });
      requests.length = 0;
      const notHers = await apiFetch(baseUrl, `/soundboard/server/${serverId}`, {
        method: "POST",
        token: alice.token,
        body: { name: "Theirs", mediaId: theirs.id, durationMs: 500 },
      });
      assert.equal(notHers.res.status, 400, JSON.stringify(notHers.json));
      assert.equal(requests.length, 0);
      assert.equal((await theirs.reload()).status, "pending");
    });

    it("shows its bot as a bot, among its members and in its calls, with its roles alone deciding what it may do here", async () => {
      const helper = { ...remote.user("helper"), isBot: true };
      const role = snapshot.roles.find((entry) => entry.systemKey === "member")!;
      snapshot.members.push({ userGuid: helper.guid, nickname: null, timeoutUntil: null, roleGuids: [role.guid] });
      snapshot.users.push(helper);
      const { serverId } = await join();
      const copy = await database.User.findOne({ where: { guid: helper.guid } });
      assert.equal(copy.isBot, true);

      // people here see it isn't a person: among the members,
      const list = await apiFetch(baseUrl, "/server/list", { token: alice.token });
      const listed = list.json.servers
        .find((server: any) => server.id === serverId)
        .members.find((member: any) => member.userId === copy.id);
      assert.deepEqual([listed.user.isBot, listed.user.instance], [true, "remote.example"]);
      // and in a call, as the owner's own roster marks it
      const voice = await database.Channel.findOne({ where: { serverId, type: "SERVER_VOICE" } });
      const inCall = { userGuid: helper.guid, username: "Helper", isMuted: true, isDeaf: false, streams: [] };
      const pushed = await remote.deliver(
        origin,
        remote.activity("channel.live.updated", {
          channelGuid: voice.guid,
          live: { version: Date.now(), users: [inCall] },
        }),
      );
      assert.equal(pushed.json.rejected, 0, JSON.stringify(pushed.json));
      const roster = await storage.channelLive.getChannelLive(voice.id);
      assert.deepEqual(
        roster!.users.map((user: any) => [user.id, user.isBot]),
        [[copy.id, true]],
      );

      // it is left out of what only people do,
      const asked = await apiFetch(baseUrl, "/friends/request", {
        method: "POST",
        token: alice.token,
        body: { recipientGuid: copy.guid },
      });
      assert.equal(asked.res.status, 403, JSON.stringify(asked.json));
      // but its policy is its own instance's: here it has none, and its roles decide as for anyone from there
      assert.deepEqual(await BotAccessService.policy(copy.id), { isBot: false, bot: null });
      const text = await database.Channel.findOne({ where: { serverId, type: "SERVER_TEXT" } });
      const allowed = await PermissionService.getUserChannelPermissions(text.id, copy.id, true);
      assert.ok(hasChannelPermission(allowed, "view_channel"), "a copy marked as a bot lost what its roles give it");
    });

    it("makes and runs a bot there from here: asked of the owner, answered in our ids, its token handed on and kept nowhere", async () => {
      const { serverId } = await join();
      const role = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
      const channel = await database.Channel.findOne({ where: { serverId, guid: snapshot.channels[0].guid } });
      const account = remote.user("helper");
      const described = {
        id: 7,
        serverId: snapshot.server.guid,
        userId: account.guid,
        name: "Helper",
        username: "helper",
        description: null,
        roleIds: [role.guid, remote.guid("role")],
        serverPermissionMask: "0",
        channelPermissionMask: "3",
        enabled: true,
        createdBy: aliceGuid,
        authorizedBy: aliceGuid,
        authorizedByName: alice.username,
        status: "active",
        statusReason: null,
        icon: null,
        createdAt: Date.now(),
        lastUsedAt: null,
        expiresAt: Date.now() + 60_000,
      };
      let heldWhileAsked: string | null = null;
      const { requests } = captureFederation(async (domain, method, path, options) => {
        if (path === `/users/${encodeURIComponent(account.guid)}`) return { success: true, user: account };
        assert.deepEqual(
          [domain, method, path, options.actor],
          ["remote.example", "POST", `/servers/${encodeURIComponent(snapshot.server.guid)}/manage`, aliceGuid],
        );
        const changed = { ...snapshot, version: snapshot.version + requests.length };
        switch (options.body.route) {
          case "bots.create":
            return { status: 201, body: { bot: described, token: "the-owners-secret" }, snapshot: changed };
          case "bots.list":
            return {
              status: 200,
              body: { bots: [described], limits: { server: { used: 1, max: 5 }, creator: { used: 1, max: 5 } } },
            };
          case "bots.preview":
            return {
              status: 200,
              body: {
                preview: {
                  serverPermissionMask: "0",
                  channels: [
                    { id: channel.guid, name: "general", type: "SERVER_TEXT", permissions: "3" },
                    // one this instance isn't shown has nothing here to be named by
                    { id: remote.guid("channel"), name: "hidden", type: "SERVER_TEXT", permissions: "3" },
                  ],
                },
              },
            };
          case "bots.profile":
            heldWhileAsked = (await database.Media.findOne({ where: { guid: options.body.body.icon.guid } })).status;
            return { status: 200, body: { bot: described }, snapshot: changed };
          default:
            throw new Error(`unexpected route ${options.body.route}`);
        }
      });
      const path = `/server/${serverId}/bots`;
      const settings = { name: "Helper", roleIds: [role.id], serverPermissionMask: "0", channelPermissionMask: "3" };
      const made = await apiFetch(baseUrl, path, { method: "POST", token: alice.token, body: settings });
      assert.equal(made.res.status, 201, JSON.stringify(made.json));
      assert.deepEqual(requests[0].options.body, {
        route: "bots.create",
        params: { serverId: snapshot.server.guid },
        query: {},
        body: { ...settings, roleIds: [role.guid] },
      });
      const shadow = await database.User.findOne({ where: { guid: account.guid } });
      const { bot } = made.json;
      // the owner's id for the bot, and ours for everything it names; a role we aren't shown is left out
      assert.deepEqual(
        [bot.id, bot.serverId, bot.userId, bot.createdBy, bot.authorizedBy, bot.roleIds],
        [7, serverId, shadow.id, alice.id, alice.id, [role.id]],
      );
      assert.equal(made.json.token, "the-owners-secret");
      assert.equal(made.res.headers.get("cache-control"), "no-store");
      // the bot, its account's secret and its limits are the owner's: none of it is kept here
      assert.equal(await database.ServerBot.count(), 0);
      assert.equal(await database.UserToken.count({ where: { userId: shadow.id } }), 0);

      const listed = await apiFetch(baseUrl, path, { token: alice.token });
      assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
      assert.deepEqual(
        listed.json.bots.map((entry: any) => [entry.id, entry.userId]),
        [[7, shadow.id]],
      );
      assert.equal(listed.json.limits.server.max, 5);
      const { name: _name, ...access } = settings;
      const preview = await apiFetch(baseUrl, `${path}/preview`, { method: "POST", token: alice.token, body: access });
      assert.equal(preview.res.status, 200, JSON.stringify(preview.json));
      assert.deepEqual(
        preview.json.preview.channels.map((entry: any) => entry.id),
        [channel.id],
      );

      // a picture sent as a file is kept here as her upload, asked for as a profile change, and let go of
      const sent = await fetch(`${baseUrl}${path}/7/avatar?filename=bot.png`, {
        method: "POST",
        body: new Uint8Array(TINY_PNG),
        headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(sent.status, 200, JSON.stringify(await sent.clone().json()));
      assert.equal(((await sent.json()) as any).bot.id, 7);
      const asked = requests.at(-1)!.options.body;
      assert.deepEqual([asked.route, asked.params], ["bots.profile", { serverId: snapshot.server.guid, botId: "7" }]);
      assert.deepEqual(Object.keys(asked.body), ["icon"]);
      assert.equal(asked.body.icon.mediaType, "user_icon");
      assert.ok(asked.body.icon.guid.startsWith(`media:${LOCAL}:`));
      assert.equal(heldWhileAsked, "linked");
      const left = await database.Media.findOne({ where: { guid: asked.body.icon.guid } });
      assert.ok(!left || left.status === "removed");

      // someone of ours who isn't in it has nothing to ask its owner
      const dave = await createTestUser(`fed-manage-bots-${Date.now()}@test.com`);
      const asking = requests.length;
      const outside = await apiFetch(baseUrl, path, { token: dave.token });
      assert.equal(outside.res.status, 403, JSON.stringify(outside.json));
      assert.equal(requests.length, asking);
    });

    it("lists every managed route where its router has it, under the same method, path and parameters", () => {
      const mounts: Record<string, any> = {
        "/soundboard": soundboardRouter,
        "/calendar": calendarRouter,
        "/server": serverRouter,
        "/server/:serverId/bots": botRouter,
        "/role": serverRoleRouter,
        "/channel": channelRouter,
        "/moderation": moderationRouter,
        "/livekit": livekitRouter,
      };
      const wrapped = new Map<string, { method: string; path: string }>();
      for (const [prefix, router] of Object.entries(mounts)) {
        for (const layer of router.stack) {
          for (const handler of layer.route?.stack ?? []) {
            if (!handler.handle.managedRoute) continue;
            assert.ok(!wrapped.has(handler.handle.managedRoute), `${handler.handle.managedRoute} is wrapped twice`);
            wrapped.set(handler.handle.managedRoute, {
              method: String(handler.method).toUpperCase(),
              path: prefix + layer.route.path,
            });
          }
        }
      }
      assert.deepEqual([...wrapped.keys()].sort(), Object.keys(MANAGED_ROUTES).sort());
      for (const [name, route] of Object.entries(MANAGED_ROUTES)) {
        assert.deepEqual(wrapped.get(name), { method: route.method, path: route.path }, name);
        const named = [...route.path.matchAll(/:(\w+)/g)].map((match) => match[1]).sort();
        assert.deepEqual(Object.keys(route.params).sort(), named, name);
      }
    });

    it("leaves it there, and forgets the copy once none of ours are in it", async () => {
      const { serverId } = await join();
      const { requests } = captureFederation(() => ({ success: true }));
      const left = await apiFetch(baseUrl, `/server/${serverId}/leave`, { method: "DELETE", token: alice.token });
      assert.equal(left.res.status, 200, JSON.stringify(left.json));
      assert.equal(requests[0].path, `/servers/${encodeURIComponent(snapshot.server.guid)}/leave`);
      assert.equal(await database.Server.count({ where: { id: serverId } }), 0);
    });

    it("forgets the copy when the owner deletes the server", async () => {
      const { serverId } = await join();
      await remote.deliver(
        origin,
        remote.activity("server.removed", { serverGuid: snapshot.server.guid, userGuids: null }),
      );
      assert.equal(await database.Server.count({ where: { id: serverId } }), 0);
    });

    it("never lets the owner put our users in its server, or speak for them", async () => {
      const carol = await createTestUser(`fed-server-carol-${Date.now()}@test.com`);
      const carolGuid = (await database.User.findByPk(carol.id)).guid;
      const pulledIn = {
        ...snapshot,
        members: [...snapshot.members, { userGuid: carolGuid, nickname: null, timeoutUntil: null, roleGuids: [] }],
        users: [
          ...snapshot.users,
          {
            guid: carolGuid,
            username: carol.username,
            displayName: null,
            avatarShape: null,
            avatar: null,
            statusMessage: null,
            updatedAt: new Date().toISOString(),
          },
        ],
      };
      // nobody of ours joined it, so nothing is kept
      await remote.deliver(origin, remote.activity("server.snapshot", { snapshot: pulledIn }));
      assert.equal(await database.Server.count({ where: { guid: snapshot.server.guid } }), 0);

      // alice joins; carol still isn't added by a later snapshot
      await join();
      await remote.deliver(
        origin,
        remote.activity("server.snapshot", { snapshot: { ...pulledIn, version: snapshot.version + 1 } }),
      );
      const server = await database.Server.findOne({ where: { guid: snapshot.server.guid } });
      assert.equal(await database.ServerMember.count({ where: { serverId: server.id, userId: carol.id } }), 0);
      assert.equal(await database.ServerMember.count({ where: { serverId: server.id, userId: alice.id } }), 1);

      // nor can it say alice wrote something she didn't
      const forged = wireMessage(snapshot.channels[0].guid, aliceGuid, "I never said this");
      await remote.deliver(origin, remote.activity("message.created", { message: forged, author: snapshot.users[1] }));
      assert.equal(await database.Message.count({ where: { guid: forged.guid } }), 0);
    });

    it("refuses a snapshot of a server its sender doesn't own", async () => {
      const other = await new FakeInstance("other.example").register();
      await other.deliver(origin, other.activity("server.snapshot", { snapshot }));
      assert.equal(await database.Server.count({ where: { guid: snapshot.server.guid } }), 0);
    });
  });
});
