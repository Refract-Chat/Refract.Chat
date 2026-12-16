import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { MAX_PEER_TAG_LENGTH, MAX_PEER_TAGS } from "@refract-chat/sdk";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import UserPeerSettingService from "../../src/services/userPeerSetting";
import UserService from "../../src/services/user";
import FriendshipService from "../../src/services/friendship";

let httpServer: http.Server;
let baseUrl: string;

let hider: { id: number; guid: string; username: string; token: string };
let viewer: { id: number; guid: string; username: string; token: string };
let serverId: number;

/** find a user inside any response shape, the way a client would read it */
function findUser(value: any, userId: number): any | null {
  if (!value || typeof value !== "object") return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findUser(item, userId);
      if (found) return found;
    }
    return null;
  }

  if (value.id === userId && typeof value.username === "string" && "activeStatus" in value) {
    return value;
  }

  for (const key of Object.keys(value)) {
    const found = findUser(value[key], userId);
    if (found) return found;
  }

  return null;
}

describe("peer settings api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    hider = await createTestUser(`api-peer-hider-${Date.now()}@test.com`);
    viewer = await createTestUser(`api-peer-viewer-${Date.now()}@test.com`);

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: hider.token,
      body: { name: `peer-api-server-${Date.now()}` },
    });

    serverId = serverJson.server.id;

    await joinServer(baseUrl, serverId, hider.token, viewer.token);

    // the profile endpoint only reports status to friends, so the two are made
    // friends to cover both that endpoint and the server member list
    const request = await FriendshipService.sendFriendRequest(hider.id, viewer.id);
    await FriendshipService.acceptFriendRequest(request.id, viewer.id);

    // the hider is genuinely online, so a masked response is unambiguous
    await UserService.updateUser(hider.id, { activeStatus: "online" });
    UserPeerSettingService.clearMaskCache();
  });

  after(() => {
    httpServer.close();
  });

  it("returns an empty list before anything is set", async () => {
    const { res, json } = await apiFetch(baseUrl, "/peer", { token: hider.token });

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(json.peerSettings, []);
  });

  it("stores and returns a setting", async () => {
    const { res, json } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline", volumePercent: 150 },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.peerSetting.maskedStatus, "offline");
    assert.strictEqual(json.peerSetting.volumePercent, 150);

    const { json: listJson } = await apiFetch(baseUrl, "/peer", { token: hider.token });
    assert.strictEqual(listJson.peerSettings.length, 1);
    assert.strictEqual(listJson.peerSettings[0].peerId, viewer.id);
  });

  it("stores a private soundboard mute without muting voice or notifications, and clears it", async () => {
    const { res, json } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { soundboardMuted: true },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.peerSetting.soundboardMuted, true);
    assert.strictEqual(json.peerSetting.isMuted, false);
    assert.strictEqual(json.peerSetting.volumePercent, null);

    const { json: mine } = await apiFetch(baseUrl, "/peer", { token: hider.token });
    assert.strictEqual(mine.peerSettings[0].soundboardMuted, true);
    const { json: theirs } = await apiFetch(baseUrl, "/peer", { token: viewer.token });
    assert.deepStrictEqual(theirs.peerSettings, []);

    const { res: clearedResponse, json: cleared } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "DELETE",
      token: hider.token,
    });
    assert.strictEqual(clearedResponse.status, 200);
    assert.strictEqual(cleared.peerSetting.soundboardMuted, false);
    const { json: after } = await apiFetch(baseUrl, "/peer", { token: hider.token });
    assert.deepStrictEqual(after.peerSettings, []);
  });

  it("rejects non-boolean soundboard mute values without changing the setting", async () => {
    for (const soundboardMuted of [null, "false", 0, 1, {}]) {
      const { res } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
        method: "PATCH",
        token: hider.token,
        body: { soundboardMuted },
      });
      assert.strictEqual(res.status, 400);
    }
    const { json } = await apiFetch(baseUrl, "/peer", { token: hider.token });
    assert.deepStrictEqual(json.peerSettings, []);
  });

  it("masks the status the viewer sees on the profile endpoint", async () => {
    const { json: before } = await apiFetch(baseUrl, `/user/${hider.guid}/profile`, { token: viewer.token });
    assert.strictEqual(before.profile.user.activeStatus, "online", "precondition: unmasked status is visible");

    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline" },
    });

    const { json: after } = await apiFetch(baseUrl, `/user/${hider.guid}/profile`, { token: viewer.token });
    assert.strictEqual(after.profile.user.activeStatus, "offline");
  });

  it("masks the status wherever the user appears, not just on their profile", async () => {
    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline" },
    });

    // the member list is a different endpoint building users a different way,
    // which is exactly where a per-endpoint approach would leak
    const { json } = await apiFetch(baseUrl, `/server/${serverId}`, { token: viewer.token });

    const seen = findUser(json, hider.id);
    assert.ok(seen, "the hider appears somewhere in the server response");
    assert.strictEqual(seen.activeStatus, "offline");
  });

  it("clears the status message along with the masked status", async () => {
    await UserService.updateUser(hider.id, { statusMessage: "at the gym", statusEmoji: "\u{1F3CB}" });
    UserPeerSettingService.clearMaskCache();

    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline" },
    });

    const { json } = await apiFetch(baseUrl, `/user/${hider.guid}/profile`, { token: viewer.token });

    assert.strictEqual(json.profile.user.activeStatus, "offline");
    assert.strictEqual(json.profile.user.statusMessage, null, "a status message would give the real status away");
    assert.strictEqual(json.profile.user.statusEmoji, null);
  });

  it("does not mask the hider's own view of themselves", async () => {
    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline" },
    });

    const { json } = await apiFetch(baseUrl, "/user", { token: hider.token });
    assert.strictEqual(json.user.activeStatus, "online");
  });

  it("does not mask anyone the setting was not aimed at", async () => {
    const bystander = await createTestUser(`api-peer-bystander-${Date.now()}@test.com`);
    await joinServer(baseUrl, serverId, hider.token, bystander.token);

    const bystanderRequest = await FriendshipService.sendFriendRequest(hider.id, bystander.id);
    await FriendshipService.acceptFriendRequest(bystanderRequest.id, bystander.id);

    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline" },
    });

    const { json } = await apiFetch(baseUrl, `/user/${hider.guid}/profile`, { token: bystander.token });
    assert.strictEqual(json.profile.user.activeStatus, "online");
  });

  it("rejects a status that is not a real one", async () => {
    const { res } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "invisible" },
    });

    assert.strictEqual(res.status, 400);
  });

  it("rejects a volume above the ceiling", async () => {
    const { res } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { volumePercent: 500 },
    });

    assert.strictEqual(res.status, 400);
  });

  it("stores tags, tidied and without duplicates", async () => {
    const { res, json } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { tags: ["  spam ", "Spam", "harassment", ""] },
    });

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(json.peerSetting.tags, ["spam", "harassment"]);

    const { json: listJson } = await apiFetch(baseUrl, "/peer", { token: hider.token });
    assert.deepStrictEqual(listJson.peerSettings[0].tags, ["spam", "harassment"]);
  });

  it("removes the row once the last tag is cleared", async () => {
    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { tags: ["spam"] },
    });

    const { json } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { tags: [] },
    });
    assert.deepStrictEqual(json.peerSetting.tags, []);

    const { json: listJson } = await apiFetch(baseUrl, "/peer", { token: hider.token });
    assert.deepStrictEqual(listJson.peerSettings, []);
  });

  it("rejects too many tags, or tags that are too long or not text", async () => {
    for (const tags of [
      Array.from({ length: MAX_PEER_TAGS + 1 }, (_, index) => `tag${index}`),
      ["x".repeat(MAX_PEER_TAG_LENGTH + 1)],
      [42],
      "spam",
    ]) {
      const { res } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
        method: "PATCH",
        token: hider.token,
        body: { tags },
      });

      assert.strictEqual(res.status, 400, `rejects ${JSON.stringify(tags).slice(0, 40)}`);
    }
  });

  it("delete restores the default and unmasks the viewer", async () => {
    await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "PATCH",
      token: hider.token,
      body: { maskedStatus: "offline" },
    });

    const { res } = await apiFetch(baseUrl, `/peer/${viewer.id}`, {
      method: "DELETE",
      token: hider.token,
    });
    assert.strictEqual(res.status, 200);

    const { json } = await apiFetch(baseUrl, `/user/${hider.guid}/profile`, { token: viewer.token });
    assert.strictEqual(json.profile.user.activeStatus, "online");
  });
});
