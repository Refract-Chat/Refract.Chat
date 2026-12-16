import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { it } from "mocha";
import database from "../../models";
import EmailAuthService from "../../src/services/auth/email";
import TokenService from "../../src/services/token";
import { createTestUser } from "../helpers";

it("fixture accounts retain real password verification, independent sessions and production hash cost", async () => {
  const first = await createTestUser("fixture-one@example.test");
  const second = await createTestUser("fixture-two@example.test");
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.token, second.token);
  const method = await database.UserAuthMethod.scope("withSecret").findOne({ where: { userId: first.id } });
  assert.equal(bcrypt.getRounds(method.methodSecret), 12);
  assert.equal((await EmailAuthService.signIn("fixture-one@example.test", "password")).userId, first.id);
  await assert.rejects(EmailAuthService.signIn("fixture-one@example.test", "wrong password"));
  await TokenService.revokeAllForUser(first.id);
  assert.equal(await TokenService.validate(first.token), null);
  assert.equal((await TokenService.validate(second.token))?.userId, second.id);
});
