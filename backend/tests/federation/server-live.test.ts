import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import {
  ChannelType,
  SocketEventType,
  channelPermissions,
  hasChannelPermission,
  serializePermissions,
} from "@refract-chat/sdk";

import database from "../../models";
import storage from "../../src/redis/redis";
import ChannelService from "../../src/services/channel";
import PermissionService from "../../src/services/permission";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ActivityService from "../../src/services/activity";
import SocketService from "../../src/services/socket";
import FederationAudience from "../../src/federation/audience";
import { FederationRequestError } from "../../src/federation/client";
import FederationServers from "../../src/federation/servers";
import FederationShadows from "../../src/federation/shadows";
import { checkActivity, checkResponse, requestBodies, SchemaError } from "../../src/federation/schema";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  LOCAL,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
} from "./fixtures";

describe("federation: server voice rosters before joining", () => {
  let httpServer: http.Server;
  let origin: string;
  let remote: FakeInstance;
  let owner: { id: number; username: string };
  let ownerGuid: string;
  let server: any;
  let created: any;
  let voice: any;
  let remoteUserId: number;
  let viewer: ReturnType<FakeInstance["user"]>;

  before(async () => {
    ({ httpServer, socketUrl: origin } = await createTestServer());
  });
  after(() => httpServer.close());
  afterEach(resetFederationStubs);

  beforeEach(async () => {
    enableFederation();
    captureFederation();
    remote = await new FakeInstance("remote.example").register();
    owner = await createTestUser(`server-live-${randomUUID()}@test.com`);
    ownerGuid = (await database.User.findByPk(owner.id)).guid;
    created = await ServerService.create({ name: "voice rosters", createdBy: owner.id });
    ({ server } = created);
    viewer = remote.user("viewer");
    remoteUserId = (await FederationShadows.upsertUser(remote.row, viewer))!;
    await ServerMemberService.addMember(server.id, remoteUserId);
    voice = (await ChannelService.listByServer(server.id)).find((channel: any) => channel.type === "SERVER_VOICE");
  });

  const path = () => `/servers/${encodeURIComponent(server.guid)}/live`;
  // asked as one member: the roster is theirs to see, not their instance's
  const read = (actor = viewer.guid) => remote.send(origin, "GET", path(), undefined, { actor });
  const addOwner = () =>
    storage.channelLive.addUserToChannel(
      voice.id,
      voice.guid,
      { id: owner.id, guid: ownerGuid, username: owner.username, isMuted: true, isDeaf: false, streams: [] },
      server.id,
    );

  it("returns occupied and empty voice channels without creating a voice token or exposing room secrets", async () => {
    const empty = await ChannelService.create({
      serverId: server.id,
      createdBy: owner.id,
      type: ChannelType.SERVER_VOICE,
    });
    const key = await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id);
    await storage.channelLive.grantTemporaryVoiceAccess(voice.id, voice.guid, server.id, owner.id);
    const live = await addOwner();
    const started = Date.now();
    const result = await read();
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.deepEqual(
      new Set(result.json.channels.map((channel: any) => channel.channelGuid)),
      new Set([voice.guid, empty.guid]),
    );
    const occupied = result.json.channels.find((channel: any) => channel.channelGuid === voice.guid);
    assert.equal(occupied.live.version, live.lastUpdated);
    assert.deepEqual(occupied.live.users, [
      { userGuid: ownerGuid, username: owner.username, isMuted: true, isDeaf: false, isAfk: false, streams: [] },
    ]);
    const idle = result.json.channels.find((channel: any) => channel.channelGuid === empty.guid);
    assert.deepEqual(idle.live.users, []);
    assert.ok(idle.live.version >= started);
    assert.equal(JSON.stringify(result.json).includes(key), false);
    assert.equal(JSON.stringify(result.json).includes("temporaryVoiceAccess"), false);
    assert.equal(JSON.stringify(result.json).includes("encryptionKey"), false);
    assert.deepEqual(
      result.json.users.map((user: any) => user.guid),
      [ownerGuid],
    );
    assert.equal(result.json.users[0].username, owner.username);
    assert.equal("profile" in result.json.users[0], false);
    assert.equal(await database.UserToken.count({ where: { userId: remoteUserId, tokenType: "LIVEKIT" } }), 0);
    checkResponse("serverLive", LOCAL, remote.domain, result.json);
  });

  it("describes occupied participants once across channels without loading their full profile", async () => {
    const another = await ChannelService.create({
      serverId: server.id,
      createdBy: owner.id,
      type: ChannelType.SERVER_VOICE,
    });
    const live = await addOwner();
    await storage.channelLive.addUserToChannel(another.id, another.guid, live.users[0], server.id);
    const result = await read();
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.channels.length, 2);
    assert.deepEqual(
      result.json.users.map((user: any) => user.guid),
      [ownerGuid],
    );
    assert.equal("profile" in result.json.users[0], false);
  });

  it("allows viewing a roster without permission to connect", async () => {
    await database.ChannelServerRole.create({
      channelId: voice.id,
      serverId: server.id,
      roleId: server.defaultRoleId,
      denyPermissionMask: serializePermissions(channelPermissions.connect),
    });
    const permissions = await PermissionService.getUserChannelPermissions(voice.id, remoteUserId);
    assert.equal(hasChannelPermission(permissions, "view_channel"), true);
    assert.equal(hasChannelPermission(permissions, "connect"), false);
    await addOwner();
    const result = await read();
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.channels[0].live.users[0].userGuid, ownerGuid);
  });

  it("omits channels the asking member may not view", async () => {
    await database.ChannelServerRole.create({
      channelId: voice.id,
      serverId: server.id,
      roleId: server.defaultRoleId,
      denyPermissionMask: serializePermissions(channelPermissions.view_channel),
    });
    await addOwner();
    const result = await read();
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.deepEqual(result.json.channels, []);
    assert.deepEqual(result.json.users, []);
  });

  it("answers for the asking member alone, though another on their instance may see more", async () => {
    await database.ChannelServerRole.create({
      channelId: voice.id,
      serverId: server.id,
      roleId: server.defaultRoleId,
      denyPermissionMask: serializePermissions(channelPermissions.view_channel),
    });
    const admin = remote.user("admin");
    const adminId = (await FederationShadows.upsertUser(remote.row, admin))!;
    await ServerMemberService.addMember(server.id, adminId);
    await ServerMemberService.assignRoleToMember(server.id, adminId, created.roles.admin.id);
    await addOwner();
    assert.deepEqual((await read()).json.channels, []);
    const seen = await read(admin.guid);
    assert.deepEqual(
      seen.json.channels.map((channel: any) => channel.channelGuid),
      [voice.guid],
    );
  });

  it("requires the request be made as one of the instance's users", async () => {
    assert.equal((await remote.send(origin, "GET", path())).res.status, 403);
  });

  it("refuses someone who is not a member, even if others elsewhere are", async () => {
    const outsider = await new FakeInstance("outsider.example").register();
    const stranger = outsider.user("stranger");
    await FederationShadows.upsertUser(outsider.row, stranger);
    assert.equal((await outsider.send(origin, "GET", path(), undefined, { actor: stranger.guid })).res.status, 404);
    await database.ServerMember.destroy({ where: { serverId: server.id, userId: remoteUserId } });
    assert.equal((await read()).res.status, 404);
  });

  it("requires a trusted signature and a server owned here", async () => {
    assert.equal((await fetch(`${origin}/federation/v1/servers/${encodeURIComponent(server.guid)}/live`)).status, 401);
    assert.equal(
      (await remote.send(origin, "GET", `/servers/${encodeURIComponent(remote.guid("server"))}/live`)).res.status,
      400,
    );
    await remote.row.update({ trust: "pending" });
    assert.equal((await read()).res.status, 403);
  });

  it("validates roster ownership, cardinality and fields while stripping private fields", () => {
    const live = { version: Date.now(), users: [], encryptionKey: "must-not-pass" };
    const channel = { channelGuid: voice.guid, live };
    const parsed = checkResponse("serverLive", LOCAL, remote.domain, { channels: [channel], users: [] });
    assert.equal("encryptionKey" in parsed.channels[0].live, false);
    assert.throws(
      () => checkResponse("serverLive", remote.domain, LOCAL, { channels: [channel], users: [] }),
      SchemaError,
    );
    assert.throws(() => checkResponse("serverLive", LOCAL, remote.domain, { channels: [channel] }), SchemaError);
    assert.throws(
      () => checkResponse("serverLive", LOCAL, remote.domain, { channels: Array(1001).fill(channel), users: [] }),
      SchemaError,
    );
    assert.throws(
      () =>
        checkResponse("serverLive", LOCAL, remote.domain, {
          channels: [{ ...channel, live: { version: "bad", users: [] } }],
          users: [],
        }),
      SchemaError,
    );
    // stamped far ahead of our clock, it would lock out every roster after it
    assert.throws(
      () =>
        checkResponse("serverLive", LOCAL, remote.domain, {
          channels: [{ ...channel, live: { version: Date.now() + 60 * 60 * 1000, users: [] } }],
          users: [],
        }),
      SchemaError,
    );
    const skewed = { ...channel, live: { version: Date.now() + 60 * 1000, users: [] } };
    assert.equal(
      checkResponse("serverLive", LOCAL, remote.domain, { channels: [skewed], users: [] }).channels.length,
      1,
      "a clock a little ahead is allowed",
    );
  });
});

