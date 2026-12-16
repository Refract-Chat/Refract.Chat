import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, befriend } from "../helpers";

let httpServer: http.Server;
let baseUrl: string;

type TestUser = { id: number; guid: string; username: string; token: string };
let blocker: TestUser;
let blocked: TestUser;
let dmChannelId: number;

async function openDirectMessage(owner: { token: string }, others: { guid: string }[]): Promise<number> {
  const { json } = await apiFetch(baseUrl, "/channel/private", {
    method: "POST",
    token: owner.token,
    body: { userGuids: others.map((other) => other.guid) },
  });
  return json.channel.id;
}

async function block(by: { token: string }, target: { guid: string }) {
  const { res } = await apiFetch(baseUrl, "/friends/block", {
    method: "POST",
    token: by.token,
    body: { blockedGuid: target.guid },
  });
  assert.strictEqual(res.status, 200, "precondition: the block itself succeeds");
}

async function send(from: { token: string }, channelId: number, content = `hello ${Date.now()}`) {
  return apiFetch(baseUrl, `/message/channel/${channelId}`, {
    method: "POST",
    token: from.token,
    body: { content },
  });
}

describe("messaging across a block", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    blocker = await createTestUser(`api-blockmsg-1-${Date.now()}@test.com`);
    blocked = await createTestUser(`api-blockmsg-2-${Date.now()}@test.com`);

    // a direct message can only be opened between friends, and blocking later
    // replaces that friendship - which is how a real blocked DM comes about
    await befriend(blocker.id, blocked.id);
    dmChannelId = await openDirectMessage(blocker, [blocked]);

    const { res } = await send(blocker, dmChannelId, "before the block");
    assert.strictEqual(res.status, 200, "precondition: the conversation works before the block");
  });

  after(() => {
    httpServer.close();
  });

  it("refuses a message from the person who blocked", async () => {
    await block(blocker, blocked);

    const { res, json } = await send(blocker, dmChannelId);

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "messaging_blocked");
  });

  it("refuses a message from the person who was blocked", async () => {
    await block(blocker, blocked);

    // the half that matters most: a block the blocked person can talk through
    // is not a block
    const { res, json } = await send(blocked, dmChannelId);

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "messaging_blocked");
  });

  it("refuses a reaction in the blocked conversation", async () => {
    const { json: sent } = await send(blocked, dmChannelId, "react to this");
    const messageId = sent.message.id;

    await block(blocker, blocked);

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${dmChannelId}/${messageId}/reactions`, {
      method: "PUT",
      token: blocked.token,
      body: { emoji: "\u{1F44D}" },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "messaging_blocked");
  });

  it("refuses editing an earlier message in the blocked conversation", async () => {
    const { json: sent } = await send(blocked, dmChannelId, "original words");

    await block(blocker, blocked);

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${dmChannelId}/${sent.message.id}`, {
      method: "PATCH",
      token: blocked.token,
      body: { content: "new words the blocker would still see" },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "messaging_blocked");
  });

  it("refuses forwarding into the blocked conversation", async () => {
    // somewhere else to forward from
    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: blocked.token,
      body: { name: `blockmsg-forward-${Date.now()}` },
    });
    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${serverJson.server.id}`, {
      token: blocked.token,
    });
    const sourceChannelId = channelsJson.channels.find((channel: any) => channel.type === "SERVER_TEXT").id;

    const { json: source } = await send(blocked, sourceChannelId, "forward me");

    await block(blocker, blocked);

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${sourceChannelId}/${source.message.id}/forward`, {
      method: "POST",
      token: blocked.token,
      body: { targetChannelId: dmChannelId },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "messaging_blocked");
  });

  it("marks the conversation read-only for both people", async () => {
    await block(blocker, blocked);

    for (const viewer of [blocker, blocked]) {
      const { json } = await apiFetch(baseUrl, "/channel/private", { token: viewer.token });
      const dm = json.channels.find((channel: any) => channel.id === dmChannelId);

      assert.ok(dm, "the conversation is still listed - history is kept");
      assert.strictEqual(dm.messagingRefusal, "messaging_blocked");
    }
  });

  it("leaves an unblocked conversation writable and unflagged", async () => {
    const { json } = await apiFetch(baseUrl, "/channel/private", { token: blocked.token });
    const dm = json.channels.find((channel: any) => channel.id === dmChannelId);

    assert.strictEqual(dm.messagingRefusal, null);
  });

  it("once the block is lifted, keeps it closed until they are friends again, saying why", async () => {
    await block(blocker, blocked);

    await apiFetch(baseUrl, `/friends/blocked/${blocked.guid}`, { method: "DELETE", token: blocker.token });

    // the block took the place of their friendship, and "Who can message me" is friends by default
    const refused = await send(blocked, dmChannelId, "back again");
    assert.strictEqual(refused.res.status, 403);
    assert.strictEqual(refused.json.error.code, "messaging_not_allowed");
    const listed = async () =>
      (await apiFetch(baseUrl, "/channel/private", { token: blocker.token })).json.channels.find(
        (channel: any) => channel.id === dmChannelId,
      );
    assert.strictEqual((await listed()).messagingRefusal, "messaging_not_allowed");

    await befriend(blocker.id, blocked.id);
    const { res } = await send(blocked, dmChannelId, "back again");
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await listed()).messagingRefusal, null);
  });

  it("does not silence a group conversation over one blocked pair", async () => {
    const third = await createTestUser(`api-blockmsg-3-${Date.now()}@test.com`);
    await befriend(blocker.id, third.id);

    const groupId = await openDirectMessage(blocker, [blocked, third]);

    await block(blocker, blocked);

    // a block between two members cannot shut the room for everyone else
    const { res } = await send(blocked, groupId, "still here in the group");
    assert.strictEqual(res.status, 200);

    const { json } = await apiFetch(baseUrl, "/channel/private", { token: blocked.token });
    const group = json.channels.find((channel: any) => channel.id === groupId);
    assert.strictEqual(group.messagingRefusal, null);
  });
});
