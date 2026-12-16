import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";

import { TokenUtils } from "@refract-chat/sdk";

import database from "../../models";
import MailSender from "../../src/lib/email";
import TokenService from "../../src/services/token";
import UserService from "../../src/services/user";
import { apiFetch, createTestServer, createTestUser, generateTestToken } from "../helpers";

// The mailer is replaced so each test can read the link it would have sent.
type Sent = { kind: "change" | "add" | "notice"; to: string; token?: string; masked?: string };

describe("account email changes and additions", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let sent: Sent[];
  // the link token of the nth email sent, for tests that use it
  const tokenOf = (index: number): string => sent[index]?.token ?? "";
  const originals = {
    change: MailSender.sendEmailChangeVerification,
    add: MailSender.sendEmailAddVerification,
    notice: MailSender.sendEmailChangedNotice,
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
    MailSender.sendEmailChangeVerification = async (to: string, token: string) => {
      sent.push({ kind: "change", to, token });
    };
    MailSender.sendEmailAddVerification = async (to: string, token: string) => {
      sent.push({ kind: "add", to, token });
    };
    MailSender.sendEmailChangedNotice = async (to: string, masked: string) => {
      sent.push({ kind: "notice", to, masked });
    };
  });

  after(() => {
    MailSender.sendEmailChangeVerification = originals.change;
    MailSender.sendEmailAddVerification = originals.add;
    MailSender.sendEmailChangedNotice = originals.notice;
    httpServer.close();
  });

  beforeEach(() => {
    sent = [];
  });

  const post = (path: string, body: unknown, token?: string) =>
    apiFetch(baseUrl, path, { method: "POST", body, token });

  // an account that signs in only with a provider, so it has no email sign-in yet
  const oauthOnlyAccount = async (email: string) => {
    const account = await UserService.createLocalUser(email.split("@")[0], { instanceRole: "USER" });
    await database.UserAuthMethod.create({
      userId: account.id,
      method: "test-provider",
      methodIdent: `provider-${account.id}`,
      methodSecret: null,
      methodData: JSON.stringify({ email }),
    });
    return { id: account.id, token: await generateTestToken(account.id) };
  };

  it("keeps the current address until the link is used, then changes it and tells the old one", async () => {
    const owner = await createTestUser("owner@example.test");

    const requested = await post(
      "/auth/email/change/request",
      { email: "next@example.test", password: "password" },
      owner.token,
    );
    assert.equal(requested.res.status, 200);

    // nothing about the account changed yet
    const before = await apiFetch(baseUrl, "/user", { token: owner.token });
    assert.equal(before.res.status, 200);
    const emailBefore = before.json.methods.find((method: any) => method.method === "email");
    assert.equal(emailBefore.label, "owner@example.test");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "next@example.test");

    const completed = await post("/auth/email/change/complete", { validationToken: tokenOf(0) });
    assert.equal(completed.res.status, 200);

    const row = await database.UserAuthMethod.findOne({ where: { userId: owner.id, method: "email" } });
    assert.equal(row.methodIdent, "next@example.test");
    assert.equal(row.emailVerified, true);

    // every sign-in ends, and the previous address learns of it without a link in the notice
    assert.equal((await apiFetch(baseUrl, "/user", { token: owner.token })).res.status, 401);
    const notice = sent.find((entry) => entry.kind === "notice");
    assert.equal(notice?.to, "owner@example.test");
    assert.equal(notice?.masked, "n***@example.test");
  });

  it("refuses a wrong password, a taken address and the current address, without changing anything", async () => {
    const owner = await createTestUser("refused@example.test");
    await createTestUser("taken@example.test");

    const wrong = await post(
      "/auth/email/change/request",
      { email: "fresh@example.test", password: "not-it" },
      owner.token,
    );
    assert.equal(wrong.res.status, 401);
    assert.equal(wrong.json.error.code, "unauthorized");

    const taken = await post(
      "/auth/email/change/request",
      { email: "taken@example.test", password: "password" },
      owner.token,
    );
    assert.equal(taken.res.status, 409);
    assert.equal(taken.json.error.code, "email_taken");

    const same = await post(
      "/auth/email/change/request",
      { email: "refused@example.test", password: "password" },
      owner.token,
    );
    assert.equal(same.res.status, 400);

    assert.equal(sent.length, 0);
    const row = await database.UserAuthMethod.findOne({ where: { userId: owner.id, method: "email" } });
    assert.equal(row.methodIdent, "refused@example.test");
  });

  it("does not let a change link be used twice", async () => {
    const owner = await createTestUser("twice@example.test");
    await post("/auth/email/change/request", { email: "once@example.test", password: "password" }, owner.token);
    const link = tokenOf(0);
    assert.equal((await post("/auth/email/change/complete", { validationToken: link })).res.status, 200);
    const again = await post("/auth/email/change/complete", { validationToken: link });
    assert.equal(again.res.status, 401);
  });

  it("still changes the address when the notice to the old address cannot be sent", async () => {
    const owner = await createTestUser("notice-down@example.test");
    const originalNotice = MailSender.sendEmailChangedNotice;
    MailSender.sendEmailChangedNotice = async () => {
      throw new Error("mail is down");
    };
    try {
      await post("/auth/email/change/request", { email: "moved@example.test", password: "password" }, owner.token);
      const completed = await post("/auth/email/change/complete", { validationToken: tokenOf(0) });
      assert.equal(completed.res.status, 200);
    } finally {
      MailSender.sendEmailChangedNotice = originalNotice;
    }
    const row = await database.UserAuthMethod.findOne({ where: { userId: owner.id, method: "email" } });
    assert.equal(row.methodIdent, "moved@example.test");
  });

  it("refuses an email change for an account that has no password, without a server error", async () => {
    const account = await oauthOnlyAccount("provider-only@example.test");
    const response = await post(
      "/auth/email/change/request",
      { email: "anything@example.test", password: "password" },
      account.token,
    );
    assert.equal(response.res.status, 409);
    assert.equal(response.json.error.code, "no_password_method");
  });

  it("adds an email sign-in to a provider-only account once the link is used, and it can then sign in", async () => {
    const account = await oauthOnlyAccount("adder@example.test");

    const requested = await post(
      "/auth/email/add",
      { email: "adder-mail@example.test", password: "chosen-password" },
      account.token,
    );
    assert.equal(requested.res.status, 200);
    assert.equal(sent[0].kind, "add");
    assert.equal(sent[0].to, "adder-mail@example.test");

    // the emailed token carries no password; only the link's record does
    const payload = TokenUtils.decodeTokenPayload(tokenOf(0))!;
    assert.ok(!("passwordHash" in payload));
    assert.ok(!tokenOf(0).includes("$2"));

    const completed = await post("/auth/email/add/complete", { validationToken: tokenOf(0) });
    assert.equal(completed.res.status, 200);

    const row = await database.UserAuthMethod.findOne({ where: { userId: account.id, method: "email" } });
    assert.equal(row.methodIdent, "adder-mail@example.test");
    assert.equal(row.emailVerified, true);

    const signIn = await post("/auth/email/login", { email: "adder-mail@example.test", password: "chosen-password" });
    assert.equal(signIn.res.status, 200);
    assert.ok(signIn.json.token);
  });

  it("keeps the add link usable when the address is taken before it is used", async () => {
    const account = await oauthOnlyAccount("late@example.test");
    await post("/auth/email/add", { email: "contested@example.test", password: "chosen-password" }, account.token);
    const link = tokenOf(0);

    await createTestUser("contested@example.test");
    const refused = await post("/auth/email/add/complete", { validationToken: link });
    assert.equal(refused.res.status, 409);
    assert.equal(refused.json.error.code, "email_taken");

    // the failed attempt rolled back, so the link still stands and the account gained nothing
    assert.ok(await TokenService.validate(link));
    const methods = await database.UserAuthMethod.count({ where: { userId: account.id, method: "email" } });
    assert.equal(methods, 0);
  });

  it("refuses to add an email sign-in to an account that already has one", async () => {
    const owner = await createTestUser("already-has@example.test");
    const response = await post(
      "/auth/email/add",
      { email: "second@example.test", password: "chosen-password" },
      owner.token,
    );
    assert.equal(response.res.status, 409);
    assert.equal(response.json.error.code, "auth_method_already_linked");
  });

  it("paces email links: a second one inside the cooldown is refused", async () => {
    const account = await oauthOnlyAccount("paced@example.test");
    assert.equal(
      (await post("/auth/email/add", { email: "paced-mail@example.test", password: "chosen-password" }, account.token))
        .res.status,
      200,
    );
    const again = await post(
      "/auth/email/add",
      { email: "paced-mail@example.test", password: "chosen-password" },
      account.token,
    );
    assert.equal(again.res.status, 429);
    assert.equal(again.json.error.code, "email_verification_cooldown");
  });
});
