import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { FEDERATION_EPHEMERAL_MAX_AGE_MS, FriendshipStatus, SocketEventType } from "@refract-chat/sdk";

import database from "../../models";
import storage from "../../src/redis/redis";
import Inbox from "../../src/federation/inbox";
import SocketController from "../../src/controllers/socket";
import ChannelService from "../../src/services/channel";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import SocketService from "../../src/services/socket";
import UserService from "../../src/services/user";
import UserPeerSettingService from "../../src/services/userPeerSetting";
import FederationServers from "../../src/federation/servers";
import FederationShadows from "../../src/federation/shadows";
import { expireFederatedPresence } from "../../src/federation/presenceState";
import { apiFetch, befriend, createTestServer, createTestUser, generateTestToken } from "../helpers";
import {
  FakeInstance,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
} from "./fixtures";

let httpServer: http.Server;
let baseUrl: string;
let origin: string;
let remote: FakeInstance;
let alice: { id: number; guid: string; username: string; token: string };
let aliceGuid: string;
let bob: ReturnType<FakeInstance["user"]>;

const original = {
  emitToUser: SocketService.emitToUser,
  emitToChannel: SocketService.emitToChannel,
  emitToServer: SocketService.emitToServer,
  emitToChannelExcept: SocketService.emitToChannelExcept,
  emitServerChannelsUpdated: ChannelService.emitServerChannelsUpdated,
};

/** Record the buzzes our users are shaken by, without sending them. */
function spyOnBuzzes() {
  const shaken: { channelId: number; except: number; senderId: number }[] = [];
  SocketService.emitToChannelExcept = async (channelId: number, except: number, event: string, data: any) => {
    if (event === SocketEventType.CHANNEL_BUZZ) shaken.push({ channelId, except, senderId: data.sender.id });
  };
  return shaken;
}

const buzz = (channelId: number) =>
  apiFetch(baseUrl, `/message/channel/${channelId}/buzz`, { method: "POST", token: alice.token });

/** Record what our users are told, without sending it. */
function spyOnSockets() {
  const emitted: { to: string; id: number; event: string; data: any }[] = [];
  SocketService.emitToUser = async (id: number, event: string, data: any) => {
    emitted.push({ to: "user", id, event, data });
  };
  SocketService.emitToChannel = async (id: number, event: string, data: any) => {
    emitted.push({ to: "channel", id, event, data });
  };
  SocketService.emitToServer = async (id: number, event: string, data: any) => {
    emitted.push({ to: "server", id, event, data });
  };
  return emitted;
}

/** A DM remote.example owns between bob and alice, as its snapshot. */
const conversationThere = () => ({
  version: Date.now(),
  channel: {
    guid: remote.guid("channel"),
    serverGuid: null,
    categoryGuid: null,
    type: "PRIVATE",
    name: null,
    description: null,
    position: 0,
    isPrivate: false,
    slowModeSeconds: 0,
    userLimit: 0,
    syncedWithCategory: false,
    createdByGuid: bob.guid,
    overrides: [],
    createdAt: new Date().toISOString(),
  },
  members: [
    { userGuid: bob.guid, role: "ADMIN" },
    { userGuid: aliceGuid, role: "MEMBER" },
  ],
  users: [bob, remote.user(alice.username, aliceGuid)],
});

/** bob's copy here, as alice's friend: she takes direct messages, buzzes and calls only from friends */
const befriendBob = async () => {
  const bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
  await befriend(alice.id, bobId);
  return bobId;
};

const aged = (activity: any, ms: number) => ({ ...activity, createdAt: new Date(Date.now() - ms).toISOString() });

