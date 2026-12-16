import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";

import { createHandoffVerifier, handoffChallenge } from "@refract-chat/sdk";

import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import OAuthService from "../../src/services/auth/oauth";
import OAuthStateStore from "../../src/redis/oauthState";
import redis from "../../src/redis/redis";
import UserService from "../../src/services/user";
import { apiFetch, createTestLogin, createTestServer, createTestUser, generateTestToken } from "../helpers";

// Providers the instance offers in these tests. "retired-provider" is configured on an account but no longer enabled.
const OFFERED = new Set(["test-provider", "other-provider"]);

describe("sign-in methods", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  const store = new OAuthStateStore(redis);

  const originals = {
    getAuthMethod: ConfigLibrary.getAuthMethod,
    getProviderConfig: OAuthService.getProviderConfig,
    getAuthorizationUrl: OAuthService.getAuthorizationUrl,
    resolveProfile: OAuthService.resolveProfile,
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());

    const original = originals.getAuthMethod.bind(ConfigLibrary);
    (ConfigLibrary as any).getAuthMethod = (key: string) =>
      OFFERED.has(key) ? { methodKey: key, enabled: true } : original(key);

    // the provider is never reached: the code is the provider's id for the person signing in
    OAuthService.getProviderConfig = ((provider: string) => {
      if (!OFFERED.has(provider)) throw new Error(`OAuth provider '${provider}' is not enabled`);
      return { methodKey: provider, enabled: true } as any;
    }) as typeof OAuthService.getProviderConfig;
    OAuthService.getAuthorizationUrl = (provider: string, state: string) =>
      `https://provider.example.test/authorize?provider=${provider}&state=${encodeURIComponent(state)}`;
    OAuthService.resolveProfile = (async (_provider: string, code: string) => ({
      id: code,
      email: `${code}@provider.example.test`,
      name: code,
    })) as typeof OAuthService.resolveProfile;
  });

  after(() => {
    (ConfigLibrary as any).getAuthMethod = originals.getAuthMethod;
    OAuthService.getProviderConfig = originals.getProviderConfig;
    OAuthService.getAuthorizationUrl = originals.getAuthorizationUrl;
    OAuthService.resolveProfile = originals.resolveProfile;
    httpServer.close();
  });

  const post = (path: string, body: unknown, token?: string) =>
    apiFetch(baseUrl, path, { method: "POST", body, token });
  const remove = (id: number, currentPassword?: string, token?: string) =>
    post(`/auth/methods/${id}/remove`, currentPassword === undefined ? {} : { currentPassword }, token);

  // an account signed in by a provider, optionally with an email sign-in alongside
  const addProvider = async (userId: number, provider: string, identity: string) =>
    database.UserAuthMethod.create({
      userId,
      method: provider,
      methodIdent: identity,
      methodSecret: null,
      methodData: JSON.stringify({ email: `${identity}@provider.example.test`, name: identity }),
    });

  const providerOnlyAccount = async (email: string, providers: string[]) => {
    const account = await UserService.createLocalUser(email.split("@")[0], { instanceRole: "USER" });
    for (const provider of providers) await addProvider(account.id, provider, `${provider}-${account.id}`);
    return { id: account.id, token: await generateTestToken(account.id) };
  };

  const methodsOf = async (token: string) => {
    const { res, json } = await apiFetch(baseUrl, "/user", { token });
    assert.equal(res.status, 200);
    return json.methods as any[];
  };

  // starts a link as `token` and returns the state the provider would send back
  const startLink = async (token: string, provider: string, currentPassword?: string) => {
    const response = await post(
      `/auth/oauth/${provider}/link`,
      currentPassword === undefined ? {} : { currentPassword },
      token,
    );
    assert.equal(response.res.status, 200, JSON.stringify(response.json));
    return new URL(response.json.authUrl).searchParams.get("state")!;
  };

  it("lets one of two methods go while sign-ins stay active, and refuses the last usable method", async () => {
    const owner = await createTestUser("two-methods@example.test");
    await addProvider(owner.id, "test-provider", "provider-owner");
    const login = await createTestLogin(owner.id);

    const methods = await methodsOf(owner.token);
    const provider = methods.find((method) => method.method === "test-provider");
    const email = methods.find((method) => method.method === "email");
    assert.equal(provider.removable, true);
    assert.equal(provider.label, "provider-owner@provider.example.test");
    assert.equal(email.removable, true);

    const removed = await remove(provider.id, "password", owner.token);
    assert.equal(removed.res.status, 200);
    assert.deepEqual(
      removed.json.methods.map((method: any) => method.method),
      ["email"],
    );
    // removing a method ends no sign-in
    assert.equal((await apiFetch(baseUrl, "/user", { token: login.token })).res.status, 200);
    assert.equal((await apiFetch(baseUrl, "/user", { token: owner.token })).res.status, 200);

    // the email method is now the only one, so it cannot go
    const onlyOne = (await methodsOf(owner.token)).find((method) => method.method === "email");
    assert.equal(onlyOne.removable, false);
    const refused = await remove(onlyOne.id, "password", owner.token);
    assert.equal(refused.res.status, 409);
    assert.equal(refused.json.error.code, "last_auth_method");
  });

  it("needs the current password to remove a method when the account has one, and changes nothing without it", async () => {
    const owner = await createTestUser("needs-password@example.test");
    await addProvider(owner.id, "test-provider", "provider-needs");
    const provider = (await methodsOf(owner.token)).find((method) => method.method === "test-provider");

    const missing = await remove(provider.id, undefined, owner.token);
    assert.equal(missing.res.status, 400);
    const wrong = await remove(provider.id, "not-it", owner.token);
    assert.equal(wrong.res.status, 401);
    assert.equal(wrong.json.error.code, "unauthorized");

    assert.equal(await database.UserAuthMethod.count({ where: { id: provider.id } }), 1);
  });

  it("removes a provider without a password on an account that signs in only with providers, unless it is the last", async () => {
    const account = await providerOnlyAccount("provider-only-remove@example.test", ["test-provider", "other-provider"]);
    const [first] = await methodsOf(account.token);

    const removed = await remove(first.id, undefined, account.token);
    assert.equal(removed.res.status, 200);
    assert.equal(removed.json.methods.length, 1);

    const last = removed.json.methods[0];
    assert.equal(last.removable, false);
    const refused = await remove(last.id, undefined, account.token);
    assert.equal(refused.res.status, 409);
    assert.equal(refused.json.error.code, "last_auth_method");
  });

  it("does not count a provider the instance no longer offers as a way in", async () => {
    const owner = await createTestUser("retired-provider@example.test");
    await addProvider(owner.id, "retired-provider", "retired-owner");
    const methods = await methodsOf(owner.token);
    const email = methods.find((method) => method.method === "email");
    const retired = methods.find((method) => method.method === "retired-provider");

    // the email method is the only usable one, so it cannot go; the retired provider can, as email remains
    assert.equal(email.removable, false);
    assert.equal(retired.removable, true);

    const refused = await remove(email.id, "password", owner.token);
    assert.equal(refused.res.status, 409);
    assert.equal(refused.json.error.code, "last_auth_method");
  });

  it("lets only one of two concurrent removals succeed, so the account keeps a method", async () => {
    const account = await providerOnlyAccount("race-remove@example.test", ["test-provider", "other-provider"]);
    const [one, two] = await methodsOf(account.token);

    const results = await Promise.all([
      remove(one.id, undefined, account.token),
      remove(two.id, undefined, account.token),
    ]);
    assert.deepEqual(results.map((result) => result.res.status).sort(), [200, 409]);
    assert.equal(await database.UserAuthMethod.count({ where: { userId: account.id } }), 1);
  });

  it("refuses to remove a method that is not on the account, without revealing whose it is", async () => {
    const owner = await createTestUser("not-mine-remove@example.test");
    const stranger = await createTestUser("stranger-remove@example.test");
    const strangersEmail = await database.UserAuthMethod.findOne({
      where: { userId: stranger.id, method: "email" },
    });

    const response = await remove(strangersEmail.id, "password", owner.token);
    assert.equal(response.res.status, 404);
    assert.equal(response.json.error.code, "auth_method_not_found");
  });

  it("starts a link only with the current password, and only one per provider", async () => {
    const owner = await createTestUser("link-start@example.test");
    const missing = await post("/auth/oauth/test-provider/link", {}, owner.token);
    assert.equal(missing.res.status, 400);

    await addProvider(owner.id, "test-provider", "already-linked");
    const duplicate = await post("/auth/oauth/test-provider/link", { currentPassword: "password" }, owner.token);
    assert.equal(duplicate.res.status, 409);
    assert.equal(duplicate.json.error.code, "auth_method_already_linked");
  });

  it("completes a link for the account that started it, adds the provider, and signs nobody in", async () => {
    const owner = await createTestUser("linker@example.test");
    const login = await createTestLogin(owner.id);
    const state = await startLink(owner.token, "other-provider", "password");

    const completed = await post(
      "/auth/oauth/other-provider/link/complete",
      { state, code: "linked-identity" },
      owner.token,
    );
    assert.equal(completed.res.status, 200);
    assert.ok(completed.json.methods.some((method: any) => method.method === "other-provider"));
    assert.equal(completed.json.token, undefined);

    // the sign-in that started the link is untouched, and the same state cannot finish twice
    assert.equal((await apiFetch(baseUrl, "/user", { token: login.token })).res.status, 200);
    const again = await post(
      "/auth/oauth/other-provider/link/complete",
      { state, code: "linked-identity" },
      owner.token,
    );
    assert.equal(again.res.status, 400);
  });

  it("refuses to finish a link that another account started", async () => {
    const starter = await createTestUser("starter@example.test");
    const other = await createTestUser("bystander@example.test");
    const state = await startLink(starter.token, "other-provider", "password");

    const attempted = await post("/auth/oauth/other-provider/link/complete", { state, code: "stolen" }, other.token);
    assert.equal(attempted.res.status, 403);
    assert.equal(await database.UserAuthMethod.count({ where: { userId: other.id, method: "other-provider" } }), 0);
  });

  it("refuses a provider identity that already belongs to a different account", async () => {
    const holder = await createTestUser("holder@example.test");
    await addProvider(holder.id, "other-provider", "shared-identity");
    const linker = await createTestUser("wants-shared@example.test");

    const state = await startLink(linker.token, "other-provider", "password");
    const response = await post(
      "/auth/oauth/other-provider/link/complete",
      { state, code: "shared-identity" },
      linker.token,
    );
    assert.equal(response.res.status, 409);
    assert.equal(response.json.error.code, "auth_method_taken");
  });

  it("refuses a login callback for a link state, so the link cannot be used to sign someone in", async () => {
    const owner = await createTestUser("callback-link@example.test");
    const state = await store.generateState("other-provider", { linkUserId: owner.id });
    const response = await apiFetch(
      baseUrl,
      `/auth/oauth/other-provider/callback?code=some-code&state=${encodeURIComponent(state)}`,
    );
    assert.equal(response.res.status, 400);
    assert.equal(response.json.token, undefined);
  });

  it("keeps a desktop link's result out of the sign-in poll, and hands it to the app that started the link", async () => {
    const owner = await createTestUser("desktop-link@example.test");
    const verifier = createHandoffVerifier();
    const challenge = await handoffChallenge(verifier);
    const state = await store.generateState("other-provider", { handoffChallenge: challenge, linkUserId: owner.id });

    // the browser reports the provider's answer
    const reported = await post("/auth/oauth/other-provider/handoff/complete", { state, code: "desktop-identity" });
    assert.equal(reported.res.status, 200);

    // the sign-in poll never sees a link's result, so it cannot mint tokens from one
    const signInPoll = await post("/auth/handoff/poll", { verifier });
    assert.equal(signInPoll.res.status, 202);
    assert.equal(signInPoll.json.pending, true);

    // the signed-in app collects it, once
    const collected = await post("/auth/oauth/other-provider/link/poll", { verifier }, owner.token);
    assert.equal(collected.res.status, 200);
    assert.ok(collected.json.methods.some((method: any) => method.method === "other-provider"));
    assert.equal(collected.json.token, undefined);

    const again = await post("/auth/oauth/other-provider/link/poll", { verifier }, owner.token);
    assert.equal(again.res.status, 202);
  });

  it("gives a desktop link's result only to the account it was started for, even with the verifier", async () => {
    const owner = await createTestUser("desktop-owner@example.test");
    const other = await createTestUser("desktop-other@example.test");
    const verifier = createHandoffVerifier();
    const challenge = await handoffChallenge(verifier);
    const state = await store.generateState("other-provider", { handoffChallenge: challenge, linkUserId: owner.id });
    await post("/auth/oauth/other-provider/handoff/complete", { state, code: "desktop-identity" });

    const refused = await post("/auth/oauth/other-provider/link/poll", { verifier }, other.token);
    assert.equal(refused.res.status, 403);
    assert.equal(await database.UserAuthMethod.count({ where: { userId: other.id, method: "other-provider" } }), 0);
  });

  it("uses a desktop link's state once", async () => {
    const owner = await createTestUser("desktop-once@example.test");
    const challenge = await handoffChallenge(createHandoffVerifier());
    const state = await store.generateState("other-provider", { handoffChallenge: challenge, linkUserId: owner.id });
    assert.equal((await post("/auth/oauth/other-provider/handoff/complete", { state, code: "x" })).res.status, 200);
    const again = await post("/auth/oauth/other-provider/handoff/complete", { state, code: "x" });
    assert.equal(again.res.status, 401);
  });

  it("exposes methods without secrets, provider payloads or block state", async () => {
    const owner = await createTestUser("exposure@example.test");
    await addProvider(owner.id, "test-provider", "exposed");
    const methods = await methodsOf(owner.token);
    for (const method of methods) {
      assert.equal("methodSecret" in method, false);
      assert.equal("methodData" in method, false);
      assert.equal("resetBlockedTill" in method, false);
      assert.equal("userId" in method, false);
    }
  });

  it("the database refuses one identity on two accounts, and two methods of one kind on one account", async () => {
    const first = await createTestUser("unique-one@example.test");
    const second = await createTestUser("unique-two@example.test");
    await addProvider(first.id, "test-provider", "same-identity");

    await assert.rejects(() => addProvider(second.id, "test-provider", "same-identity"), {
      name: "SequelizeUniqueConstraintError",
    });
    await assert.rejects(
      () =>
        database.UserAuthMethod.create({
          userId: first.id,
          method: "email",
          methodIdent: "second-email@example.test",
          methodSecret: "x",
        }),
      { name: "SequelizeUniqueConstraintError" },
    );
  });
});
