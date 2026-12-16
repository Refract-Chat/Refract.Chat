import { describe, it } from "mocha";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import TokenService from "../../src/services/token";
import { createTestUser } from "../helpers";
import database from "../../models/index.js";

const { UserToken } = database;

describe("token service", () => {
  it("token service - issue, validate and revoke flows", async () => {
    // create a user
    const user = await createTestUser("tokenuser@test.com");
    assert.ok(user.id, "user created");

    // issue a session token
    const { token, record } = await TokenService.issue(user.id, "SESSION");
    assert.ok(token && typeof token === "string", "plaintext token returned");
    assert.strictEqual(record.userId, user.id);

    // validate token
    const valid = await TokenService.validate(token);
    assert.ok(valid, "token should validate");
    assert.strictEqual(valid.userId, user.id);

    // revoke by token
    const revoked = await TokenService.revokeByToken(token);
    assert.strictEqual(revoked, true, "revokeByToken should return true");

    const afterRevoke = await TokenService.validate(token);
    assert.strictEqual(afterRevoke, null, "revoked token should no longer validate");

    // issue two tokens then revoke all for user
    const t1 = await TokenService.issue(user.id, "SESSION");
    const t2 = await TokenService.issue(user.id, "SESSION");
    assert.ok(t1.token && t2.token);

    const revokedAll = await TokenService.revokeAllForUser(user.id);
    assert.strictEqual(revokedAll, true);
    assert.strictEqual(await TokenService.validate(t1.token), null);
    assert.strictEqual(await TokenService.validate(t2.token), null);

    // issue and revoke by id
    const t3 = await TokenService.issue(user.id, "SESSION");
    const found = await TokenService.findByToken(t3.token);
    assert.ok(found && found.id, "record should be findable by token");

    const revokedById = await TokenService.revokeById(found.id);
    assert.strictEqual(revokedById, true);
    assert.strictEqual(await TokenService.validate(t3.token), null);

    // -------- reset token behavior --------
    const { token: resetToken } = await TokenService.issue(user.id, "RESET", undefined, undefined, {
      email: "test@example.com",
      username: "testuser",
      ip: "1.2.3.4",
      userAgent: "test-agent",
    });
    assert.ok(resetToken, "reset token should be returned");

    // decode JWT to verify extra payload was embedded
    const jwt = require("jsonwebtoken");
    const secret = process.env.JWT_SECRET;
    assert.ok(secret, "JWT_SECRET must be set for tests");
    const decoded: any = jwt.verify(resetToken, secret, { algorithms: ["HS256"] });
    assert.strictEqual(decoded.type, "RESET");
    assert.strictEqual(decoded.email, "test@example.com");
    assert.strictEqual(decoded.username, "testuser");
    assert.strictEqual(decoded.ip, "1.2.3.4");
    assert.strictEqual(decoded.userAgent, "test-agent");

    // validate via service should return full payload including extra fields
    const validReset = await TokenService.validate(resetToken, false);
    assert.ok(validReset && validReset.userId === user.id && validReset.type === "RESET");
    // verify extra payload fields are accessible from validate() result
    assert.strictEqual((validReset as any).email, "test@example.com", "validate should return extraPayload.email");
    assert.strictEqual((validReset as any).username, "testuser", "validate should return extraPayload.username");
    assert.strictEqual((validReset as any).ip, "1.2.3.4", "validate should return extraPayload.ip");
    assert.strictEqual((validReset as any).userAgent, "test-agent", "validate should return extraPayload.userAgent");
  });

  it("returns null/false for unknown token lookups and revokes", async () => {
    assert.strictEqual(await TokenService.findByToken("does-not-exist"), null);
    assert.strictEqual(await TokenService.validate("does-not-exist"), null);
    assert.strictEqual(await TokenService.revokeByToken("does-not-exist"), false);
    assert.strictEqual(await TokenService.revokeById(999999), false);
    assert.strictEqual(await TokenService.revokeAllForUser(999999), false);
  });

  it("validate respects touch flag for lastUsedAt updates", async () => {
    const user = await createTestUser(`touch-token-${Date.now()}@test.com`);
    const { token } = await TokenService.issue(user.id, "SESSION");

    const initial = await TokenService.findByToken(token);
    assert.strictEqual(initial?.lastUsedAt ?? null, null);

    await TokenService.validate(token, false);
    const afterNoTouch = await TokenService.findByToken(token);
    assert.strictEqual(afterNoTouch?.lastUsedAt ?? null, null);

    await TokenService.validate(token, true);
    const afterTouch = await TokenService.findByToken(token);
    assert.ok(afterTouch?.lastUsedAt);
  });

  it("validate returns null for expired tokens", async () => {
    const user = await createTestUser(`expired-token-${Date.now()}@test.com`);
    const { token } = await TokenService.issue(user.id, "SESSION", -1);

    const validated = await TokenService.validate(token);
    assert.strictEqual(validated, null);
  });

  it("refreshing a sign-in extends it, and an idle one ends", async () => {
    const user = await createTestUser(`sliding-login-${Date.now()}@test.com`);
    const day = 24 * 60 * 60 * 1000;
    const { refreshToken } = await TokenService.issueLogin(user.id);
    const record = await TokenService.findByToken(refreshToken);
    assert.ok(Math.abs(new Date(record.expiresAt).getTime() - (Date.now() + 7 * day)) < 60_000);

    // near the end of its window, a refresh slides it a week ahead again
    await UserToken.update({ expiresAt: new Date(Date.now() + day) }, { where: { id: record.id } });
    const renewed = await TokenService.renewSignIn(refreshToken);
    assert.ok(renewed.token);
    const slid = await TokenService.findByToken(renewed.refreshToken);
    assert.ok(new Date(slid.expiresAt).getTime() > Date.now() + 6 * day);

    await UserToken.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: record.id } });
    await assert.rejects(TokenService.renewSignIn(renewed.refreshToken));
  });

  it("refreshing never shortens a persistent sign-in", async () => {
    const user = await createTestUser(`persistent-login-${Date.now()}@test.com`);
    const { refreshToken } = await TokenService.issueLogin(user.id, { persistent: true });
    const before = new Date((await TokenService.findByToken(refreshToken)).expiresAt).getTime();
    const renewed = await TokenService.renewSignIn(refreshToken);
    assert.equal(new Date((await TokenService.findByToken(renewed.refreshToken)).expiresAt).getTime(), before);
  });

  it("validate returns null for LIVEKIT token records", async () => {
    const user = await createTestUser(`livekit-token-${Date.now()}@test.com`);
    const token = `livekit-${Date.now()}-${Math.random()}`;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    await UserToken.create({
      userId: user.id,
      guid: `token-livekit-${Date.now()}`,
      tokenHash,
      tokenType: "LIVEKIT",
      expiresAt: new Date(Date.now() + 60_000),
      deviceInfo: null,
    });

    const validated = await TokenService.validate(token);
    assert.strictEqual(validated, null);
  });

  it("validate returns payload with emailAddress for VALIDATION tokens", async () => {
    const user = await createTestUser(`email-change-${Date.now()}@test.com`);
    const newEmail = `newemail-${Date.now()}@test.com`;

    // issue a VALIDATION token with emailAddress in extraPayload (simulating email change)
    const { token } = await TokenService.issue(user.id, "VALIDATION", undefined, undefined, {
      emailAddress: newEmail,
    });

    // validate should return the token with emailAddress accessible
    const validated = await TokenService.validate(token, false);
    assert.ok(validated, "validation token should validate");
    assert.strictEqual(validated.userId, user.id);
    assert.strictEqual(validated.type, "VALIDATION");
    assert.strictEqual((validated as any).emailAddress, newEmail, "validate should return extraPayload.emailAddress");
  });
});
