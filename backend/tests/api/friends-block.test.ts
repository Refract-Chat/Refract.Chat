import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import UserService from "../../src/services/user";
import UserPeerSettingService from "../../src/services/userPeerSetting";

let httpServer: http.Server;
let baseUrl: string;

let blocker: { id: number; guid: string; username: string; token: string };
let target: { id: number; guid: string; username: string; token: string };

/**
 * Blocking is covered here because the request body key (`blockedGuid`) is a
 * contract between the SDK and this endpoint that nothing else checks: a
 * mismatch rejects every block from a client as naming nobody.
 */
describe("friends block api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    blocker = await createTestUser(`api-block-1-${Date.now()}@test.com`);
    target = await createTestUser(`api-block-2-${Date.now()}@test.com`);
  });

  after(() => {
    httpServer.close();
  });

  it("blocks a user and lists them as blocked", async () => {
    const { res } = await apiFetch(baseUrl, "/friends/block", {
      method: "POST",
      token: blocker.token,
      body: { blockedGuid: target.guid },
    });

    assert.strictEqual(res.status, 200);

    const { json } = await apiFetch(baseUrl, "/friends/blocked", { token: blocker.token });
    const blockedIds = (json.blocked || []).map((row: any) => row.user?.id ?? row.recipientId);

    assert.ok(blockedIds.includes(target.id));
  });

  it("answers a block naming nobody as a missing user", async () => {
    const { res, json } = await apiFetch(baseUrl, "/friends/block", {
      method: "POST",
      token: blocker.token,
      body: {},
    });

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "user_not_found");
  });

  it("unblocks a blocked user", async () => {
    await apiFetch(baseUrl, "/friends/block", {
      method: "POST",
      token: blocker.token,
      body: { blockedGuid: target.guid },
    });

    const { res } = await apiFetch(baseUrl, `/friends/blocked/${target.guid}`, {
      method: "DELETE",
      token: blocker.token,
    });

    assert.strictEqual(res.status, 200);

    const { json } = await apiFetch(baseUrl, "/friends/blocked", { token: blocker.token });
    const blockedIds = (json.blocked || []).map((row: any) => row.user?.id ?? row.recipientId);

    assert.strictEqual(blockedIds.includes(target.id), false);
  });

  it("a blocked user sees the blocker as offline", async () => {
    // they have to share something for the blocker to be visible at all
    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: blocker.token,
      body: { name: `block-presence-${Date.now()}` },
    });

    const serverId = serverJson.server.id;

    await joinServer(baseUrl, serverId, blocker.token, target.token);

    await UserService.updateUser(blocker.id, { activeStatus: "online" });
    UserPeerSettingService.clearMaskCache();

    const findBlocker = (value: any): any => {
      if (!value || typeof value !== "object") return null;
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findBlocker(item);
          if (found) return found;
        }
        return null;
      }
      if (value.id === blocker.id && typeof value.username === "string" && "activeStatus" in value) return value;
      for (const key of Object.keys(value)) {
        const found = findBlocker(value[key]);
        if (found) return found;
      }
      return null;
    };

    const { json: before } = await apiFetch(baseUrl, `/server/${serverId}`, { token: target.token });
    assert.strictEqual(findBlocker(before)?.activeStatus, "online", "precondition: visible before the block");

    await apiFetch(baseUrl, "/friends/block", {
      method: "POST",
      token: blocker.token,
      body: { blockedGuid: target.guid },
    });

    const { json: after } = await apiFetch(baseUrl, `/server/${serverId}`, { token: target.token });
    assert.strictEqual(findBlocker(after)?.activeStatus, "offline");
  });

  it("unblocking someone who was never blocked is a 404, not a server error", async () => {
    const { res } = await apiFetch(baseUrl, `/friends/blocked/${target.guid}`, {
      method: "DELETE",
      token: blocker.token,
    });

    assert.strictEqual(res.status, 404);
  });
});