describe("federation: activities in a server's call across instances", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let emitted: { userIds: number[]; event: string; data: any }[];
  const emitToUsers = SocketService.emitToUsers;
  const inCall = (channel: any, serverId: number, user: { id: number; guid: string; username: string }) =>
    storage.channelLive.addUserToChannel(
      channel.id,
      channel.guid,
      { id: user.id, guid: user.guid, username: user.username, isMuted: false, isDeaf: false, streams: [] },
      serverId,
    );
  // what a page sent is gathered for a moment before it goes to another instance
  const relayed = () => new Promise((resolve) => setTimeout(resolve, 300));

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });
  after(() => httpServer.close());
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    emitted = [];
    SocketService.emitToUsers = ((userIds: number[], event: string, data: any) => {
      emitted.push({ userIds, event, data });
    }) as typeof SocketService.emitToUsers;
  });
  afterEach(async () => {
    SocketService.emitToUsers = emitToUsers;
    resetFederationStubs();
    // which pages ours may frame is remembered past a test, in Redis and in this process
    await database.Activity.destroy({ where: {} });
    await storage.client.del("activity_frame_origins");
    await ActivityService.refreshFrameOrigins();
  });

  describe("in a call of ours, for a member from elsewhere", () => {
    let owner: { id: number; guid: string; username: string; token: string };
    let ownerGuid: string;
    let server: any;
    let voice: any;
    let viewer: ReturnType<FakeInstance["user"]>;
    let viewerId: number;
    let activity: any;
    let delivered: ReturnType<typeof captureFederation>["delivered"];
    let requests: ReturnType<typeof captureFederation>["requests"];
    const path = () => `/channels/${encodeURIComponent(voice.guid)}/activity`;
    const act = (body: Record<string, unknown>, actor: string | null = viewer.guid) =>
      remote.send(origin, "POST", path(), body, { actor });

    beforeEach(async () => {
      ({ delivered, requests } = captureFederation(() => ({ success: true })));
      owner = await createTestUser(`activity-owner-${randomUUID()}@test.com`);
      ownerGuid = (await database.User.findByPk(owner.id)).guid;
      ({ server } = await ServerService.create({ name: "movie night", createdBy: owner.id }));
      viewer = remote.user("viewer");
      viewerId = (await FederationShadows.upsertUser(remote.row, viewer))!;
      await ServerMemberService.addMember(server.id, viewerId);
      voice = (await ChannelService.listByServer(server.id)).find((channel: any) => channel.type === "SERVER_VOICE");
      activity = await database.Activity.create({
        name: "Watch together",
        url: "https://activities.example/watch/",
        createdBy: owner.id,
      });
      FederationAudience.forgetLive();
    });

    it("tells their instance our catalog and what is open, and only to someone who can see the channel", async () => {
      const read = await remote.send(origin, "GET", `${path()}?catalog=1`, undefined, { actor: viewer.guid });
      assert.equal(read.res.status, 200, JSON.stringify(read.json));
      assert.equal(read.json.session, null);
      assert.deepEqual(read.json.activities, [
        {
          id: activity.id,
          name: "Watch together",
          url: "https://activities.example/watch/",
          description: null,
          revision: 0,
        },
      ]);
      // what a member's instance would check it against
      checkResponse("channelActivity", LOCAL, remote.domain, read.json);

      const stranger = remote.user("stranger");
      captureFederation(() => ({ success: true, user: stranger }));
      const refused = await remote.send(origin, "GET", path(), undefined, { actor: stranger.guid });
      assert.equal(refused.res.status, 404);
      assert.equal((await remote.send(origin, "GET", path())).res.status, 403);
    });

    it("lets them open, join and leave one under the rules for anyone here, telling every instance each change", async () => {
      // not in the call yet: refused as one of ours would be
      const early = await act({ action: "start", activityId: activity.id });
      assert.equal(early.res.status, 403, JSON.stringify(early.json));
      assert.equal(early.json.error.code, "not_in_call");

      await inCall(voice, server.id, { id: viewerId, guid: viewer.guid, username: "viewer@remote.example" });
      await inCall(voice, server.id, { id: owner.id, guid: ownerGuid, username: owner.username });
      const started = await act({ action: "start", activityId: activity.id });
      assert.equal(started.res.status, 200, JSON.stringify(started.json));
      checkResponse("channelActivity", LOCAL, remote.domain, started.json);
      assert.equal(started.json.session.activity.id, activity.id);
      assert.equal(started.json.session.startedByGuid, viewer.guid);
      // the page knows each of them by our id for them
      assert.deepEqual(started.json.session.participants, [{ userGuid: viewer.guid, pageId: viewerId }]);
      assert.equal((await ActivityService.getSession(voice.id))!.startedBy, viewerId);

      const joined = await apiFetch(baseUrl, `/activity/channel/${voice.id}/join`, {
        method: "POST",
        token: owner.token,
      });
      assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
      const updates = delivered.filter((entry) => entry.activity.type === "channel.activity.updated");
      assert.ok(updates.length >= 2);
      assert.ok(updates.every((entry) => entry.domain === "remote.example"));
      const latest = checkActivity(LOCAL, remote.domain, updates.at(-1)!.activity) as any;
      assert.equal(latest.payload.channelGuid, voice.guid);
      assert.deepEqual(latest.payload.session.participants, [
        { userGuid: viewer.guid, pageId: viewerId },
        { userGuid: ownerGuid, pageId: owner.id },
      ]);

      // only whoever started it, or someone who may move members, ends it for everyone
      const left = await act({ action: "leave" });
      assert.deepEqual(left.json.session.participants, [{ userGuid: ownerGuid, pageId: owner.id }]);
      const other = remote.user("other");
      const otherId = (await FederationShadows.upsertUser(remote.row, other))!;
      await ServerMemberService.addMember(server.id, otherId);
      const ended = await act({ action: "end" }, other.guid);
      assert.equal(ended.res.status, 403, JSON.stringify(ended.json));
      assert.ok(await ActivityService.getSession(voice.id));
      assert.equal((await act({ action: "start" })).res.status, 400);

      await ActivityService.end(voice.id);
      const closed = delivered.filter((entry) => entry.activity.type === "channel.activity.updated").at(-1)!;
      assert.equal((closed.activity.payload as any).session, null);
    });

    it("passes what pages send between its own people and every other instance's, in the order sent", async () => {
      const third = await new FakeInstance("third.example").register();
      const guest = third.user("guest");
      const guestId = (await FederationShadows.upsertUser(third.row, guest))!;
      await ServerMemberService.addMember(server.id, guestId);
      FederationAudience.forgetLive();
      await inCall(voice, server.id, { id: viewerId, guid: viewer.guid, username: "viewer@remote.example" });
      await inCall(voice, server.id, { id: owner.id, guid: ownerGuid, username: owner.username });
      await inCall(voice, server.id, { id: guestId, guid: guest.guid, username: "guest@third.example" });
      const session = (await ActivityService.start(voice.id, owner.id, activity.id)) as any;
      await ActivityService.join(voice.id, viewerId);
      await ActivityService.join(voice.id, guestId);
      requests.length = 0;
      emitted.length = 0;

      // from one of ours: to each other instance with someone in it, for its people alone
      for (const step of [1, 2, 3]) {
        assert.equal(
          await ActivityService.relay(owner.id, { channelId: voice.id, sessionId: session.id, data: { step } }),
          null,
        );
      }
      await relayed();
      const sent = requests.filter((request) => request.path === "/activity/messages");
      assert.deepEqual(sent.map((request) => request.domain).sort(), ["remote.example", "third.example"]);
      const toRemote = sent.find((request) => request.domain === "remote.example")!.options.body;
      assert.equal(toRemote.channelGuid, voice.guid);
      assert.equal(toRemote.sessionId, session.id);
      // as the instance it goes to would check it
      requestBodies.activityMessages(toRemote, { origin: LOCAL, local: remote.domain, actor: null }, "");
      assert.deepEqual(
        toRemote.messages,
        [1, 2, 3].map((step) => ({
          fromGuid: ownerGuid,
          fromPageId: owner.id,
          toGuids: [viewer.guid],
          data: { step },
        })),
      );

      // from theirs: to our own in it over their sockets, and on to the third instance, never back
      requests.length = 0;
      emitted.length = 0;
      const incoming = await remote.send(origin, "POST", "/activity/messages", {
        channelGuid: voice.guid,
        sessionId: session.id,
        messages: [{ fromGuid: viewer.guid, data: { hello: true } }],
      });
      assert.equal(incoming.res.status, 200, JSON.stringify(incoming.json));
      const toOurs = emitted.find((entry) => entry.event === SocketEventType.ACTIVITY_MESSAGE)!;
      assert.ok(toOurs.userIds.includes(owner.id));
      assert.deepEqual(toOurs.data, {
        channelId: voice.id,
        sessionId: session.id,
        fromUserId: viewerId,
        data: { hello: true },
      });
      const onward = requests.filter((request) => request.path === "/activity/messages");
      assert.deepEqual(
        onward.map((request) => request.domain),
        ["third.example"],
      );
      assert.deepEqual(onward[0].options.body.messages, [
        { fromGuid: viewer.guid, fromPageId: viewerId, toGuids: [guest.guid], data: { hello: true } },
      ]);

      // an instance speaks for its own users only, and only for those in the activity
      emitted.length = 0;
      const forged = await remote.send(origin, "POST", "/activity/messages", {
        channelGuid: voice.guid,
        sessionId: session.id,
        messages: [{ fromGuid: guest.guid, data: { forged: true } }],
      });
      assert.equal(forged.res.status, 400);
      const outsider = remote.user("outsider");
      await FederationShadows.upsertUser(remote.row, outsider);
      await remote.send(origin, "POST", "/activity/messages", {
        channelGuid: voice.guid,
        sessionId: session.id,
        messages: [{ fromGuid: outsider.guid, data: { uninvited: true } }],
      });
      assert.equal(emitted.filter((entry) => entry.event === SocketEventType.ACTIVITY_MESSAGE).length, 0);
    });
  });

  describe("in a call another instance hosts, for one of ours", () => {
    let alice: { id: number; guid: string; username: string; token: string };
    let aliceGuid: string;
    let carol: { id: number; guid: string; username: string; token: string };
    let carolGuid: string;
    let bob: ReturnType<FakeInstance["user"]>;
    let voice: any;
    let wire: any;
    const answer = (session: any, extra: Record<string, unknown> = {}) => ({ session, version: Date.now(), ...extra });

    beforeEach(async () => {
      alice = await createTestUser(`activity-alice-${randomUUID()}@test.com`);
      carol = await createTestUser(`activity-carol-${randomUUID()}@test.com`);
      aliceGuid = (await database.User.findByPk(alice.id)).guid;
      carolGuid = (await database.User.findByPk(carol.id)).guid;
      bob = remote.user("bob");
      const snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
      const serverId = (await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id }))!;
      await ServerMemberService.addMember(serverId, carol.id);
      voice = await database.Channel.findOne({ where: { serverId, type: "SERVER_VOICE" } });
      // as its owner tells it: everyone by GUID, and by the id its own pages know them as
      wire = {
        id: randomUUID(),
        activity: {
          id: 9,
          name: "Watch together",
          url: "https://activities.remote.example/watch/",
          description: null,
          revision: 2,
        },
        startedByGuid: bob.guid,
        startedAt: Date.now(),
        participants: [
          { userGuid: bob.guid, pageId: 41 },
          { userGuid: aliceGuid, pageId: 42 },
        ],
      };
    });

    it("reads what is open from its owner, in our ids with the page's own beside them, and its catalog", async () => {
      const { requests } = captureFederation((domain, method, path, options) => {
        assert.deepEqual([domain, method, options.actor], ["remote.example", "GET", aliceGuid]);
        return answer(wire, path.endsWith("?catalog=1") ? { activities: [wire.activity] } : {});
      });
      const read = await apiFetch(baseUrl, `/activity/channel/${voice.id}`, { token: alice.token });
      assert.equal(read.res.status, 200, JSON.stringify(read.json));
      assert.equal(requests[0].path, `/channels/${encodeURIComponent(voice.guid)}/activity`);
      const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
      const { session } = read.json;
      assert.deepEqual(
        [session.id, session.channelId, session.instance, session.startedBy, session.participantIds],
        [wire.id, voice.id, "remote.example", bobId, [bobId, alice.id]],
      );
      assert.deepEqual(session.pageIds, { [bobId]: 41, [alice.id]: 42 });
      assert.deepEqual(
        [session.activity.id, session.activity.url, session.activity.revision],
        [9, wire.activity.url, 2],
      );
      assert.equal("remoteVersion" in session, false);
      // a page of ours opened from now on may frame it
      assert.ok(ActivityService.cachedFrameOrigins().includes("https://activities.remote.example"));

      const catalog = await apiFetch(baseUrl, `/activity?channelId=${voice.id}`, { token: alice.token });
      assert.equal(catalog.res.status, 200, JSON.stringify(catalog.json));
      assert.equal(catalog.json.instance, "remote.example");
      assert.deepEqual(
        catalog.json.activities.map((entry: any) => [entry.id, entry.name]),
        [[9, "Watch together"]],
      );
      const outsider = await createTestUser(`activity-dave-${randomUUID()}@test.com`);
      assert.equal(
        (await apiFetch(baseUrl, `/activity?channelId=${voice.id}`, { token: outsider.token })).res.status,
        404,
      );
    });

    it("asks its owner to open, join, leave and end, and answers with the owner's refusal", async () => {
      const asked: any[] = [];
      captureFederation((domain, method, path, options) => {
        asked.push([method, path, options.actor, options.body]);
        if (options.body.action === "end") {
          throw new FederationRequestError(
            "remote.example",
            403,
            "insufficient_permissions",
            "Not yours to end.",
            false,
          );
        }
        return answer(options.body.action === "leave" ? null : wire);
      });
      const path = `/channels/${encodeURIComponent(voice.guid)}/activity`;
      const started = await apiFetch(baseUrl, `/activity/channel/${voice.id}`, {
        method: "POST",
        token: alice.token,
        body: { activityId: 9 },
      });
      assert.equal(started.res.status, 200, JSON.stringify(started.json));
      assert.equal(started.json.session.id, wire.id);
      const joined = await apiFetch(baseUrl, `/activity/channel/${voice.id}/join`, {
        method: "POST",
        token: alice.token,
      });
      assert.equal(joined.json.session.participantIds.includes(alice.id), true);
      const ended = await apiFetch(baseUrl, `/activity/channel/${voice.id}`, { method: "DELETE", token: alice.token });
      assert.equal(ended.res.status, 403);
      assert.equal(ended.json.error.message, "Not yours to end.");
      const left = await apiFetch(baseUrl, `/activity/channel/${voice.id}/leave`, {
        method: "POST",
        token: alice.token,
      });
      assert.equal(left.json.session, null);
      assert.deepEqual(asked, [
        ["POST", path, aliceGuid, { action: "start", activityId: 9 }],
        ["POST", path, aliceGuid, { action: "join" }],
        ["POST", path, aliceGuid, { action: "end" }],
        ["POST", path, aliceGuid, { action: "leave" }],
      ]);
    });

    it("follows its owner's updates, never an older one after a newer, and forgets it when it closes", async () => {
      captureFederation(() => ({ success: true, user: bob }));
      const update = (session: any, version: number) =>
        remote.deliver(
          origin,
          remote.activity("channel.activity.updated", { channelGuid: voice.guid, session, version }),
        );
      const now = Date.now();
      assert.equal((await update(wire, now)).res.status, 202);
      assert.equal((await ActivityService.getSession(voice.id))!.participantIds.length, 2);
      // one that set out before it, arriving after
      await update({ ...wire, participants: [wire.participants[0]] }, now - 5000);
      assert.equal((await ActivityService.getSession(voice.id))!.participantIds.length, 2);
      await update({ ...wire, participants: [...wire.participants, { userGuid: carolGuid, pageId: 43 }] }, now + 1);
      const held = (await ActivityService.getSession(voice.id))!;
      assert.deepEqual(held.participantIds.slice(1), [alice.id, carol.id]);
      assert.equal(held.pageIds![carol.id], 43);
      // nothing of ours ends or prunes what its owner keeps
      await ActivityService.end(voice.id);
      await ActivityService.leave(voice.id, alice.id);
      assert.equal((await ActivityService.getSession(voice.id))!.participantIds.length, 3);
      await update(null, now + 2);
      assert.equal(await ActivityService.getSession(voice.id), null);
    });

    it("gives what a page sends to our own in it at once, the rest to its owner, and takes what the owner passes on", async () => {
      const { requests } = captureFederation(() => ({ success: true, user: bob }));
      wire.participants.push({ userGuid: carolGuid, pageId: 43 });
      await remote.deliver(
        origin,
        remote.activity("channel.activity.updated", { channelGuid: voice.guid, session: wire, version: Date.now() }),
      );
      requests.length = 0;
      emitted.length = 0;
      assert.equal(
        await ActivityService.relay(alice.id, { channelId: voice.id, sessionId: wire.id, data: { play: 12 } }),
        null,
      );
      const ours = emitted.find((entry) => entry.event === SocketEventType.ACTIVITY_MESSAGE)!;
      assert.deepEqual(ours.userIds, [carol.id]);
      assert.deepEqual(ours.data, {
        channelId: voice.id,
        sessionId: wire.id,
        fromUserId: alice.id,
        fromPageId: 42,
        data: { play: 12 },
      });
      await relayed();
      assert.deepEqual(
        requests.map((request) => [request.domain, request.path, request.options.body]),
        [
          [
            "remote.example",
            "/activity/messages",
            { channelGuid: voice.guid, sessionId: wire.id, messages: [{ fromGuid: aliceGuid, data: { play: 12 } }] },
          ],
        ],
      );
      // as the call's owner would check what it was sent
      requestBodies.activityMessages(
        requests[0].options.body,
        { origin: LOCAL, local: remote.domain, actor: null },
        "",
      );
      // to one person of ours alone, nothing crosses
      requests.length = 0;
      await ActivityService.relay(alice.id, { channelId: voice.id, sessionId: wire.id, data: {}, to: [carol.id] });
      await relayed();
      assert.equal(requests.length, 0);

      emitted.length = 0;
      const passed = await remote.send(origin, "POST", "/activity/messages", {
        channelGuid: voice.guid,
        sessionId: wire.id,
        messages: [
          { fromGuid: bob.guid, fromPageId: 41, toGuids: [aliceGuid], data: { pause: true } },
          { fromGuid: bob.guid, fromPageId: 41, data: { seek: 3 } },
        ],
      });
      assert.equal(passed.res.status, 200, JSON.stringify(passed.json));
      const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
      assert.deepEqual(
        emitted.map((entry) => [entry.userIds, entry.data.fromUserId, entry.data.fromPageId, entry.data.data]),
        [
          [[alice.id], bobId, 41, { pause: true }],
          [[alice.id, carol.id], bobId, 41, { seek: 3 }],
        ],
      );
      // only its owner speaks for a call, and only for the session that is open
      const third = await new FakeInstance("third.example").register();
      emitted.length = 0;
      const notOwner = await third.send(origin, "POST", "/activity/messages", {
        channelGuid: voice.guid,
        sessionId: wire.id,
        messages: [{ fromGuid: third.userGuid(), data: {} }],
      });
      assert.equal(notOwner.res.status, 400);
      await remote.send(origin, "POST", "/activity/messages", {
        channelGuid: voice.guid,
        sessionId: randomUUID(),
        messages: [{ fromGuid: bob.guid, fromPageId: 41, data: {} }],
      });
      assert.equal(emitted.length, 0);
    });
  });
});
