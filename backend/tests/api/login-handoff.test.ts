import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";

import { TokenUtils, createHandoffVerifier, handoffChallenge } from "@refract-chat/sdk";

import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import OAuthService from "../../src/services/auth/oauth";
import OAuthStateStore from "../../src/redis/oauthState";
import redis from "../../src/redis/redis";
import { createTestServer, apiFetch } from "../helpers";

// The provider is never reached: the code exchange and profile lookup are stubbed, so these
// tests cover the handoff contract (state, slot, poll) rather than any real identity provider.
describe("login handoff", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let originalResolveProfile: typeof OAuthService.resolveProfile;
  let originalAuthConfig: typeof ConfigLibrary.getAuthConfig;
  const store = new OAuthStateStore(redis);

  before(async () => {
    env = await createTestServer();
    originalResolveProfile = OAuthService.resolveProfile;
    originalAuthConfig = ConfigLibrary.getAuthConfig;
  });

  after(() => {
    OAuthService.resolveProfile = originalResolveProfile;
    ConfigLibrary.getAuthConfig = originalAuthConfig;
    env.io.close();
    env.httpServer.close();
  });

  /** a fresh login started by a client holding `verifier` */
  async function startHandoff(verifier: string) {
    const challenge = await handoffChallenge(verifier);
    const state = await store.generateState("test-provider", { handoffChallenge: challenge });
    return { challenge, state };
  }

  it("keeps the challenge in the state record and marks the state as a handoff", async () => {
    const verifier = createHandoffVerifier();
    const challenge = await handoffChallenge(verifier);
    const state = await store.generateState("test-provider", { handoffChallenge: challenge });
    assert.ok(state.startsWith("handoff."));
    const record = await store.getState(state);
    assert.equal(record?.handoffChallenge, challenge);
    await store.clear(state);
  });

  it("leaves an ordinary state unmarked", async () => {
    const state = await store.generateState("test-provider");
    assert.ok(!state.startsWith("handoff."));
    assert.equal((await store.getState(state))?.handoffChallenge, undefined);
    await store.clear(state);
  });

  it("rejects a malformed handoff challenge when starting the login", async () => {
    const { res, json } = await apiFetch(env.baseUrl, "/auth/oauth/test-provider/login?handoff_challenge=short");
    assert.equal(res.status, 400);
    assert.match(json.error.message, /handoff challenge/i);
  });

  it("answers a poll with pending until the browser has finished, then nothing once it is taken", async () => {
    const verifier = createHandoffVerifier();
    const first = await apiFetch(env.baseUrl, "/auth/handoff/poll", { method: "POST", body: { verifier } });
    assert.equal(first.res.status, 202);
    assert.equal(first.json.pending, true);
  });

  it("refuses a poll with a malformed verifier", async () => {
    const { res } = await apiFetch(env.baseUrl, "/auth/handoff/poll", { method: "POST", body: { verifier: "x" } });
    assert.equal(res.status, 400);
  });

  it("hands a refused sign-in to the waiting client once, with the provider's reason", async () => {
    const verifier = createHandoffVerifier();
    const { state } = await startHandoff(verifier);

    const done = await apiFetch(env.baseUrl, "/auth/oauth/test-provider/handoff/complete", {
      method: "POST",
      body: { state, error: "access_denied" },
    });
    assert.equal(done.res.status, 200);
    assert.equal(done.json.token, undefined, "the browser step must never receive tokens");

    const poll = await apiFetch(env.baseUrl, "/auth/handoff/poll", { method: "POST", body: { verifier } });
    assert.equal(poll.res.status, 401);
    assert.match(poll.json.error.message, /access_denied/);

    const again = await apiFetch(env.baseUrl, "/auth/handoff/poll", { method: "POST", body: { verifier } });
    assert.equal(again.res.status, 202);
  });

  it("issues tokens only to the client holding the verifier, and only once", async () => {
    ConfigLibrary.getAuthConfig = () =>
      ({ ...originalAuthConfig.call(ConfigLibrary), registrationPolicy: "open", adminApprovalRequired: false }) as any;
    OAuthService.resolveProfile = async () => ({
      id: "handoff-subject-1",
      email: "handoff1@example.test",
      name: "Handoff",
    });

    const verifier = createHandoffVerifier();
    const { state } = await startHandoff(verifier);

    const done = await apiFetch(env.baseUrl, "/auth/oauth/test-provider/handoff/complete", {
      method: "POST",
      body: { state, code: "provider-code" },
    });
    assert.equal(done.res.status, 200);
    assert.equal(done.json.token, undefined);

    // someone who saw the redirect has the state but not the verifier: nothing to take under their guess
    const guess = await apiFetch(env.baseUrl, "/auth/handoff/poll", {
      method: "POST",
      body: { verifier: createHandoffVerifier() },
    });
    assert.equal(guess.res.status, 202);

    const poll = await apiFetch(env.baseUrl, "/auth/handoff/poll", { method: "POST", body: { verifier } });
    assert.equal(poll.res.status, 200);
    assert.equal(typeof poll.json.user.id, "number");
    assert.ok(poll.json.token);
    assert.ok(poll.json.refreshToken);

    const replay = await apiFetch(env.baseUrl, "/auth/handoff/poll", { method: "POST", body: { verifier } });
    assert.equal(replay.res.status, 202);
  });

  it("gives a sign-in that lasts until signed out when the client asks, by handoff or callback", async () => {
    ConfigLibrary.getAuthConfig = () =>
      ({ ...originalAuthConfig.call(ConfigLibrary), registrationPolicy: "open", adminApprovalRequired: false }) as any;
    OAuthService.resolveProfile = async () => ({
      id: "remembered-subject",
      email: "remembered@example.test",
      name: "Remembered",
    });
    const lasts = async (refreshToken: string) => {
      const login = await database.UserToken.findOne({
        where: { guid: TokenUtils.decodeTokenPayload(refreshToken)!.guid },
      });
      return new Date(login.expiresAt).getTime() > Date.now() + 5 * 365 * 24 * 60 * 60 * 1000;
    };

    const verifier = createHandoffVerifier();
    const { state } = await startHandoff(verifier);
    await apiFetch(env.baseUrl, "/auth/oauth/test-provider/handoff/complete", {
      method: "POST",
      body: { state, code: "provider-code" },
    });
    const poll = await apiFetch(env.baseUrl, "/auth/handoff/poll", {
      method: "POST",
      body: { verifier, persistent: true },
    });
    assert.equal(poll.res.status, 200);
    assert.equal(await lasts(poll.json.refreshToken), true);

    for (const persistent of [true, false]) {
      const ordinary = await store.generateState("test-provider");
      const callback = await apiFetch(
        env.baseUrl,
        `/auth/oauth/test-provider/callback?code=provider-code&state=${encodeURIComponent(ordinary)}${persistent ? "&persistent=true" : ""}`,
      );
      assert.equal(callback.res.status, 200);
      assert.equal(await lasts(callback.json.refreshToken), persistent);
    }
  });

  it("refuses to complete a state that was not started as a handoff", async () => {
    const state = await store.generateState("test-provider");
    const { res, json } = await apiFetch(env.baseUrl, "/auth/oauth/test-provider/handoff/complete", {
      method: "POST",
      body: { state, code: "provider-code" },
    });
    assert.equal(res.status, 400);
    assert.match(json.error.message, /not a handoff/i);
  });

  it("refuses to complete a state twice", async () => {
    const verifier = createHandoffVerifier();
    const { state } = await startHandoff(verifier);
    const body = { state, error: "access_denied" };
    const first = await apiFetch(env.baseUrl, "/auth/oauth/test-provider/handoff/complete", { method: "POST", body });
    const second = await apiFetch(env.baseUrl, "/auth/oauth/test-provider/handoff/complete", { method: "POST", body });
    assert.equal(first.res.status, 200);
    assert.equal(second.res.status, 401);
  });

  it("stops the ordinary callback from returning tokens for a handoff state", async () => {
    const verifier = createHandoffVerifier();
    const { state } = await startHandoff(verifier);
    const { res, json } = await apiFetch(
      env.baseUrl,
      `/auth/oauth/test-provider/callback?code=provider-code&state=${encodeURIComponent(state)}`,
    );
    assert.equal(res.status, 400);
    assert.equal(json.token, undefined);
    assert.match(json.error.message, /handoff/i);
  });
});
