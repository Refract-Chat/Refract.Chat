import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch } from "../helpers";
import database from "../../models";

let httpServer: http.Server;
let baseUrl: string;

describe("user standards and privacy", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  it("fetch self should return standard and private data", async () => {
    const user = await createTestUser("privacy-self@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user", {
      token: user.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);

    // private user
    assert.ok(json.user);
    assert.strictEqual(json.user.id, user.id);
    assert.ok(json.user.instanceRole, "private view should have instanceRole");
    assert.ok(json.user.hasOwnProperty("preferences"), "private view should have preferences property");
  });

  it("fetch other profile should only return standard data", async () => {
    const user1 = await createTestUser("privacy-other-1@test.com");
    const user2 = await createTestUser("privacy-other-2@test.com");

    const { res, json } = await apiFetch(baseUrl, `/user/${user1.guid}/profile`, {
      token: user2.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.profile.user);
    assert.strictEqual(json.profile.user.id, user1.id);
    assert.strictEqual(json.profile.user.email, undefined, "other's email should be protected");
    assert.strictEqual(json.profile.user.preferences, undefined, "other's preferences should be protected");
    assert.strictEqual(json.privateUser, undefined, "privateUser should not be returned for others");
  });

  it("search: self should see standard details", async () => {
    const user = await createTestUser("search-privacy-self@test.com");
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: user.id } });

    const { res, json } = await apiFetch(baseUrl, `/user/search?q=${user.username}`, {
      token: user.token,
    });

    assert.strictEqual(res.status, 200);
    const selfInSearch = json.users.find((u: any) => u.username === user.username);
    assert.ok(selfInSearch);
    assert.strictEqual(selfInSearch.id, user.id, "self should see their own ID in search");
    assert.ok(selfInSearch.guid, "self should see their own GUID in search");
  });

  it("search: non-friend should see minimal details (privacy)", async () => {
    const user1 = await createTestUser("search-privacy-other@test.com");
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: user1.id } });
    const searcher = await createTestUser("search-privacy-searcher@test.com");

    const { res, json } = await apiFetch(baseUrl, `/user/search?q=${user1.username}`, {
      token: searcher.token,
    });

    assert.strictEqual(res.status, 200);
    const otherInSearch = json.users.find((u: any) => u.username === user1.username);
    assert.ok(otherInSearch);

    assert.strictEqual(otherInSearch.activeStatus, undefined, "non-friend should not see activeStatus in search");
    assert.strictEqual(otherInSearch.statusMessage, undefined, "non-friend should not see statusMessage in search");
    assert.strictEqual(otherInSearch.statusEmoji, undefined, "non-friend should not see statusEmoji in search");

    assert.ok(otherInSearch.username, "should see username");
  });

  it("search: friends should see standard details", async () => {
    const user1 = await createTestUser("search-privacy-friend-1@test.com");
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: user1.id } });
    const user2 = await createTestUser("search-privacy-friend-2@test.com");

    // establish friendship via API: user1 can be found by anyone, so user2 asks
    const { json: requestJson } = await apiFetch(baseUrl, "/friends/request", {
      method: "POST",
      token: user2.token,
      body: { recipientGuid: user1.guid },
    });
    const friendshipId = requestJson.friendship.id;

    await apiFetch(baseUrl, `/friends/${friendshipId}/accept`, {
      method: "PATCH",
      token: user1.token,
    });

    const { res, json } = await apiFetch(baseUrl, `/user/search?q=${user1.username}`, {
      token: user2.token,
    });

    assert.strictEqual(res.status, 200);
    const friendInSearch = json.users.find((u: any) => u.username === user1.username);
    assert.ok(friendInSearch);
    assert.strictEqual(friendInSearch.id, user1.id, "friend should see ID in search");
    assert.ok(friendInSearch.guid, "friend should see GUID in search");
    assert.ok(friendInSearch.createdAt, "friend should see createdAt in search");
  });
});
