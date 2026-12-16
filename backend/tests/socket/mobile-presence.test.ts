import assert from "node:assert/strict";
import { once } from "node:events";
import { afterEach, beforeEach, describe, it } from "mocha";
import { io as ioClient, type Socket } from "socket.io-client";
import { FriendshipStatus, SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import { setupSocketTest, waitForEventWithPredicate, type SocketTestEnv } from "../socket-helpers";
import { apiFetch, befriend } from "../helpers";
import redisStorage from "../../src/redis/redis";
import { waitForSocketHandlers } from "../../src/routes/socket/socket";
import ServerMemberService from "../../src/services/serverMember";
import FederationShadows from "../../src/federation/shadows";
import { captureFederation, enableFederation, FakeInstance, resetFederationStubs } from "../federation/fixtures";

describe("socket - mobile presence", () => {
  let env: SocketTestEnv;
  let mobile: Socket | undefined;
  beforeEach(async () => {
    env = await setupSocketTest();
    // friends see each other's status on a profile
    await befriend(env.users[0].id, env.users[1].id);
  });
  afterEach(async () => {
    mobile?.disconnect();
    await env.cleanup();
    await waitForSocketHandlers();
    resetFederationStubs();
  });

  async function connectMobile(platform: string) {
    const user = env.users[0];
    mobile = ioClient(env.socketUrl, {
      path: "/api/socket.io",
      autoConnect: false,
      reconnection: false,
      auth: { token: user.token, mobilePlatform: platform },
    });
    mobile.on("connect", () => mobile!.emit(SocketEventType.CLIENT_ACTIVE, { idleMs: 0, foreground: true }));
    const ready = waitForEventWithPredicate(mobile, SocketEventType.USER_STATUS, (event) => event.userId === user.id);
    mobile.connect();
    return ready;
  }

  const readStatus = async () =>
    (
      await apiFetch(env.baseUrl, `/user/${env.users[0].guid}/profile`, {
        token: env.users[1].token,
      })
    ).json.profile.user;

  // Observe delivery on the server before draining its async handlers. A state
  // assertion must not race a report/disconnect that is still on the wire.
  async function reportActivity(socket: Socket, data: { idleMs: number; foreground: boolean }) {
    const serverSocket = env.io.sockets.sockets.get(socket.id!);
    assert.ok(serverSocket);
    const received = once(serverSocket, SocketEventType.CLIENT_ACTIVE, { signal: AbortSignal.timeout(10_000) });
    socket.emit(SocketEventType.CLIENT_ACTIVE, data);
    await received;
    await waitForSocketHandlers();
  }

  async function disconnect(socket: Socket) {
    const serverSocket = env.io.sockets.sockets.get(socket.id!);
    assert.ok(serverSocket);
    const received = once(serverSocket, "disconnect", { signal: AbortSignal.timeout(10_000) });
    socket.disconnect();
    await received;
    await waitForSocketHandlers();
  }

  async function reconnectDesktop() {
    const user = env.users[0];
    const ready = waitForEventWithPredicate(
      user.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id,
    );
    user.socket.connect();
    await ready;
    await waitForSocketHandlers();
    // Correct the provisional connection timestamp with actual idle time.
    await reportActivity(user.socket, { idleMs: 300_000, foreground: true });
  }

  for (const platform of ["ios", "android"]) {
    it(`retains the latest ${platform} status after backgrounding and disconnecting until fresh desktop input`, async () => {
      const [user, observer] = env.users;
      await reportActivity(user.socket, { idleMs: 300_000, foreground: true });
      assert.equal((await connectMobile(platform)).mobilePlatform, platform);
      await waitForSocketHandlers();
      const profile = await apiFetch(env.baseUrl, "/user/", { token: user.token });
      assert.equal(profile.json.user.mobilePlatform, platform);

      // A long-running session can outlive the status cache's one-hour TTL.
      await redisStorage.userLive.removeUserLive(user.id);
      await reportActivity(mobile!, { idleMs: 0, foreground: false });
      let status = await readStatus();
      assert.equal(status.activeStatus, "online");
      assert.equal(status.mobilePlatform, platform);

      // Heartbeats carry the last input time, not evidence of new desktop use.
      await reportActivity(user.socket, { idleMs: 300_000, foreground: true });
      assert.equal((await readStatus()).mobilePlatform, platform);

      await disconnect(user.socket);
      await reconnectDesktop();
      assert.equal((await readStatus()).mobilePlatform, platform);
      await disconnect(mobile!);
      await redisStorage.userLive.removeUserLive(user.id);
      status = await readStatus();
      assert.equal(status.activeStatus, "online");
      assert.equal(status.mobilePlatform, platform);
      const disconnectedProfile = await apiFetch(env.baseUrl, "/user/", { token: user.token });
      assert.equal(disconnectedProfile.json.user.mobilePlatform, platform);
      await reportActivity(user.socket, { idleMs: 300_000, foreground: true });
      assert.equal((await readStatus()).mobilePlatform, platform);

      const changed = waitForEventWithPredicate(
        observer.socket,
        SocketEventType.USER_STATUS,
        (event) => event.userId === user.id && event.mobilePlatform === null,
      );
      await reportActivity(user.socket, { idleMs: 0, foreground: true });
      assert.equal((await changed).activeStatus, "online");
      assert.equal((await readStatus()).mobilePlatform, null);

      const offline = waitForEventWithPredicate(
        observer.socket,
        SocketEventType.USER_STATUS,
        (event) => event.userId === user.id && event.activeStatus === "offline",
      );
      await disconnect(user.socket);
      assert.equal((await offline).mobilePlatform, null);
      await reconnectDesktop();
      assert.equal((await readStatus()).mobilePlatform, null);
    });
  }

  it("retains foreground input even when the phone immediately backgrounds before refresh finishes", async () => {
    const [user] = env.users;
    await connectMobile("android");
    await reportActivity(user.socket, { idleMs: 0, foreground: true });
    const serverSocket = env.io.sockets.sockets.get(mobile!.id!);
    assert.ok(serverSocket);
    const received = new Promise<void>((resolve) => {
      serverSocket.once(SocketEventType.CLIENT_ACTIVE, () => serverSocket.once(SocketEventType.CLIENT_ACTIVE, resolve));
    });
    mobile!.emit(SocketEventType.CLIENT_ACTIVE, { idleMs: 0, foreground: true });
    mobile!.emit(SocketEventType.CLIENT_ACTIVE, { idleMs: 0, foreground: false });
    await received;
    await waitForSocketHandlers();
    assert.equal((await readStatus()).mobilePlatform, "android");
  });

  it("preserves chosen availability through mobile activity and restores its badge when online", async () => {
    const [user] = env.users;
    assert.equal((await connectMobile("android")).mobilePlatform, "android");
    for (const activeStatus of ["idle", "busy", "dnd", "offline"]) {
      await apiFetch(env.baseUrl, "/user/status", { method: "PUT", token: user.token, body: { activeStatus } });
      await reportActivity(mobile!, { idleMs: 0, foreground: true });
      await reportActivity(mobile!, { idleMs: 0, foreground: false });
      const status = await readStatus();
      assert.equal(status.activeStatus, activeStatus);
      assert.equal(status.mobilePlatform, null);
      await apiFetch(env.baseUrl, "/user/status", {
        method: "PUT",
        token: user.token,
        body: { activeStatus: "online" },
      });
      assert.equal((await readStatus()).mobilePlatform, "android");
    }
  });

  it("keeps connected mobile availability after the status cache expires", async () => {
    const [user] = env.users;
    await connectMobile("ios");
    await redisStorage.userLive.removeUserLive(user.id);
    const status = await readStatus();
    assert.equal(status.activeStatus, "online");
    assert.equal(status.mobilePlatform, "ios");
  });

  it("retains the latest desktop after it disconnects until the phone reports fresh activity", async () => {
    const [user, observer] = env.users;
    await connectMobile("android");
    let changed = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.activeStatus === "online" && event.mobilePlatform === null,
    );
    await reportActivity(user.socket, { idleMs: 0, foreground: true });
    await changed;
    await disconnect(user.socket);
    await redisStorage.userLive.removeUserLive(user.id);
    assert.equal((await readStatus()).mobilePlatform, null);
    changed = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.activeStatus === "online" && event.mobilePlatform === "android",
    );
    await reportActivity(mobile!, { idleMs: 0, foreground: true });
    await changed;
    changed = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.activeStatus === "offline",
    );
    await disconnect(mobile!);
    assert.equal((await changed).mobilePlatform, null);
    await redisStorage.userLive.removeUserLive(user.id);
    assert.equal((await readStatus()).activeStatus, "offline");
    await reconnectDesktop();
    assert.equal((await readStatus()).mobilePlatform, null);
  });

  it("hides device metadata in masked status APIs and friendship acceptance events", async () => {
    const [user, observer] = env.users;
    await connectMobile("ios");
    await apiFetch(env.baseUrl, `/peer/${observer.id}`, {
      method: "PATCH",
      token: user.token,
      body: { maskedStatus: "online" },
    });
    assert.equal((await readStatus()).mobilePlatform, null);
    // this test makes the friendship through the API, to see what accepting it sends
    await database.Friendship.destroy({ where: {} });
    const request = await apiFetch(env.baseUrl, "/friends/request", {
      method: "POST",
      token: user.token,
      body: { recipientGuid: observer.guid },
    });
    assert.equal(request.res.status, 200, JSON.stringify(request.json));
    const accepted = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.FRIEND_ACCEPT,
      (event) => event.friend.id === user.id,
    );
    const status = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id,
    );
    await apiFetch(env.baseUrl, `/friends/${request.json.friendship.id}/accept`, {
      method: "PATCH",
      token: observer.token,
    });
    assert.equal((await accepted).friend.mobilePlatform, null);
    assert.equal((await status).mobilePlatform, null);
    const friends = await apiFetch(env.baseUrl, "/friends", { token: observer.token });
    assert.ok(!JSON.stringify(friends.json).includes('"mobilePlatform":"ios"'));
  });

  it("federates availability and the active device through mobile, desktop, manual status and final disconnect", async () => {
    const [user, observer] = env.users;
    enableFederation();
    const remote = await new FakeInstance("device-observer.example").register();
    const { delivered } = captureFederation();
    const remoteUserId = (await FederationShadows.upsertUser(remote.row, remote.user("observer")))!;
    await ServerMemberService.addMember(env.createdServer.server.id, remoteUserId);
    await database.Friendship.create({
      initiatorId: user.id,
      recipientId: remoteUserId,
      status: FriendshipStatus.ACCEPTED,
    });
    const latest = () =>
      delivered.filter((item) => item.activity.type === "user.presence.updated").at(-1)!.activity.payload as any;

    await connectMobile("ios");
    await waitForSocketHandlers();
    assert.equal(latest().activeStatus, "online");
    assert.equal(latest().mobilePlatform, "ios");
    await reportActivity(mobile!, { idleMs: 0, foreground: false });
    assert.equal(latest().mobilePlatform, "ios");
    await disconnect(mobile!);
    await redisStorage.userLive.removeUserLive(user.id);
    await reportActivity(user.socket, { idleMs: 300_000, foreground: true });
    assert.equal((await readStatus()).mobilePlatform, "ios");
    assert.equal(latest().mobilePlatform, "ios");
    await connectMobile("ios");
    await waitForSocketHandlers();
    let changed = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.mobilePlatform === null,
    );
    await reportActivity(user.socket, { idleMs: 0, foreground: true });
    await changed;
    assert.equal(latest().mobilePlatform, null);

    for (const activeStatus of ["dnd", "offline", "online"]) {
      await apiFetch(env.baseUrl, "/user/status", { method: "PUT", token: user.token, body: { activeStatus } });
      assert.equal(latest().activeStatus, activeStatus);
      assert.equal(latest().mobilePlatform, null);
    }
    await disconnect(user.socket);
    assert.equal(latest().mobilePlatform, null);
    assert.equal((await readStatus()).mobilePlatform, null);
    changed = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.mobilePlatform === "ios",
    );
    await reportActivity(mobile!, { idleMs: 0, foreground: true });
    await changed;
    assert.equal(latest().mobilePlatform, "ios");
    changed = waitForEventWithPredicate(
      observer.socket,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.activeStatus === "offline",
    );
    await disconnect(mobile!);
    await changed;
    assert.equal(latest().activeStatus, "offline");
    assert.equal(latest().mobilePlatform, null);
  });

  it("captures foreground false immediately on connection", async () => {
    const user = env.users[0];
    mobile = ioClient(env.socketUrl, {
      path: "/api/socket.io",
      autoConnect: false,
      reconnection: false,
      auth: { token: user.token, mobilePlatform: "android" },
    });
    mobile.on("connect", () => mobile!.emit(SocketEventType.CLIENT_ACTIVE, { idleMs: 0, foreground: false }));
    const ready = waitForEventWithPredicate(
      mobile,
      SocketEventType.USER_STATUS,
      (event) => event.userId === user.id && event.mobilePlatform === null,
    );
    mobile.connect();
    await ready;
    assert.equal((await readStatus()).mobilePlatform, null);
  });
});
