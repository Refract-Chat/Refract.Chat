import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import { createTestServer, createTestUser, apiFetch } from "../helpers";
import EmailService from "../../src/services/auth/email";
import TokenService from "../../src/services/token";
import database from "../../models";
import LivekitRoomService from "../../src/services/livekitRoom";
import { generateGuid } from "../../src/lib/utils";

describe("credential recovery security", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });

  it("consumes a reset once under concurrent completion and revokes stolen sessions and refreshes", async () => {
    const user = await createTestUser("recovery@example.test");
    const { token: refreshToken } = await TokenService.issue(user.id, "REFRESH");
    const resetToken = await EmailService.requestPasswordReset("recovery@example.test");
    const results = await Promise.all(
      ["new-password-a", "new-password-b"].map((newPassword) =>
        apiFetch(env.baseUrl, "/auth/email/reset/complete", { method: "POST", body: { resetToken, newPassword } }),
      ),
    );
    assert.deepEqual(results.map((result) => result.res.status).sort(), [200, 401]);
    const winner = results.findIndex((result) => result.res.status === 200);
    assert.equal(
      (await EmailService.loginAuthPair("recovery@example.test", winner === 0 ? "new-password-a" : "new-password-b"))
        .id,
      user.id,
    );
    assert.equal(await TokenService.validate(user.token), null);
    assert.equal(await TokenService.validate(refreshToken), null);
    assert.equal(await TokenService.validate(resetToken!), null);
    assert.equal((await apiFetch(env.baseUrl, "/user", { token: user.token })).res.status, 401);
  });

  it("rolls back a failed one-time operation so the link can still be used", async () => {
    const user = await createTestUser("rollback@example.test");
    const resetToken = (await EmailService.requestPasswordReset("rollback@example.test"))!;
    await assert.rejects(
      () =>
        TokenService.consume(resetToken, "RESET", async (_payload, transaction) => {
          await database.User.update({ username: "must-not-persist" }, { where: { id: user.id }, transaction });
          throw new Error("deliberate failure");
        }),
      /deliberate failure/,
    );
    assert.ok(await TokenService.validate(resetToken));
    assert.equal((await database.User.findByPk(user.id)).username, "rollback");
  });

  it("reports committed recovery as success with a warning while durable voice removal awaits the provider", async () => {
    const user = await createTestUser("voice-recovery@example.test");
    const resetToken = (await EmailService.requestPasswordReset("voice-recovery@example.test"))!;
    await database.UserToken.create({
      userId: user.id,
      guid: generateGuid("token"),
      tokenHash: generateGuid("test"),
      tokenType: "LIVEKIT",
      expiresAt: new Date(Date.now() + 30_000),
      deviceInfo: JSON.stringify({
        channelGuid: "channel:test-recovery",
        userGuid: "user:test-recovery",
        channelId: 1,
      }),
    });
    const original = LivekitRoomService.getClient;
    LivekitRoomService.getClient = () =>
      ({
        removeParticipant: async () => {
          throw new Error("provider unavailable");
        },
      }) as any;
    try {
      const { res, json } = await apiFetch(env.baseUrl, "/auth/email/reset/complete", {
        method: "POST",
        body: { resetToken, newPassword: "changed-password" },
      });
      assert.equal(res.status, 200);
      assert.equal(json.success, true);
      assert.equal(json.voiceDisconnectPending, true);
      assert.match(json.warning, /credentials were updated/i);
      assert.equal((await EmailService.loginAuthPair("voice-recovery@example.test", "changed-password")).id, user.id);
      assert.equal(await TokenService.validate(resetToken), null);
      assert.equal(await TokenService.validate(user.token), null);
      assert.equal(await database.VoiceEnforcement.count(), 1);
      assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "LIVEKIT" } }), 0);
    } finally {
      LivekitRoomService.getClient = original;
    }
  });

  it("rolls back credentials and link consumption when durable voice revocation cannot be saved", async () => {
    const user = await createTestUser("voice-storage-failure@example.test");
    const resetToken = (await EmailService.requestPasswordReset("voice-storage-failure@example.test"))!;
    await database.UserToken.create({
      userId: user.id,
      guid: generateGuid("token"),
      tokenHash: generateGuid("test"),
      tokenType: "LIVEKIT",
      expiresAt: new Date(Date.now() + 30_000),
      deviceInfo: JSON.stringify({
        channelGuid: "channel:test-recovery",
        userGuid: "user:test-recovery",
        channelId: 1,
      }),
    });
    const original = database.VoiceEnforcement.bulkCreate;
    database.VoiceEnforcement.bulkCreate = async () => {
      throw new Error("durable queue storage unavailable");
    };
    try {
      await assert.rejects(
        () => EmailService.completePasswordReset(resetToken, "changed-password"),
        /storage unavailable/,
      );
      assert.equal((await EmailService.loginAuthPair("voice-storage-failure@example.test", "password")).id, user.id);
      assert.ok(await TokenService.validate(resetToken));
      assert.ok(await TokenService.validate(user.token));
      assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "LIVEKIT" } }), 1);
    } finally {
      database.VoiceEnforcement.bulkCreate = original;
    }
  });

  it("password changes invalidate other sessions and compare the current credential under a lock", async () => {
    const user = await createTestUser("password-change@example.test");
    const { token: refreshToken } = await TokenService.issue(user.id, "REFRESH");
    const results = await Promise.allSettled([
      EmailService.updatePassword(user.id, "new-one", "password"),
      EmailService.updatePassword(user.id, "new-two", "password"),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(await TokenService.validate(user.token), null);
    assert.equal(await TokenService.validate(refreshToken), null);
  });

  it("binds verification to the current email and prevents swapping validation purposes", async () => {
    const user = await createTestUser("verify@example.test");
    const bad = await apiFetch(env.baseUrl, "/auth/email/verify/request", {
      method: "POST",
      token: user.token,
      body: { email: "attacker@example.test" },
    });
    assert.equal(bad.res.status, 400);
    const changeToken = await EmailService.requestEmailChange(user.id, "changed@example.test", "password");
    const crossed = await apiFetch(env.baseUrl, "/auth/email/verify/complete", {
      method: "POST",
      body: { validationToken: changeToken },
    });
    assert.equal(crossed.res.status, 401);
    assert.equal((await EmailService.findEmailAuthMethodForUserId(user.id)).emailVerified, null);
    assert.ok(await TokenService.validate(changeToken), "wrong endpoint must not consume the link");
    const verifyToken = await EmailService.requestEmailVerification(user.id, "verify@example.test");
    assert.equal(
      (
        await apiFetch(env.baseUrl, "/auth/email/change/complete", {
          method: "POST",
          body: { validationToken: verifyToken },
        })
      ).res.status,
      401,
    );
  });

  it("consumes an email verification only once under concurrency", async () => {
    const user = await createTestUser("verify-race@example.test");
    const token = await EmailService.requestEmailVerification(user.id, "verify-race@example.test");
    const results = await Promise.allSettled([
      EmailService.completeEmailVerification(token),
      EmailService.completeEmailVerification(token),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal((await EmailService.findEmailAuthMethodForUserId(user.id)).emailVerified, true);
  });

  it("consumes an email change once and revokes sessions and older verification links", async () => {
    const user = await createTestUser("change-race@example.test");
    const verification = await EmailService.requestEmailVerification(user.id, "change-race@example.test");
    const token = await EmailService.requestEmailChange(user.id, "new-address@example.test", "password");
    const results = await Promise.allSettled([
      EmailService.consumeEmailChange(token),
      EmailService.consumeEmailChange(token),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const method = await EmailService.findEmailAuthMethodForUserId(user.id);
    assert.equal(method.methodIdent, "new-address@example.test");
    assert.equal(method.emailVerified, true);
    assert.equal(await TokenService.validate(user.token), null);
    assert.equal(await TokenService.validate(verification), null);
  });

  it("does not resurrect a session when refresh races a password reset", async () => {
    const user = await createTestUser("refresh-race@example.test");
    const { token: refresh } = await TokenService.issue(user.id, "REFRESH");
    const reset = (await EmailService.requestPasswordReset("refresh-race@example.test"))!;
    const [result] = await Promise.allSettled([
      TokenService.renewSignIn(refresh),
      EmailService.completePasswordReset(reset, "changed-password"),
    ]);
    if (result.status === "fulfilled") assert.equal(await TokenService.validate(result.value.token), null);
    assert.equal(await TokenService.validate(refresh), null);
  });

  it("does not issue a surviving login session from a password being recovered", async () => {
    await createTestUser("login-race@example.test");
    const reset = (await EmailService.requestPasswordReset("login-race@example.test"))!;
    const [result] = await Promise.allSettled([
      EmailService.signIn("login-race@example.test", "password"),
      EmailService.completePasswordReset(reset, "changed-password"),
    ]);
    if (result.status === "fulfilled" && result.value.token)
      assert.equal(await TokenService.validate(result.value.token), null);
  });

  it("does not issue a surviving email-change link from a password being recovered", async () => {
    const user = await createTestUser("change-request-race@example.test");
    const reset = (await EmailService.requestPasswordReset("change-request-race@example.test"))!;
    const [result] = await Promise.allSettled([
      EmailService.requestEmailChange(user.id, "attacker@example.test", "password"),
      EmailService.completePasswordReset(reset, "changed-password"),
    ]);
    if (result.status === "fulfilled") assert.equal(await TokenService.validate(result.value), null);
  });
});
