import { describe, it } from "mocha";
import assert from "node:assert/strict";

import database from "../../models/index.js";

import ConfigLibrary from "../../src/lib/config";
import EmailUserAuthService from "../../src/services/auth/email";
import InstanceOwnerService from "../../src/services/instanceOwner";
import UserService from "../../src/services/user";

ConfigLibrary.initialize();

const signsIn = async (email: string, password: string) => {
  try {
    return !!(await EmailUserAuthService.loginAuthPair(email, password));
  } catch {
    return false;
  }
};

describe("instance owner bootstrap", () => {
  it("creates the owner as user 1, a verified admin, and saves the starting settings", async () => {
    const owner = await InstanceOwnerService.bootstrap("owner@example.org", "first password", {
      "auth.registrationPolicy": "invite-only",
      "auth.adminApprovalRequired": true,
    });
    assert.equal(owner, "created");
    const user = await database.User.findByPk(1);
    assert.equal(user.instanceRole, "ADMIN");
    assert.ok(await signsIn("owner@example.org", "first password"));
    const method = await EmailUserAuthService.findEmailAuthMethodForUserId(1);
    assert.ok(method.emailVerified, "the owner's address counts as verified");
    assert.equal(ConfigLibrary.getAuthConfig().adminApprovalRequired, true);
  });

  it("updates the same owner when run again, as a retried deploy does, leaving the settings alone", async () => {
    await InstanceOwnerService.bootstrap("owner@example.org", "first password", { "auth.adminApprovalRequired": true });
    // as if an admin changed it in between: the starting settings are set once, at the first run
    await ConfigLibrary.update({ "auth.adminApprovalRequired": false }, [], { userId: 1, role: "ADMIN" });
    const again = await InstanceOwnerService.bootstrap("owner@example.org", "second password", {
      "auth.adminApprovalRequired": true,
    });
    assert.equal(again, "updated");
    assert.equal(ConfigLibrary.getAuthConfig().adminApprovalRequired, false);
    assert.equal(await UserService.getCount(), 1);
    assert.ok(await signsIn("owner@example.org", "second password"));
    assert.ok(!(await signsIn("owner@example.org", "first password")));
  });

  it("finishes an owner whose creation stopped before its sign-in was saved", async () => {
    await UserService.createLocalUser("owner", { instanceRole: "NEW" });
    assert.equal(await InstanceOwnerService.bootstrap("owner@example.org", "a password"), "updated");
    assert.equal(await UserService.getCount(), 1);
    assert.equal((await database.User.findByPk(1)).instanceRole, "ADMIN");
    assert.ok(await signsIn("owner@example.org", "a password"));
  });

  it("refuses bad settings and an empty password, and won't reset a deleted owner", async () => {
    await assert.rejects(InstanceOwnerService.bootstrap("owner@example.org", ""), /password/);
    await assert.rejects(
      InstanceOwnerService.bootstrap("owner@example.org", "a password", { "not.a.setting": 1 }),
      /not a setting/,
    );
    await assert.rejects(InstanceOwnerService.resetPassword("someone@example.org", "a password"), /no longer exists/);
  });
});
