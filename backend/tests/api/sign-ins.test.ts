import assert from "node:assert/strict";
import type http from "node:http";
import { after, before, beforeEach, describe, it } from "mocha";
import { ClientKind, TokenUtils } from "@refract-chat/sdk";

import database from "../../models";
import { apiFetch, createTestLogin, createTestServer, createTestUser } from "../helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("sign-ins", () => {
  let httpServer: http.Server;
  let baseUrl: string;

  const login = async (persistent?: boolean) => {
    const { res, json } = await apiFetch(baseUrl, "/auth/email/login", {
      method: "POST",
      body: { email: "sign-in@test.com", password: "password", ...(persistent ? { persistent } : {}) },
    });
    assert.equal(res.status, 200);
    return json as { token: string; refreshToken: string };
  };
  const guidOf = (refreshToken: string) => TokenUtils.decodeTokenPayload(refreshToken)!.guid;
  const expiryOf = async (token: string) =>
    new Date((await database.UserToken.findOne({ where: { guid: guidOf(token) } })).expiresAt).getTime() - Date.now();
  const refresh = (refreshToken: string) =>
    apiFetch(baseUrl, "/auth/email/refresh", { method: "POST", body: { refreshToken } });

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());
  beforeEach(async () => {
    await createTestUser("sign-in@test.com");
  });

  it("lasts until signed out when the app asks for it, and a week unused otherwise", async () => {
    assert.ok((await expiryOf((await login(true)).refreshToken)) > 5 * 365 * DAY_MS);
    const ordinary = await expiryOf((await login()).refreshToken);
    assert.ok(ordinary > 6 * DAY_MS && ordinary < 8 * DAY_MS);

    // registering signs in too, and asks the same way
    const registered = await apiFetch(baseUrl, "/auth/email/register", {
      method: "POST",
      body: { email: "registered-sign-in@test.com", password: "password", persistent: true },
    });
    assert.equal(registered.res.status, 200);
    assert.ok((await expiryOf(registered.json.refreshToken)) > 5 * 365 * DAY_MS);
  });

  describe("refresh token rotation", () => {
    it("replaces the refresh token at each refresh, keeping the sign-in", async () => {
      const first = await login();
      const renewed = await refresh(first.refreshToken);
      assert.equal(renewed.res.status, 200);
      const second = renewed.json.refreshToken as string;
      assert.ok(second && second !== first.refreshToken);
      assert.equal(guidOf(second), guidOf(first.refreshToken));
      assert.equal(TokenUtils.decodeTokenPayload(renewed.json.token)!.sid, guidOf(first.refreshToken));
      const again = await refresh(second);
      assert.equal(again.res.status, 200);
      assert.notEqual(again.json.refreshToken, second);
    });

    it("answers a retry with the replaced token with the same new one, for a few minutes", async () => {
      const { refreshToken } = await login();
      const first = await refresh(refreshToken);
      const retry = await refresh(refreshToken);
      assert.equal(retry.res.status, 200);
      assert.equal(retry.json.refreshToken, first.json.refreshToken);
      assert.equal((await apiFetch(baseUrl, "/user", { token: retry.json.token })).res.status, 200);
      assert.equal((await refresh(first.json.refreshToken)).res.status, 200);
    });

    it("ends the sign-in when a replaced token is used after that, signing out the other copy too", async () => {
      const { refreshToken } = await login();
      const renewed = await refresh(refreshToken);
      await database.UserToken.update(
        { rotatedAt: new Date(Date.now() - 10 * 60 * 1000) },
        { where: { guid: guidOf(refreshToken) } },
      );
      const reused = await refresh(refreshToken);
      assert.equal(reused.res.status, 401);
      assert.equal(reused.json.error.code, "invalid_refresh_token");
      assert.equal((await apiFetch(baseUrl, "/user", { token: renewed.json.token })).res.status, 401);
      assert.equal((await refresh(renewed.json.refreshToken)).res.status, 401);
    });

    it("ends the sign-in when a token older than the one last replaced is used", async () => {
      const { refreshToken } = await login();
      const second = (await refresh(refreshToken)).json.refreshToken;
      const third = (await refresh(second)).json.refreshToken;
      assert.equal((await refresh(refreshToken)).res.status, 401);
      assert.equal((await refresh(third)).res.status, 401);
    });
  });

  it("keeps refreshed sessions in their sign-in, so signing out ends them too", async () => {
    const { token, refreshToken } = await login(true);
    const loginGuid = TokenUtils.decodeTokenPayload(refreshToken)!.guid;
    assert.equal(TokenUtils.decodeTokenPayload(token)!.sid, loginGuid);
    const refreshed = await apiFetch(baseUrl, "/auth/email/refresh", { method: "POST", body: { refreshToken } });
    assert.equal(refreshed.res.status, 200);
    assert.equal(TokenUtils.decodeTokenPayload(refreshed.json.token)!.sid, loginGuid);

    const other = await login(true);
    const logout = await apiFetch(baseUrl, "/auth/logout", { method: "POST", body: { refreshToken } });
    assert.equal(logout.res.status, 200);
    for (const ended of [token, refreshed.json.token])
      assert.equal((await apiFetch(baseUrl, "/user", { token: ended })).res.status, 401);
    // the sign-out used the refresh token the refresh replaced, and still ended the sign-in
    assert.equal((await refresh(refreshed.json.refreshToken)).res.status, 401);
    // another sign-in of the same account is untouched
    assert.equal((await apiFetch(baseUrl, "/user", { token: other.token })).res.status, 200);
  });

  describe("the account's sign-in list", () => {
    const listed = async (token: string) => {
      const { res, json } = await apiFetch(baseUrl, "/auth/sign-ins", { token });
      assert.equal(res.status, 200);
      return json.signIns as any[];
    };
    it("lists live sign-ins newest first, with what each recorded, and marks the one making the request", async () => {
      await apiFetch(baseUrl, "/auth/email/login", {
        method: "POST",
        headers: { "User-Agent": "OlderBrowser/1.0" },
        body: { email: "sign-in@test.com", password: "password" },
      });
      const newer = await apiFetch(baseUrl, "/auth/email/login", {
        method: "POST",
        headers: { "User-Agent": "NewerApp/2.0", "X-Refract-Client": ClientKind.MOBILE },
        body: { email: "sign-in@test.com", password: "password", persistent: true },
      });

      const signIns = await listed(newer.json.token);
      assert.equal(signIns.length, 2);
      const [first, second] = signIns;
      assert.equal(first.id, guidOf(newer.json.refreshToken));
      assert.equal(first.current, true);
      assert.equal(first.userAgent, "NewerApp/2.0");
      assert.equal(first.clientKind, ClientKind.MOBILE);
      assert.equal(first.persistent, true);
      // listing used this sign-in's session, from here; the older one hasn't been used since
      assert.ok(first.lastIp);
      assert.equal(second.current, false);
      assert.equal(second.userAgent, "OlderBrowser/1.0");
      assert.equal(second.lastIp, null);
      // the list never carries the sign-in's tokens
      assert.equal("refreshToken" in first, false);
      assert.equal("tokenHash" in first, false);
    });

    it("leaves out sign-ins that have expired", async () => {
      const expired = await login();
      await database.UserToken.update(
        { expiresAt: new Date(Date.now() - 1000) },
        { where: { guid: guidOf(expired.refreshToken) } },
      );
      const current = await login();
      const signIns = await listed(current.token);
      assert.deepEqual(
        signIns.map((signIn) => signIn.id),
        [guidOf(current.refreshToken)],
      );
    });

    it("ends another sign-in by id with its sessions, and leaves this one working", async () => {
      const current = await login();
      const other = await login();
      const revoked = await apiFetch(baseUrl, `/auth/sign-ins/${encodeURIComponent(guidOf(other.refreshToken))}`, {
        method: "DELETE",
        token: current.token,
      });
      assert.equal(revoked.res.status, 200);
      assert.equal((await apiFetch(baseUrl, "/user", { token: other.token })).res.status, 401);
      assert.equal((await apiFetch(baseUrl, "/user", { token: current.token })).res.status, 200);
      assert.equal((await listed(current.token)).length, 1);
    });

    it("refuses to end this sign-in by id, and cannot end a sign-in of another account", async () => {
      const mine = await login();
      const self = await apiFetch(baseUrl, `/auth/sign-ins/${encodeURIComponent(guidOf(mine.refreshToken))}`, {
        method: "DELETE",
        token: mine.token,
      });
      assert.equal(self.res.status, 400);

      const stranger = await createTestUser("stranger-sign-in@test.com");
      const theirs = await createTestLogin(stranger.id);
      const attempt = await apiFetch(baseUrl, `/auth/sign-ins/${encodeURIComponent(guidOf(theirs.refreshToken))}`, {
        method: "DELETE",
        token: mine.token,
      });
      assert.equal(attempt.res.status, 404);
      assert.equal(attempt.json.error.code, "sign_in_not_found");
      assert.equal((await apiFetch(baseUrl, "/user", { token: theirs.token })).res.status, 200);
    });

    it("ends every other sign-in in one request, keeps this device, and reports how many ended", async () => {
      const current = await login();
      const a = await login();
      const b = await login();

      const revoked = await apiFetch(baseUrl, "/auth/sign-ins", { method: "DELETE", token: current.token });
      assert.equal(revoked.res.status, 200);
      assert.equal(revoked.json.revoked, 2);
      assert.equal((await apiFetch(baseUrl, "/user", { token: a.token })).res.status, 401);
      assert.equal((await apiFetch(baseUrl, "/user", { token: b.token })).res.status, 401);
      assert.equal((await apiFetch(baseUrl, "/user", { token: current.token })).res.status, 200);
      assert.equal((await listed(current.token)).length, 1);
    });

    it("works from a legacy session that predates sign-in records, and ends every sign-in from it", async () => {
      const legacyUser = await createTestUser("legacy-sign-in@test.com");
      const a = await createTestLogin(legacyUser.id);
      const b = await createTestLogin(legacyUser.id);

      const revoked = await apiFetch(baseUrl, "/auth/sign-ins", { method: "DELETE", token: legacyUser.token });
      assert.equal(revoked.json.revoked, 2);
      assert.equal((await apiFetch(baseUrl, "/user", { token: a.token })).res.status, 401);
      assert.equal((await apiFetch(baseUrl, "/user", { token: b.token })).res.status, 401);
      assert.equal((await apiFetch(baseUrl, "/user", { token: legacyUser.token })).res.status, 200);
    });
  });
});
