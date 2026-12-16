import { describe, it, before, after, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";
import { createTestServer, createTestUser, apiFetch, setTestConfig } from "../helpers";
import EmailService from "../../src/services/auth/email";
import ConfigLibrary from "../../src/lib/config";
import MailSender from "../../src/lib/email";
import database from "../../models";

describe("sign-in held for email verification", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let sent: string[];
  let originalSend: typeof MailSender.sendEmailVerification;

  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });

  beforeEach(async () => {
    // settings go back to their defaults before every test, so this only lasts for the test
    await setTestConfig({ "auth.email.verificationRequired": true });
    sent = [];
    originalSend = MailSender.sendEmailVerification;
    MailSender.sendEmailVerification = async (to: string) => {
      sent.push(to);
    };
  });
  afterEach(() => {
    MailSender.sendEmailVerification = originalSend;
  });

  const login = (email: string) =>
    apiFetch(env.baseUrl, "/auth/email/login", { method: "POST", body: { email, password: "password" } });

  // move the last verification send out of the cooldown window
  const expireResendCooldown = (userId: number) =>
    database.UserToken.update(
      { createdAt: new Date(Date.now() - (ConfigLibrary.getEmailResendCooldownSeconds() + 1) * 1000) },
      { where: { userId, tokenType: "VALIDATION" }, silent: true },
    );

  it("sends a verification email when sign-in is held, but not again within the cooldown", async () => {
    await createTestUser("held@example.test");

    const first = await login("held@example.test");
    assert.equal(first.res.status, 200);
    assert.equal(first.json.interstitial, "pending-email-verification");
    assert.ok(first.json.loginToken);
    assert.equal(first.json.token, undefined);
    assert.deepEqual(sent, ["held@example.test"]);

    const second = await login("held@example.test");
    assert.equal(second.json.interstitial, "pending-email-verification");
    assert.equal(sent.length, 1, "a repeat sign-in inside the cooldown must not send another email");
  });

  it("lets the LOGIN token request a resend once the cooldown has passed", async () => {
    const user = await createTestUser("resend@example.test");
    const { json } = await login("resend@example.test");
    const resend = () =>
      apiFetch(env.baseUrl, "/auth/email/verify/request", {
        method: "POST",
        token: json.loginToken,
        body: { email: "resend@example.test" },
      });

    const early = await resend();
    assert.equal(early.res.status, 429);
    assert.equal(early.json.error.code, "email_verification_cooldown");
    assert.equal(sent.length, 1);

    await expireResendCooldown(user.id);
    const late = await resend();
    assert.equal(late.res.status, 200);
    assert.ok(Date.parse(late.json.resendAvailableAt) > Date.now());
    assert.equal(sent.length, 2);
  });

  it("reports the pending state to the LOGIN token, then signs in once the email is verified", async () => {
    const user = await createTestUser("poll@example.test");
    const { json } = await login("poll@example.test");
    const check = () =>
      apiFetch(env.baseUrl, "/auth/email/check", { method: "POST", body: { loginToken: json.loginToken } });

    const pending = await check();
    assert.equal(pending.res.status, 200);
    assert.equal(pending.json.interstitial, "pending-email-verification");
    assert.ok(Date.parse(pending.json.verificationResendAvailableAt) > Date.now());
    assert.equal(pending.json.token, undefined);

    await expireResendCooldown(user.id);
    assert.equal((await check()).json.verificationResendAvailableAt, null);

    const validationToken = await EmailService.requestEmailVerification(user.id, "poll@example.test");
    await EmailService.completeEmailVerification(validationToken);

    const cleared = await check();
    assert.equal(cleared.res.status, 200);
    assert.equal(cleared.json.interstitial, undefined);
    assert.ok(cleared.json.token);
    assert.ok(cleared.json.refreshToken);
  });

  describe("signing up", () => {
    let notices: string[];
    let originalNotice: typeof MailSender.sendSignUpAttemptNotice;
    beforeEach(() => {
      notices = [];
      originalNotice = MailSender.sendSignUpAttemptNotice;
      MailSender.sendSignUpAttemptNotice = async (to: string) => {
        notices.push(to);
      };
    });
    afterEach(() => {
      MailSender.sendSignUpAttemptNotice = originalNotice;
    });

    const register = (email: string) =>
      apiFetch(env.baseUrl, "/auth/email/register", { method: "POST", body: { email, password: "a new password" } });

    it("answers an address that has an account exactly as a new one, and tells its owner instead", async () => {
      await createTestUser("taken@example.test");

      const fresh = await register("fresh@example.test");
      const taken = await register("taken@example.test");
      assert.equal(fresh.res.status, 200);
      assert.equal(taken.res.status, 200);
      assert.deepEqual(taken.json, fresh.json);
      assert.deepEqual(fresh.json, { success: true, interstitial: "pending-email-verification" });

      assert.deepEqual(sent, ["fresh@example.test"]);
      assert.deepEqual(notices, ["taken@example.test"]);
      // the account that was there is untouched
      assert.equal(await database.UserAuthMethod.count({ where: { methodIdent: "taken@example.test" } }), 1);
    });

    it("says an address is taken when verification is off, since the account would be usable at once", async () => {
      await setTestConfig({ "auth.email.verificationRequired": false });
      await createTestUser("taken-open@example.test");

      const taken = await register("taken-open@example.test");
      assert.equal(taken.res.status, 409);
      assert.equal(taken.json.error.code, "email_taken");
      assert.deepEqual(notices, []);
    });
  });
});
