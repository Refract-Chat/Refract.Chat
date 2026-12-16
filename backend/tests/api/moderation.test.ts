import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";

let httpServer: http.Server;
let baseUrl: string;

let owner: { id: number; guid: string; username: string; token: string };
let peer: { id: number; guid: string; username: string; token: string };
let serverId: number;
let textChannelId: number;

describe("moderation api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser(`api-mod-owner-${Date.now()}@test.com`);
    peer = await createTestUser(`api-mod-peer-${Date.now()}@test.com`);

    const { json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: `moderation-api-${Date.now()}` },
    });
    serverId = json.server.id;
    textChannelId = json.channels.text.id;

    await joinServer(baseUrl, serverId, owner.token, peer.token);
  });

  after(() => {
    httpServer.close();
  });

  it("times a member out, blocks their messages, and hands them the notice until acknowledged", async () => {
    const { res, json } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/members/${peer.guid}/timeout`, {
      method: "POST",
      token: owner.token,
      body: { durationSeconds: 300, message: "take a break" },
    });
    assert.strictEqual(res.status, 200);
    assert.ok(Date.parse(json.timeoutUntil) > Date.now());

    // the member list carries the deadline, so clients can grey out the composer
    const { json: listJson } = await apiFetch(baseUrl, "/server/list", { token: owner.token });
    const member = listJson.servers
      .find((item: any) => item.id === serverId)
      .members.find((m: any) => m.userId === peer.id);
    assert.ok(member.timeoutUntil);

    const { res: sendRes } = await apiFetch(baseUrl, `/message/channel/${textChannelId}`, {
      method: "POST",
      token: peer.token,
      body: { content: "still here" },
    });
    assert.strictEqual(sendRes.status, 403);

    const { json: noticesJson } = await apiFetch(baseUrl, "/moderation/notices", { token: peer.token });
    assert.strictEqual(noticesJson.notices.length, 1);
    const [notice] = noticesJson.notices;
    assert.strictEqual(notice.message, "take a break");

    const { res: ackRes } = await apiFetch(baseUrl, `/moderation/notices/${notice.id}/acknowledge`, {
      method: "POST",
      token: peer.token,
    });
    assert.strictEqual(ackRes.status, 200);

    const { json: afterJson } = await apiFetch(baseUrl, "/moderation/notices", { token: peer.token });
    assert.deepStrictEqual(afterJson.notices, []);

    const { res: againRes } = await apiFetch(baseUrl, `/moderation/notices/${notice.id}/acknowledge`, {
      method: "POST",
      token: peer.token,
    });
    assert.strictEqual(againRes.status, 404);
  });

  it("refuses a member without the permission, and malformed input", async () => {
    const { res } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/members/${owner.guid}/timeout`, {
      method: "POST",
      token: peer.token,
      body: { durationSeconds: 60 },
    });
    assert.strictEqual(res.status, 403);

    const { res: badDuration } = await apiFetch(
      baseUrl,
      `/moderation/servers/${serverId}/members/${peer.guid}/timeout`,
      {
        method: "POST",
        token: owner.token,
        body: { durationSeconds: "soon" },
      },
    );
    assert.strictEqual(badDuration.status, 400);

    // anything but a GUID names nobody, a local id included
    for (const who of ["nobody", String(peer.id)]) {
      const { res: badId } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${who}`, {
        method: "POST",
        token: owner.token,
      });
      assert.strictEqual(badId.status, 404, who);
    }
  });

  it("bans a member out of the list and stops them being invited back", async () => {
    const { res } = await apiFetch(baseUrl, `/moderation/servers/${serverId}/bans/${peer.guid}`, {
      method: "POST",
      token: owner.token,
      body: { message: "bye" },
    });
    assert.strictEqual(res.status, 200);

    const { json: listJson } = await apiFetch(baseUrl, "/server/list", { token: peer.token });
    assert.ok(!listJson.servers.some((item: any) => item.id === serverId));

    const { res: inviteRes, json: inviteJson } = await joinServer(baseUrl, serverId, owner.token, peer.token);
    assert.strictEqual(inviteRes.status, 403);
    assert.strictEqual(inviteJson.error.code, "user_banned");
  });
});
