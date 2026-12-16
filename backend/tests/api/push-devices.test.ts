import assert from "node:assert/strict";
import type http from "node:http";
import { mock } from "node:test";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { decryptPushPayload, encodePushKey } from "@refract-chat/sdk";
import database from "../../models";
import PushRelayService from "../../src/services/pushRelay";
import TokenService from "../../src/services/token";
import { apiFetch, createTestLogin, createTestServer, createTestUser } from "../helpers";

const KEY = encodePushKey(Uint8Array.from({ length: 32 }, (_, index) => index + 1));

const registration = {
  deviceId: "11111111-1111-4111-8111-111111111111",
  platform: "android",
  applicationId: "chat.refract.app",
  token: "synthetic-fcm-token",
  encryptionKey: KEY,
  name: "Pixel 8",
};

type TestUser = { id: number; token: string; refreshToken: string };

describe("push device registration", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let alice: TestUser;
  let bob: TestUser;
  const register = (user = alice, changes: Record<string, unknown> = {}) =>
    apiFetch(baseUrl, "/notifications/devices", {
      method: "POST",
      token: user.token,
      body: { ...registration, ...changes },
    });
  const list = (user = alice) => apiFetch(baseUrl, "/notifications/devices", { token: user.token });
  const device = (user: TestUser, suffix: string, method = "POST", body?: unknown) =>
    apiFetch(baseUrl, `/notifications/devices/${registration.deviceId}${suffix}`, { method, token: user.token, body });
  const signIn = async (email: string): Promise<TestUser> => {
    const { id } = await createTestUser(email);
    return { id, ...(await createTestLogin(id, { persistent: true })) };
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());
  beforeEach(async () => {
    alice = await signIn("push-alice@test.com");
    bob = await signIn("push-bob@test.com");
  });
  afterEach(() => mock.restoreAll());

  it("requires authentication and links tokens to the authenticated user and sign-in", async () => {
    for (const method of ["GET", "POST", "DELETE"]) {
      const path = method === "DELETE" ? `/notifications/devices/${registration.deviceId}` : "/notifications/devices";
      assert.equal(
        (await apiFetch(baseUrl, path, { method, body: method === "POST" ? registration : undefined })).res.status,
        401,
      );
    }
    const { res, json } = await register(alice, { userId: bob.id });
    assert.equal(res.status, 200);
    assert.equal(json.device.deviceId, registration.deviceId);
    assert.equal(json.device.name, "Pixel 8");
    assert.equal(json.device.enabled, true);
    assert.ok(json.device.updatedAt);
    assert.equal("token" in json.device, false);
    assert.equal("encryptionKey" in json.device, false);
    const row = await database.UserPushDevice.findOne();
    assert.equal(row.userId, alice.id);
    assert.equal(row.token, registration.token);
    assert.equal(row.encryptionKey, KEY);
    assert.equal(
      row.loginGuid,
      (await database.UserToken.findOne({ where: { tokenType: "REFRESH", userId: alice.id } })).guid,
    );
    assert.equal((await list(bob)).json.devices.length, 0);
  });

  it("needs a session that belongs to a sign-in", async () => {
    const bare = await createTestUser("push-bare@test.com");
    const { res, json } = await register({ ...bare, refreshToken: "" });
    assert.equal(res.status, 401);
    assert.equal(json.error.code, "session_login_required");
    assert.equal(await database.UserPushDevice.count(), 0);
  });

  it("refreshes and rotates tokens without duplicating an installation", async () => {
    await register();
    await register();
    const rotated = await register(alice, { token: "rotated-fcm-token" });
    assert.equal(rotated.res.status, 200);
    assert.equal(await database.UserPushDevice.count(), 1);
    assert.equal((await database.UserPushDevice.findOne()).token, "rotated-fcm-token");
    const { json } = await list();
    assert.equal(json.devices.length, 1);
    assert.equal("token" in json.devices[0], false);
    assert.equal("tokenHash" in json.devices[0], false);
  });

  it("supports multiple phones and isolates development and release apps", async () => {
    await register();
    await register(alice, { deviceId: "22222222-2222-4222-8222-222222222222", platform: "ios", token: "abc123" });
    await register(alice, { deviceId: "33333333-3333-4333-8333-333333333333", applicationId: "chat.refract.app.dev" });
    assert.equal((await list()).json.devices.length, 3);
  });

  it("rebinds on account changes and deduplicates a token surviving reinstall", async () => {
    await register();
    await register(bob);
    assert.equal((await list(alice)).json.devices.length, 0);
    assert.equal((await list(bob)).json.devices.length, 1);
    await register(bob, { deviceId: "22222222-2222-4222-8222-222222222222" });
    assert.equal(await database.UserPushDevice.count(), 1);
    assert.equal((await database.UserPushDevice.findOne()).deviceId, "22222222-2222-4222-8222-222222222222");
  });

  it("keeps a device switched off when it registers again, until it changes hands", async () => {
    await register();
    const off = await device(alice, "", "PATCH", { enabled: false });
    assert.equal(off.res.status, 200);
    assert.equal(off.json.device.enabled, false);
    await register();
    assert.equal((await list()).json.devices[0].enabled, false);
    assert.equal((await device(bob, "", "PATCH", { enabled: true })).res.status, 404);
    assert.equal((await device(alice, "", "PATCH", { enabled: "no" })).res.status, 400);
    await register(bob);
    assert.equal((await list(bob)).json.devices[0].enabled, true);
  });

  it("removes only the owner's registration and treats repeated removal as success", async () => {
    await register();
    assert.equal((await device(bob, "", "DELETE")).res.status, 200);
    assert.equal(await database.UserPushDevice.count(), 1);
    assert.equal((await device(alice, "", "DELETE")).res.status, 200);
    assert.equal((await device(alice, "", "DELETE")).res.status, 200);
    assert.equal(await database.UserPushDevice.count(), 0);
  });

  it("rejects malformed input, unsupported platforms, Expo service tokens and bad keys", async () => {
    for (const changes of [
      { deviceId: "" },
      { deviceId: "a".repeat(65) },
      { platform: "web" },
      { platform: "fcm" },
      { token: "" },
      { token: "a".repeat(4097) },
      { token: "token\n" },
      { token: {} },
      { token: "ExpoPushToken[test]" },
      { token: "ExponentPushToken[test]" },
      { applicationId: "" },
      { applicationId: "a".repeat(256) },
      { applicationId: "chat refract" },
      { encryptionKey: undefined },
      { encryptionKey: "short" },
      { encryptionKey: `${KEY.slice(0, 42)}=` },
      { name: "x".repeat(65) },
      { apnsEnvironment: "staging" },
    ]) {
      assert.equal((await register(alice, changes)).res.status, 400, JSON.stringify(changes));
    }
    assert.equal(await database.UserPushDevice.count(), 0);
  });

  it("sends a test push encrypted for the device alone", async () => {
    await register();
    mock.method(PushRelayService, "isConfigured", async () => true);
    const sent: any[] = [];
    mock.method(PushRelayService, "push", async (request: any) => {
      sent.push(request);
      return {
        success: true,
        receiptStored: true,
        receipt: {
          id: "receipt",
          status: "complete",
          createdAt: "",
          completedAt: "",
          acceptedCount: 1,
          failedCount: 0,
          results: [{ deviceId: registration.deviceId, platform: "android", status: "accepted" }],
        },
      };
    });
    const { res, json } = await device(alice, "/test");
    assert.equal(res.status, 200);
    assert.deepEqual([json.accepted, json.failure], [true, null]);
    const [push] = sent[0].pushes;
    assert.equal(push.token, registration.token);
    assert.equal(JSON.stringify(sent[0]).includes("working"), false, "the relay sees ciphertext only");
    const payload = decryptPushPayload(KEY, push.payload);
    assert.equal(payload?.type, "test");
    assert.equal(payload?.userId, alice.id);
    assert.equal((await device(bob, "/test")).res.status, 404);
  });

  it("says when the instance cannot push yet", async () => {
    await register();
    mock.method(PushRelayService, "isConfigured", async () => false);
    const { res, json } = await device(alice, "/test");
    assert.equal(res.status, 503);
    assert.equal(json.error.code, "push_unavailable");
  });

  it("signs a lost phone out: its sign-in, sessions and registration end", async () => {
    await register();
    const login = (await database.UserPushDevice.findOne()).loginGuid;
    assert.equal(await database.UserToken.count({ where: { parentGuid: login } }), 1);
    assert.equal((await device(bob, "/sign-out")).res.status, 404);
    const { res } = await device(alice, "/sign-out");
    assert.equal(res.status, 200);
    assert.equal(await database.UserPushDevice.count(), 0);
    assert.equal(await database.UserToken.count({ where: { guid: login } }), 0);
    assert.equal(await database.UserToken.count({ where: { parentGuid: login } }), 0);
    assert.equal((await list(alice)).res.status, 401);
  });

  it("logging out ends the sign-in and drops its device, and can be repeated", async () => {
    await register();
    const other = await createTestLogin(alice.id, { persistent: true });
    const logout = () =>
      apiFetch(baseUrl, "/auth/logout", { method: "POST", body: { refreshToken: alice.refreshToken } });
    assert.equal((await logout()).res.status, 200);
    assert.equal(await database.UserPushDevice.count(), 0);
    assert.equal((await list(alice)).res.status, 401);
    // another sign-in of the same account carries on
    assert.equal((await list({ ...alice, ...other })).res.status, 200);
    assert.equal((await logout()).res.status, 200);
    assert.equal((await apiFetch(baseUrl, "/auth/logout", { method: "POST", body: {} })).res.status, 400);
  });

  it("drops every device when the account's sign-ins are revoked or it is deleted", async () => {
    await register();
    await register(bob, { deviceId: "22222222-2222-4222-8222-222222222222", token: "bob-fcm-token" });
    const { res } = await apiFetch(baseUrl, "/user", {
      method: "DELETE",
      token: bob.token,
      body: { currentPassword: "password" },
    });
    assert.equal(res.status, 200);
    assert.equal(await database.UserPushDevice.count(), 1);
    await TokenService.revokeSessionsForUser(alice.id);
    assert.equal(await database.UserPushDevice.count(), 0);
  });
});
