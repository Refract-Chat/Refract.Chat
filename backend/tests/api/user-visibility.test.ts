import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, befriend } from "../helpers";

let httpServer: http.Server;
let baseUrl: string;

// who may see someone's status is UserService.canViewUserStatus (tests/services/user-visibility.test.ts)
describe("user visibility api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  it("GET /user/:guid/profile gives someone who is not a friend the public record, without status", async () => {
    const target = await createTestUser(`api-visibility-profile-nonfriend-target-${Date.now()}@test.com`);
    const viewer = await createTestUser(`api-visibility-profile-nonfriend-viewer-${Date.now()}@test.com`);

    const { res, json } = await apiFetch(baseUrl, `/user/${target.guid}/profile`, { token: viewer.token });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.profile.user.id, target.id);
    assert.strictEqual(json.profile.user.activeStatus, undefined);
    assert.strictEqual(json.profile.user.statusMessage, undefined);
    assert.strictEqual(json.profile.user.statusEmoji, undefined);
  });

  it("GET /user/:guid/profile gives a friend their status too", async () => {
    const target = await createTestUser(`api-visibility-profile-friend-target-${Date.now()}@test.com`);
    const viewer = await createTestUser(`api-visibility-profile-friend-viewer-${Date.now()}@test.com`);
    await befriend(viewer.id, target.id);

    const { res, json } = await apiFetch(baseUrl, `/user/${target.guid}/profile`, { token: viewer.token });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.profile.user.id, target.id);
    assert.ok(Object.prototype.hasOwnProperty.call(json.profile.user, "activeStatus"));
    assert.ok(Object.prototype.hasOwnProperty.call(json.profile.user, "statusMessage"));
    assert.ok(Object.prototype.hasOwnProperty.call(json.profile.user, "statusEmoji"));
  });

  it("people can't be counted through: a local id, an unknown GUID and the old lookups name nobody", async () => {
    const target = await createTestUser(`api-visibility-count-target-${Date.now()}@test.com`);
    const viewer = await createTestUser(`api-visibility-count-viewer-${Date.now()}@test.com`);

    for (const path of [
      `/user/${target.id}/profile`,
      `/user/user:test.local:00000000-0000-4000-8000-000000000000/profile`,
      `/user/${target.id}`,
      `/user/${target.id}/status`,
    ]) {
      const { res } = await apiFetch(baseUrl, path, { token: viewer.token });
      assert.strictEqual(res.status, 404, path);
    }
  });
});