describe("federation: what is happening now", () => {
  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-now-${Date.now()}@test.com`);
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
    bob = remote.user("bob");
  });

  afterEach(() => {
    resetFederationStubs();
    Object.assign(SocketService, {
      emitToUser: original.emitToUser,
      emitToChannel: original.emitToChannel,
      emitToServer: original.emitToServer,
      emitToChannelExcept: original.emitToChannelExcept,
    });
    ChannelService.emitServerChannelsUpdated = original.emitServerChannelsUpdated;
  });

  describe("in a server we own", () => {
    let serverId: number;
    let text: any;
    let voice: any;
    let bobId: number;

    beforeEach(async () => {
      const created = await ServerService.create({ name: "here", createdBy: alice.id });
      serverId = created.server.id;
      bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
      await ServerMemberService.addMember(serverId, bobId);
      const channels = await ChannelService.listByServer(serverId);
      text = channels.find((channel: any) => channel.type === "SERVER_TEXT");
      voice = channels.find((channel: any) => channel.type === "SERVER_VOICE");
    });

    it("keeps who is typing from elsewhere, and sends everyone's instances the list", async () => {
      const { delivered } = captureFederation();
      await remote.deliver(
        origin,
        remote.activity("channel.typing.set", { channelGuid: text.guid, typing: true }, bob.guid),
      );
      const live = await storage.channelLive.getChannelLive(text.id);
      assert.deepEqual(
        live?.typing.map((user) => user.userId),
        [bobId],
      );
      const list = delivered.find((entry) => entry.activity.type === "channel.typing.updated");
      assert.equal(list?.domain, "remote.example");
      assert.deepEqual(
        (list!.activity.payload as any).users.map((user: any) => user.userGuid),
        [bob.guid],
      );

      await remote.deliver(
        origin,
        remote.activity("channel.typing.set", { channelGuid: text.guid, typing: false }, bob.guid),
      );
      assert.deepEqual((await storage.channelLive.getChannelLive(text.id))?.typing, []);
    });

    it("ignores typing from someone who isn't in the channel, or without someone to act for", async () => {
      const stranger = remote.user("mallory");
      await FederationShadows.upsertUser(remote.row, stranger);
      captureFederation();
      await remote.deliver(
        origin,
        remote.activity("channel.typing.set", { channelGuid: text.guid, typing: true }, stranger.guid),
      );
      const anonymous = await remote.deliver(
        origin,
        remote.activity("channel.typing.set", { channelGuid: text.guid, typing: true }),
      );
      assert.equal(anonymous.json.rejected, 1);
      assert.equal((await storage.channelLive.getChannelLive(text.id))?.typing.length ?? 0, 0);
    });

    it("tells someone's instance what the call's owner did to them", async () => {
      const { delivered } = captureFederation();
      await SocketService.emitToUser(bobId, SocketEventType.VOICE_DISCONNECTED, { channelId: voice.id });
      const told = delivered.find((entry) => entry.activity.type === "channel.call.user");
      assert.equal(told?.domain, "remote.example");
      assert.deepEqual(told!.activity.payload, { channelGuid: voice.guid, userGuid: bob.guid, kind: "disconnected" });
    });

    it("sends the instances there the presence of ours, with the masks they show its people", async () => {
      await database.Friendship.create({
        initiatorId: alice.id,
        recipientId: bobId,
        status: FriendshipStatus.ACCEPTED,
      });
      await UserPeerSettingService.update(alice.id, bobId, { maskedStatus: "busy" });
      const { delivered } = captureFederation();
      const self = await UserService.getUserWithStandardFields(alice.id);
      await SocketService.emitToLiveStatusSubscribers(
        alice.id,
        SocketEventType.USER_STATUS,
        UserService.extractStatusUpdate(alice.id, self),
      );
      const presence = delivered.find((entry) => entry.activity.type === "user.presence.updated");
      assert.equal(presence?.domain, "remote.example");
      assert.equal(presence!.activity.actor, aliceGuid);
      assert.deepEqual((presence!.activity.payload as any).masks, [{ viewerGuid: bob.guid, status: "busy" }]);
    });

    it("sends a fresh snapshot when channels change, though none of ours is online", async () => {
      const { delivered } = captureFederation();
      await ChannelService.emitServerChannelsUpdated(serverId);
      assert.ok(delivered.some((entry) => entry.activity.type === "server.snapshot"));
    });

    it("sends a fresh snapshot when a role is made", async () => {
      const { delivered } = captureFederation();
      const res = await apiFetch(baseUrl, `/role/${serverId}`, {
        method: "POST",
        token: alice.token,
        body: { name: "helpers" },
      });
      assert.equal(res.res.status, 201, JSON.stringify(res.json));
      const sent = delivered.find((entry) => entry.activity.type === "server.snapshot");
      assert.ok((sent!.activity.payload as any).snapshot.roles.some((role: any) => role.name === "helpers"));
    });

    it("tells instances holding a copy of someone when an admin resets their profile", async () => {
      const admin = await createTestUser(`fed-now-admin-${Date.now()}@test.com`);
      await UserService.setInstanceRole(admin.id, "ADMIN");
      const { delivered } = captureFederation();
      const res = await apiFetch(baseUrl, `/admin/users/${alice.guid}/profile/reset`, {
        method: "POST",
        token: await generateTestToken(admin.id),
      });
      assert.equal(res.res.status, 200, JSON.stringify(res.json));
      assert.ok(delivered.some((entry) => entry.activity.type === "user.updated" && entry.domain === "remote.example"));
    });
  });

  it("stops a conversation's ringing elsewhere when the call is given up", async () => {
    const bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const dm = await ChannelService.createPrivateChannel([alice.id, bobId]);
    const { delivered } = captureFederation();
    await SocketService.emitToChannel(dm.id, SocketEventType.CHANNEL_CALL_CANCELLED, {
      channelId: dm.id,
      channelGuid: dm.guid,
      callerId: alice.id,
    });
    const cancelled = delivered.find((entry) => entry.activity.type === "channel.call.cancelled");
    assert.equal(cancelled?.domain, "remote.example");
    assert.deepEqual(cancelled!.activity.payload, { channelGuid: dm.guid, callerGuid: aliceGuid });
  });

  it("forwards typing from a remote member of a DM to the other instance", async () => {
    const bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const dm = await ChannelService.createPrivateChannel([alice.id, bobId]);
    const { delivered } = captureFederation();

    await remote.deliver(
      origin,
      remote.activity("channel.typing.set", { channelGuid: dm.guid, typing: true }, bob.guid),
    );

    const update = delivered.find((entry) => entry.activity.type === "channel.typing.updated");
    assert.equal(update?.domain, "remote.example");
    assert.deepEqual((update?.activity.payload as any).users, [{ userGuid: bob.guid, username: "bob@remote.example" }]);

    // Socket routes pass this as a callback, without binding the class as `this`.
    const handleTypingStart = SocketController.handleTypingStart;
    await handleTypingStart(alice.id, dm.id);
    assert.deepEqual(
      (await storage.channelLive.getChannelLive(dm.id))?.typing.map((user) => user.userId).sort(),
      [alice.id, bobId].sort(),
    );
    const handleTypingStop = SocketController.handleTypingStop;
    await handleTypingStop(alice.id, dm.id);
    assert.deepEqual(
      (await storage.channelLive.getChannelLive(dm.id))?.typing.map((user) => user.userId),
      [bobId],
    );
  });

  it("buzzes a DM's members elsewhere, and shakes ours at a buzz from there once a cooldown", async () => {
    const bobId = await befriendBob();
    const carol = remote.user("carol");
    await FederationShadows.upsertUser(remote.row, carol);
    const dm = await ChannelService.createPrivateChannel([alice.id, bobId]);
    const { delivered } = captureFederation();
    const shaken = spyOnBuzzes();

    assert.equal((await buzz(dm.id)).res.status, 200);
    const told = delivered.filter((entry) => entry.activity.type === "channel.buzz");
    assert.deepEqual(
      told.map((entry) => [entry.domain, entry.activity.payload]),
      [["remote.example", { channelGuid: dm.guid, senderGuid: aliceGuid }]],
    );

    // bob's, then another inside the cooldown, and one from someone not in the DM
    const sent = (from: string) => remote.activity("channel.buzz.sent", { channelGuid: dm.guid }, from);
    await remote.deliver(origin, sent(bob.guid));
    await remote.deliver(origin, sent(bob.guid));
    await remote.deliver(origin, sent(carol.guid));
    assert.deepEqual(shaken, [
      { channelId: dm.id, except: alice.id, senderId: alice.id },
      { channelId: dm.id, except: bobId, senderId: bobId },
    ]);
    // bob's instance shook its own; nobody else is there to tell
    assert.equal(delivered.filter((entry) => entry.activity.type === "channel.buzz").length, 1);
  });

  it("tells a conversation's owner when ours buzz there, and shakes ours at a buzz it passes on", async () => {
    captureFederation();
    await befriendBob();
    const dm = conversationThere();
    await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: dm }));
    const copy = await database.Channel.findOne({ where: { guid: dm.channel.guid } });
    const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
    const { delivered } = captureFederation();
    const shaken = spyOnBuzzes();

    assert.equal((await buzz(copy.id)).res.status, 200);
    const told = delivered.filter((entry) => entry.activity.type.startsWith("channel.buzz"));
    assert.deepEqual(
      told.map((entry) => [entry.domain, entry.activity.type, entry.activity.actor, entry.activity.payload]),
      [["remote.example", "channel.buzz.sent", aliceGuid, { channelGuid: copy.guid }]],
    );

    await remote.deliver(origin, remote.activity("channel.buzz", { channelGuid: copy.guid, senderGuid: bob.guid }));
    assert.deepEqual(shaken, [
      { channelId: copy.id, except: alice.id, senderId: alice.id },
      { channelId: copy.id, except: bobId, senderId: bobId },
    ]);
  });

  describe("in a server another instance owns", () => {
    let snapshot: ReturnType<typeof remoteServerSnapshot>;
    let textCopy: any;
    let voiceCopy: any;
    let bobId: number;

    beforeEach(async () => {
      captureFederation();
      snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
      await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
      textCopy = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      voiceCopy = await database.Channel.findOne({ where: { guid: snapshot.channels[1].guid } });
      bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
    });

    it("tells the owner when ours type, and shows the owner's list", async () => {
      const { delivered } = captureFederation();
      await SocketController.handleTypingStart(alice.id, textCopy.id);
      const set = delivered.find((entry) => entry.activity.type === "channel.typing.set");
      assert.equal(set?.domain, "remote.example");
      assert.equal(set!.activity.actor, aliceGuid);
      assert.deepEqual(set!.activity.payload, { channelGuid: textCopy.guid, typing: true });

      await remote.deliver(
        origin,
        remote.activity("channel.typing.updated", {
          channelGuid: textCopy.guid,
          users: [{ userGuid: bob.guid, username: "bob" }],
        }),
      );
      assert.deepEqual(
        (await storage.channelLive.getChannelLive(textCopy.id))?.typing.map((user) => user.userId),
        [bobId],
      );
    });

    it("ignores what is happening now once it is stale, or dated well ahead of us", async () => {
      const list = remote.activity("channel.typing.updated", {
        channelGuid: textCopy.guid,
        users: [{ userGuid: bob.guid, username: "bob" }],
      });
      await remote.deliver(origin, aged(list, FEDERATION_EPHEMERAL_MAX_AGE_MS + 5000));
      await remote.deliver(origin, aged({ ...list, id: remote.guid("activity") }, -10 * 60 * 1000));
      assert.equal((await storage.channelLive.getChannelLive(textCopy.id))?.typing.length ?? 0, 0);
    });

    it("takes what is happening now from an instance whose clock is not ours, by how long it really waited", async () => {
      const typing = () => storage.channelLive.getChannelLive(textCopy.id).then((live) => live?.typing.length ?? 0);
      const list = (madeAt: number) => ({
        ...remote.activity("channel.typing.updated", {
          channelGuid: textCopy.guid,
          users: [{ userGuid: bob.guid, username: "bob" }],
        }),
        createdAt: new Date(madeAt).toISOString(),
      });
      const deliver = (activity: any, sentAt: number) =>
        remote.send(origin, "POST", "/inbox", { activities: [activity] }, { date: new Date(sentAt).toISOString() });

      // two minutes behind us, well inside what a signed request allows: made and sent in the same moment there
      const behind = Date.now() - 2 * 60_000;
      const taken = await deliver(list(behind), behind + 200);
      assert.equal(taken.json.results[0].status, "queued", JSON.stringify(taken.json));
      assert.equal(await typing(), 1);
      await storage.deleteRedis(`channel_live:${textCopy.id}`);

      // and two minutes ahead
      const ahead = Date.now() + 2 * 60_000;
      assert.equal((await deliver(list(ahead), ahead + 200)).json.results[0].status, "queued");
      assert.equal(await typing(), 1);
      await storage.deleteRedis(`channel_live:${textCopy.id}`);

      // one that waited too long at its sender is still stale, whatever its clock says
      const late = await deliver(list(behind - FEDERATION_EPHEMERAL_MAX_AGE_MS - 5000), behind);
      assert.deepEqual([late.json.results[0].status, late.json.results[0].reason], ["ignored", "stale"]);
      // as is one that waited too long here, in the queue
      const queued = list(behind);
      const timing = { sentAt: behind + 200, receivedAt: Date.now() - FEDERATION_EPHEMERAL_MAX_AGE_MS - 5000 };
      await Inbox.process({ origin: remote.domain, activity: queued as any, timing });
      assert.equal(await typing(), 0);
      await Inbox.process({
        origin: remote.domain,
        activity: queued as any,
        timing: { ...timing, receivedAt: Date.now() },
      });
      assert.equal(await typing(), 1);
    });

    it("resolves a typist when the live update arrives before their member snapshot", async () => {
      const newcomer = remote.user("newcomer");
      const { requests } = captureFederation((domain, method, path) => {
        assert.equal(domain, remote.domain);
        assert.equal(method, "GET");
        assert.equal(path, `/users/${encodeURIComponent(newcomer.guid)}`);
        return { user: newcomer };
      });
      await remote.deliver(
        origin,
        remote.activity("channel.typing.updated", {
          channelGuid: textCopy.guid,
          users: [{ userGuid: newcomer.guid, username: newcomer.username }],
        }),
      );
      assert.equal(requests.length, 1);
      const local = await database.User.findOne({ where: { guid: newcomer.guid } });
      assert.ok(local);
      assert.deepEqual(
        (await storage.channelLive.getChannelLive(textCopy.id))?.typing.map((user) => user.userId),
        [local.id],
      );
    });

    it("never holds what is happening now for an admin to look at", async () => {
      const typing = remote.activity("channel.typing.updated", { channelGuid: textCopy.guid, users: [] });
      const deleted = remote.activity("message.deleted", {
        messageGuid: remote.guid("message"),
        channelGuid: textCopy.guid,
      });
      const held = await Inbox.hold(remote.domain, [typing, deleted]);
      assert.deepEqual([held.accepted, held.rejected], [1, 0]);
      assert.equal(await storage.federation.heldCount(remote.domain), 1);
    });

    it("keeps someone's presence and whom they mask it from, as their home says", async () => {
      await database.Friendship.create({
        initiatorId: alice.id,
        recipientId: bobId,
        status: FriendshipStatus.ACCEPTED,
      });
      const carol = await createTestUser(`fed-now-carol-${Date.now()}@test.com`);
      await remote.deliver(
        origin,
        remote.activity(
          "user.presence.updated",
          {
            userGuid: bob.guid,
            activeStatus: "dnd",
            statusMessage: "away",
            statusEmoji: null,
            masks: [{ viewerGuid: aliceGuid, status: "offline" }],
          },
          bob.guid,
        ),
      );
      assert.equal((await database.User.findByPk(bobId)).activeStatus, "dnd");
      assert.equal((await UserPeerSettingService.getMasksForViewer(alice.id)).get(bobId), "offline");
      assert.equal((await UserPeerSettingService.getMasksForViewer(carol.id)).get(bobId), "offline");

      // the mask lifted
      await remote.deliver(
        origin,
        remote.activity(
          "user.presence.updated",
          {
            userGuid: bob.guid,
            activeStatus: "online",
            mobilePlatform: "ios",
            statusMessage: null,
            statusEmoji: null,
            masks: [],
          },
          bob.guid,
        ),
      );
      assert.equal((await UserPeerSettingService.getMasksForViewer(alice.id)).has(bobId), false);
      assert.equal((await database.User.findByPk(bobId)).mobilePlatform, "ios");
      await remote.deliver(
        origin,
        remote.activity(
          "user.presence.updated",
          {
            userGuid: bob.guid,
            activeStatus: "online",
            statusMessage: null,
            statusEmoji: null,
            masks: [],
          },
          bob.guid,
        ),
      );
      assert.equal(
        (await database.User.findByPk(bobId)).mobilePlatform,
        null,
        "legacy/desktop updates clear the previous phone",
      );
    });

    it("expires unreachable stale mobile presence without discarding privacy masks or overriding fresh updates", async () => {
      await database.Friendship.create({
        initiatorId: alice.id,
        recipientId: bobId,
        status: FriendshipStatus.ACCEPTED,
      });
      await remote.deliver(
        origin,
        remote.activity(
          "user.presence.updated",
          {
            userGuid: bob.guid,
            activeStatus: "online",
            mobilePlatform: "android",
            statusMessage: null,
            statusEmoji: null,
            masks: [{ viewerGuid: aliceGuid, status: "offline" }],
          },
          bob.guid,
        ),
      );
      assert.equal(await expireFederatedPresence(remote.row, bob.guid), false);
      await storage.federation.rememberPresenceReceivedAt(bob.guid, Date.now() - 121_000);
      assert.equal(await expireFederatedPresence(remote.row, bob.guid), true);
      const user = await database.User.findByPk(bobId);
      assert.equal(user.activeStatus, "offline");
      assert.equal(user.mobilePlatform, null);
      assert.equal((await storage.userLive.getUserLive(bobId))?.activeStatus, "offline");
      assert.equal((await UserPeerSettingService.getMasksForViewer(alice.id)).get(bobId), "offline");
      const sourceVersion = await storage.federation.presenceVersion(bob.guid);
      assert.ok(sourceVersion > 0, "local expiry retains the source version for rejecting delayed events");
    });

    it("refuses presence for someone the sender isn't home to", async () => {
      const other = new FakeInstance("other.example");
      const stranger = other.user("eve");
      const res = await remote.deliver(
        origin,
        remote.activity(
          "user.presence.updated",
          { userGuid: stranger.guid, activeStatus: "online", statusMessage: null, statusEmoji: null, masks: [] },
          bob.guid,
        ),
      );
      assert.equal(res.json.rejected, 1);
    });

    it("does not let delayed mobile availability undo a newer desktop/offline update or its privacy mask", async () => {
      await database.Friendship.create({
        initiatorId: alice.id,
        recipientId: bobId,
        status: FriendshipStatus.ACCEPTED,
      });
      const update = (
        activeStatus: "online" | "offline",
        offset: number,
        mobilePlatform: "ios" | null,
        masked: boolean,
      ) => ({
        ...remote.activity(
          "user.presence.updated",
          {
            userGuid: bob.guid,
            activeStatus,
            mobilePlatform,
            statusMessage: mobilePlatform ? "on my phone" : null,
            statusEmoji: null,
            masks: masked ? [{ viewerGuid: aliceGuid, status: "offline" as const }] : [],
          },
          bob.guid,
        ),
        createdAt: new Date(Date.now() - offset).toISOString(),
      });
      const oldMobile = update("online", 5000, "ios", false);
      const desktop = update("online", 3000, null, false);
      const offline = update("offline", 1000, null, true);
      await remote.deliver(origin, desktop);
      await remote.deliver(origin, oldMobile);
      assert.equal((await database.User.findByPk(bobId)).activeStatus, "online");
      assert.equal((await database.User.findByPk(bobId)).mobilePlatform, null);
      await remote.deliver(origin, offline);
      const delayed = { ...oldMobile, id: remote.activity("user.presence.updated", oldMobile.payload, bob.guid).id };
      await remote.deliver(origin, delayed);
      const stored = await database.User.findByPk(bobId);
      assert.equal(stored.activeStatus, "offline");
      assert.equal(stored.mobilePlatform, null);
      assert.equal(stored.statusMessage, null);
      assert.equal((await storage.userLive.getUserLive(bobId))?.activeStatus, "offline");
      assert.equal((await UserPeerSettingService.getMasksForViewer(alice.id)).get(bobId), "offline");
    });

    it("tells our user what the call's owner did to them, and only about its own channels", async () => {
      const emitted = spyOnSockets();
      await remote.deliver(
        origin,
        remote.activity("channel.call.user", {
          channelGuid: voiceCopy.guid,
          userGuid: aliceGuid,
          kind: "disconnected",
        }),
      );
      assert.deepEqual(
        emitted.filter((entry) => entry.to === "user").map((entry) => [entry.id, entry.event, entry.data.channelId]),
        [[alice.id, SocketEventType.VOICE_DISCONNECTED, voiceCopy.id]],
      );

      const other = await new FakeInstance("other.example").register();
      const res = await other.deliver(
        origin,
        other.activity("channel.call.user", {
          channelGuid: voiceCopy.guid,
          userGuid: aliceGuid,
          kind: "disconnected",
        }),
      );
      assert.equal(res.json.rejected, 1);
    });

    it("tells our users who joined, shared and left a call there, and when it ends", async () => {
      const emitted = spyOnSockets();
      const live = (version: number, users: any[]) =>
        remote.activity("channel.live.updated", { channelGuid: voiceCopy.guid, live: { version, users } });
      const bobInCall = (streams: any[]) => ({
        userGuid: bob.guid,
        username: "bob",
        isMuted: false,
        isDeaf: false,
        streams,
      });
      const version = Date.now();
      await remote.deliver(origin, live(version, [bobInCall([])]));
      await remote.deliver(origin, live(version + 1, [bobInCall([{ streamType: "screen", streamData: {} }])]));
      await remote.deliver(origin, live(version + 2, []));
      const events = emitted.filter((entry) => entry.to === "channel").map((entry) => entry.event);
      assert.deepEqual(
        events.filter((event) => event !== SocketEventType.CHANNEL_LIVE_UPDATED),
        [
          SocketEventType.CHANNEL_PARTICIPANT_JOINED,
          SocketEventType.CHANNEL_USER_SCREEN_START,
          SocketEventType.CHANNEL_PARTICIPANT_LEFT,
          SocketEventType.CHANNEL_ROOM_FINISHED,
        ],
      );
    });

    it("tells our users of nickname, timeout and channel changes a snapshot brings", async () => {
      const emitted = spyOnSockets();
      const announced: (number | undefined)[] = [];
      ChannelService.emitServerChannelsUpdated = async (_serverId: number, createdChannelId?: number) => {
        announced.push(createdChannelId);
      };
      const until = new Date(Date.now() + 60_000).toISOString();
      const extra = { ...snapshot.channels[0], guid: remote.guid("channel"), name: "new" };
      await FederationServers.applySnapshot(remote.row, {
        ...snapshot,
        version: snapshot.version + 1,
        channels: [...snapshot.channels, extra],
        members: snapshot.members.map((member) =>
          member.userGuid === aliceGuid ? { ...member, nickname: "Ally" } : { ...member, timeoutUntil: until },
        ),
      });
      const server = (event: string) => emitted.filter((entry) => entry.to === "server" && entry.event === event);
      assert.deepEqual(
        server(SocketEventType.SERVER_MEMBER_UPDATED).map((entry) => [entry.data.userId, entry.data.nickname]),
        [[alice.id, "Ally"]],
      );
      assert.deepEqual(
        server(SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED).map((entry) => [
          entry.data.userId,
          entry.data.timeoutUntil,
        ]),
        [[bobId, until]],
      );
      const created = await database.Channel.findOne({ where: { guid: extra.guid } });
      assert.deepEqual(announced, [created.id]);
    });
  });

  it("stops ringing ours when a call in a conversation there is given up", async () => {
    captureFederation();
    await befriendBob();
    const dm = conversationThere();
    await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: dm }));
    const copy = await database.Channel.findOne({ where: { guid: dm.channel.guid } });
    const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
    const emitted = spyOnSockets();
    await remote.deliver(
      origin,
      remote.activity("channel.call.cancelled", { channelGuid: dm.channel.guid, callerGuid: bob.guid }),
    );
    assert.deepEqual(
      emitted.map((entry) => [entry.id, entry.event, entry.data.callerId]),
      [[copy.id, SocketEventType.CHANNEL_CALL_CANCELLED, bobId]],
    );
  });
});
