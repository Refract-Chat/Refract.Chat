import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { io as ioClient } from "socket.io-client";
import { emojiToken, FriendshipStatus, SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import storage from "../../src/redis/redis";
import FederationShadows from "../../src/federation/shadows";
import {
  refreshPresenceForViewer,
  refreshRemotePresence,
  waitForPresenceRefreshes,
} from "../../src/federation/presenceRefresh";
import { describePresence } from "../../src/federation/presenceSource";
import ChannelService from "../../src/services/channel";
import SocketService from "../../src/services/socket";
import UserService from "../../src/services/user";
import UserPeerSettingService from "../../src/services/userPeerSetting";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { captureFederation, enableFederation, FakeInstance, resetFederationStubs } from "./fixtures";

describe("federation: presence recovery", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let remote: FakeInstance;
  let alice: Awaited<ReturnType<typeof createTestUser>>;
  let bob: ReturnType<FakeInstance["user"]>;
  let bobId: number;
  let aliceGuid: string;
  let channel: any;
  const connected = SocketService.getConnectedUserIds;
  const mobile = SocketService.getMobilePlatform;

  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser("presence-refresh@test.example");
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
    bob = remote.user("bob");
    bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    captureFederation();
    channel = await ChannelService.createPrivateChannel([alice.id, bobId]);
    await database.Friendship.create({ initiatorId: alice.id, recipientId: bobId, status: FriendshipStatus.ACCEPTED });
  });
  afterEach(async () => {
    await waitForPresenceRefreshes();
    SocketService.getConnectedUserIds = connected;
    SocketService.getMobilePlatform = mobile;
    resetFederationStubs();
  });

  const snapshot = (masks: { viewerGuid: string; status: "offline" | "busy" }[] = []) => ({
    updatedAt: new Date().toISOString(),
    presence: {
      userGuid: bob.guid,
      activeStatus: "online",
      mobilePlatform: "android",
      statusMessage: "Available",
      statusEmoji: "😀",
      masks,
    },
  });

  it("refreshes a remote status with its source's privacy masks, without changing what everyone else sees", async () => {
    const { requests } = captureFederation((domain, method, path, options) => {
      assert.equal(domain, "remote.example");
      assert.equal(method, "GET");
      assert.equal(path, `/users/${encodeURIComponent(bob.guid)}/presence`);
      assert.equal(options.actor, aliceGuid);
      return snapshot([{ viewerGuid: aliceGuid, status: "offline" }]);
    });
    await refreshRemotePresence(alice.id, bobId);
    assert.equal((await UserPeerSettingService.getMasksForViewer(alice.id)).get(bobId), "offline");
    assert.equal(
      (await storage.userLive.getUserLive(bobId))?.activeStatus,
      "online",
      "the viewer's mask must not overwrite global state",
    );
    await refreshRemotePresence(alice.id, bobId);
    assert.equal(requests.length, 1, "status reads share the refresh throttle");
  });

  it("looks up the image of a custom status emoji with its source", async () => {
    const guid = remote.guid("media");
    const token = emojiToken({ name: "party", mediaGuid: guid, extension: "gif" });
    captureFederation((_domain, _method, path) => {
      if (path.endsWith("/presence")) {
        const { updatedAt, presence } = snapshot();
        return { updatedAt, presence: { ...presence, statusEmoji: token } };
      }
      return { media: { guid, mediaType: "custom_emoji", extension: "gif", fileName: null, size: 10 } };
    });
    await refreshRemotePresence(alice.id, bobId);
    assert.equal((await storage.userLive.getUserLive(bobId))?.statusEmoji, token);
    assert.equal(await database.Media.count({ where: { guid } }), 1);
  });

  it("bootstraps remote member presence when a local viewer connects", async () => {
    captureFederation(() => snapshot());
    const socket = ioClient(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token: alice.token },
      autoConnect: false,
      reconnection: false,
      transports: ["websocket"],
    });
    try {
      const status = new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("missing bootstrap presence")), 5000);
        socket.on(SocketEventType.USER_STATUS, (data) => {
          if (data.userId === bobId) {
            clearTimeout(timer);
            resolve(data);
          }
        });
      });
      socket.connect();
      const data = await status;
      assert.equal(data.activeStatus, "online");
      assert.equal(data.mobilePlatform, "android");
    } finally {
      socket.disconnect();
    }
  });

  it("does not block member listing while a remote presence request is pending", async () => {
    let release!: () => void;
    let asked!: () => void;
    const started = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    captureFederation(async () => {
      asked();
      await held;
      return snapshot();
    });
    try {
      const response = await apiFetch(env.baseUrl, `/channel/${channel.id}/members`, { token: alice.token });
      assert.equal(response.res.status, 200);
      await started;
      assert.equal((await database.User.findByPk(bobId)).activeStatus, "offline");
    } finally {
      release();
      await waitForPresenceRefreshes();
    }
    assert.equal((await database.User.findByPk(bobId)).activeStatus, "online");
  });

  it("never requests strangers' presence and clears online/device state for blocked instances", async () => {
    const stranger = await createTestUser("presence-stranger@test.example");
    const { requests } = captureFederation(() => snapshot());
    await refreshRemotePresence(stranger.id, bobId);
    assert.equal(requests.length, 0);
    await refreshPresenceForViewer(alice.id);
    assert.equal((await storage.userLive.getUserLive(bobId))?.mobilePlatform, "android");
    enableFederation({ blockedInstances: ["remote.example"] });
    await refreshRemotePresence(alice.id, bobId);
    assert.equal((await storage.userLive.getUserLive(bobId))?.activeStatus, "offline");
    assert.equal((await storage.userLive.getUserLive(bobId))?.mobilePlatform, null);
    assert.equal(requests.length, 1);
  });

  it("serves ordered source snapshots only for a related actor and only masks for its instance", async () => {
    await UserService.updateUser(alice.id, { activeStatus: "online", mobilePlatform: "android" });
    await UserPeerSettingService.update(alice.id, bobId, { maskedStatus: "busy" });
    SocketService.getConnectedUserIds = async () => [alice.id];
    SocketService.getMobilePlatform = async () => "android";
    const path = `/users/${encodeURIComponent(aliceGuid)}/presence`;
    assert.equal((await remote.send(env.socketUrl, "GET", path)).res.status, 403);
    const reply = await remote.send(env.socketUrl, "GET", path, undefined, { actor: bob.guid });
    assert.equal(reply.res.status, 200);
    assert.equal(reply.json.presence.activeStatus, "online");
    assert.equal(reply.json.presence.mobilePlatform, "android");
    assert.deepEqual(reply.json.presence.masks, [{ viewerGuid: bob.guid, status: "busy" }]);
    const again = await describePresence(alice.id, ["elsewhere.example"]);
    assert.ok(Date.parse(again!.updatedAt) > Date.parse(reply.json.updatedAt));
    assert.equal(again!.presences.has("elsewhere.example"), false, "instances without friends receive no presence");
    const outsider = remote.user("outsider");
    await FederationShadows.upsertUser(remote.row, outsider);
    assert.equal((await remote.send(env.socketUrl, "GET", path, undefined, { actor: outsider.guid })).res.status, 403);
  });
});
