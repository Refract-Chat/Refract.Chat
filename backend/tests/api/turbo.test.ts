import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { SocketEventType } from "@refract-chat/sdk";

import { apiFetch, createTestServer, createTestUser } from "../helpers";
import database from "../../models";
import redisStorage from "../../src/redis/redis";

type TestUser = { id: number; guid: string; username: string; token: string };

describe("Turbo Pro Max", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let socketUrl: string;
  let alice: TestUser;
  let bob: TestUser;

  const unlock = (user: TestUser, body: unknown = {}) =>
    apiFetch(baseUrl, "/user/turbo", { method: "POST", token: user.token, body });
  const disable = (user: TestUser, body?: unknown) =>
    apiFetch(baseUrl, "/user/turbo", { method: "DELETE", token: user.token, body });

  before(async () => {
    ({ httpServer, baseUrl, socketUrl } = await createTestServer());
  });

  after(() => httpServer.close());

  beforeEach(async () => {
    alice = await createTestUser("turbo-alice@test.com");
    bob = await createTestUser("turbo-bob@test.com");
  });

  it("persists the public badge and PURE GOLD while keeping unrelated preferences", async () => {
    await database.User.update(
      {
        searchVisibility: "everyone",
        preferences: JSON.stringify({
          spellcheck: false,
          colorTheme: "midnight",
          colorCss: ":root { --primary: red }",
        }),
      },
      { where: { id: alice.id } },
    );
    const { res, json } = await unlock(alice);
    assert.equal(res.status, 200);
    assert.equal(json.user.turbo, true);
    assert.equal(json.user.preferences.colorTheme, "pure-gold");
    assert.equal(json.user.preferences.colorCss, "");
    assert.equal(json.user.preferences.spellcheck, false);

    const stored = await database.User.findByPk(alice.id);
    assert.equal(stored.turbo, true);
    assert.deepEqual(JSON.parse(stored.preferences), json.user.preferences);
    const own = await apiFetch(baseUrl, "/user", { token: alice.token });
    assert.equal(own.json.user.turbo, true);
    assert.equal(own.json.user.preferences.colorTheme, "pure-gold");
    const profile = await apiFetch(baseUrl, `/user/${alice.guid}/profile`, { token: bob.token });
    assert.equal(profile.json.profile.user.turbo, true);
    assert.equal(profile.json.profile.user.preferences, undefined);
    const search = await apiFetch(baseUrl, `/user/search?q=${alice.username}`, { token: bob.token });
    assert.equal(search.json.users[0].turbo, true);
    assert.equal((await database.User.findByPk(bob.id)).turbo, false);
  });

  it("is idempotent and respects a theme chosen after unlocking", async () => {
    await unlock(alice);
    await database.User.update(
      { preferences: JSON.stringify({ colorTheme: "seaweed", colorCss: "", spellcheck: true }) },
      { where: { id: alice.id } },
    );
    const { res, json } = await unlock(alice);
    assert.equal(res.status, 200);
    assert.equal(json.user.turbo, true);
    assert.equal(json.user.preferences.colorTheme, "seaweed");
    assert.equal(json.user.preferences.spellcheck, true);
  });

  it("accepts no payment details, justification, or target user", async () => {
    for (const body of [{ card: "00000" }, { justification: "Please" }, { userId: bob.id }, []]) {
      const { res } = await unlock(alice, body);
      assert.equal(res.status, 400);
    }
    assert.equal((await database.User.findByPk(alice.id)).turbo, false);
    assert.equal((await database.User.findByPk(bob.id)).turbo, false);
  });

  it("requires an authenticated account", async () => {
    const { res } = await apiFetch(baseUrl, "/user/turbo", { method: "POST", body: {} });
    assert.equal(res.status, 401);
  });

  it("disables only the signed-in user's status and preserves appearance preferences", async () => {
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: alice.id } });
    await unlock(alice);
    await unlock(bob);
    const preferences = { colorTheme: "seaweed", colorCss: ":root { --primary: red }", spellcheck: false };
    await database.User.update({ preferences: JSON.stringify(preferences) }, { where: { id: alice.id } });

    const { res, json } = await disable(alice);
    assert.equal(res.status, 200);
    assert.equal(json.user.turbo, false);
    assert.deepEqual(json.user.preferences, preferences);
    const stored = await database.User.findByPk(alice.id);
    assert.equal(stored.turbo, false);
    assert.deepEqual(JSON.parse(stored.preferences), preferences);
    assert.equal((await redisStorage.userLive.getUserLive(alice.id))?.turbo, false);
    assert.equal((await database.User.findByPk(bob.id)).turbo, true);

    const own = await apiFetch(baseUrl, "/user", { token: alice.token });
    assert.equal(own.json.user.turbo, false);
    const profile = await apiFetch(baseUrl, `/user/${alice.guid}/profile`, { token: bob.token });
    assert.equal(profile.json.profile.user.turbo, false);
    const search = await apiFetch(baseUrl, `/user/search?q=${alice.username}`, { token: bob.token });
    assert.equal(search.json.users[0].turbo, false);
  });

  it("can disable repeatedly and unlock again", async () => {
    await unlock(alice);
    await disable(alice);
    const disabled = await disable(alice);
    assert.equal(disabled.res.status, 200);
    assert.equal(disabled.json.user.turbo, false);
    assert.equal(disabled.json.user.preferences.colorTheme, "pure-gold");

    const unlocked = await unlock(alice);
    assert.equal(unlocked.res.status, 200);
    assert.equal(unlocked.json.user.turbo, true);
    assert.equal(unlocked.json.user.preferences.colorTheme, "pure-gold");
  });

  it("requires authentication and accepts no target user when disabling", async () => {
    await unlock(alice);
    await unlock(bob);
    const anonymous = await apiFetch(baseUrl, "/user/turbo", { method: "DELETE" });
    assert.equal(anonymous.res.status, 401);
    for (const body of [{ userId: bob.id }, { turbo: false }, []]) {
      assert.equal((await disable(alice, body)).res.status, 400);
    }
    assert.equal((await database.User.findByPk(alice.id)).turbo, true);
    assert.equal((await database.User.findByPk(bob.id)).turbo, true);
  });

  it("broadcasts disabled status to the account and friends without sharing preferences", async () => {
    await unlock(alice);
    await database.Friendship.create({ initiatorId: alice.id, recipientId: bob.id, status: "ACCEPTED" });
    const ownSocket: ClientSocket = ioClient(socketUrl, { path: "/api/socket.io", auth: { token: alice.token } });
    const friendSocket: ClientSocket = ioClient(socketUrl, { path: "/api/socket.io", auth: { token: bob.token } });
    try {
      await Promise.all(
        [ownSocket, friendSocket].map(
          (socket) =>
            new Promise<void>((resolve, reject) => {
              socket.once("connect", resolve);
              socket.once("connect_error", reject);
            }),
        ),
      );
      const ownUpdate = new Promise<any>((resolve) => ownSocket.once(SocketEventType.USER_UPDATE, resolve));
      const friendUpdate = new Promise<any>((resolve) =>
        friendSocket.once(SocketEventType.USER_PROFILE_UPDATED, resolve),
      );
      await disable(alice);
      const [ownEvent, friendEvent] = await Promise.all([ownUpdate, friendUpdate]);
      assert.equal(ownEvent.user.id, alice.id);
      assert.equal(ownEvent.user.turbo, false);
      assert.equal(friendEvent.userId, alice.id);
      assert.equal(friendEvent.user.turbo, false);
      assert.equal(friendEvent.user.preferences, undefined);
    } finally {
      ownSocket.disconnect();
      friendSocket.disconnect();
    }
  });

  it("broadcasts the badge to a friend without disclosing preferences", async () => {
    await database.Friendship.create({ initiatorId: alice.id, recipientId: bob.id, status: "ACCEPTED" });
    const socket: ClientSocket = ioClient(socketUrl, { path: "/api/socket.io", auth: { token: bob.token } });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
      });
      const received = new Promise<any>((resolve) => socket.once(SocketEventType.USER_PROFILE_UPDATED, resolve));
      await unlock(alice);
      const event = await received;
      assert.equal(event.userId, alice.id);
      assert.equal(event.user.turbo, true);
      assert.equal(event.user.preferences, undefined);
    } finally {
      socket.disconnect();
    }
  });
});
