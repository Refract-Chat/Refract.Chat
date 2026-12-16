import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer, befriend } from "../helpers";

let httpServer: http.Server;
let baseUrl: string;

let user1: { id: number; guid: string; username: string; token: string };
let user2: { id: number; guid: string; username: string; token: string };
let serverId: number;
let channelId: number;

describe("read api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    user1 = await createTestUser(`api-read-1-${Date.now()}@test.com`);
    user2 = await createTestUser(`api-read-2-${Date.now()}@test.com`);

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: `read-api-server-${Date.now()}` },
    });

    serverId = serverJson.server.id;

    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      token: user1.token,
    });

    channelId = channelsJson.channels[0].id;

    // invite user2 to the server so they can attempt to read counts
    await joinServer(baseUrl, serverId, user1.token, user2.token);
  });

  after(() => {
    httpServer.close();
  });

  it("reports the newest unread message per server channel and removes read sources", async () => {
    const { json: first } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "older unread source" },
    });
    const { json: created } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: user1.token,
      body: { serverId, name: "newer-source", type: "SERVER_TEXT" },
    });
    const newerChannelId = created.channel.id;
    const { json: second } = await apiFetch(baseUrl, `/message/channel/${newerChannelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "newer unread source" },
    });
    const { json: summary } = await apiFetch(baseUrl, "/read", { token: user1.token });
    const firstSource = summary.unreadServerSources.find((source: any) => source.channelId === channelId);
    const secondSource = summary.unreadServerSources.find((source: any) => source.channelId === newerChannelId);
    assert.equal(firstSource.serverId, serverId);
    assert.equal(firstSource.lastMessageId, first.message.id);
    assert.equal(secondSource.lastMessageId, second.message.id);
    assert.ok(Number.isFinite(Date.parse(firstSource.lastMessageAt)));
    assert.ok(Date.parse(secondSource.lastMessageAt) >= Date.parse(firstSource.lastMessageAt));
    await apiFetch(baseUrl, `/read/${newerChannelId}/mark-all`, { method: "POST", token: user1.token });
    const { json: after } = await apiFetch(baseUrl, "/read", { token: user1.token });
    assert.deepEqual(
      after.unreadServerSources.map((source: any) => source.channelId),
      [channelId],
    );
  });

  it("keeps muted channels and servers out of unread source metadata", async () => {
    await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "a quiet source" },
    });
    const { json: before } = await apiFetch(baseUrl, "/read", { token: user1.token });
    assert.equal(before.unreadServerSources.length, 1);
    const { res: mutedChannel } = await apiFetch(baseUrl, `/notifications/channel/${channelId}`, {
      method: "PATCH",
      token: user1.token,
      body: { muted: true },
    });
    assert.equal(mutedChannel.status, 200);
    const { json: channelMuted } = await apiFetch(baseUrl, "/read", { token: user1.token });
    assert.equal(channelMuted.unreadCounts[channelId], 1);
    assert.deepEqual(channelMuted.unreadServerSources, []);
    await apiFetch(baseUrl, `/notifications/channel/${channelId}`, {
      method: "PATCH",
      token: user1.token,
      body: { muted: false },
    });
    await apiFetch(baseUrl, `/notifications/server/${serverId}`, {
      method: "PATCH",
      token: user1.token,
      body: { muted: true },
    });
    const { json: serverMuted } = await apiFetch(baseUrl, "/read", { token: user1.token });
    assert.deepEqual(serverMuted.unreadServerSources, []);
  });

  it("should return unread count after user joins and a message is posted", async () => {
    const { json: createMessageJson } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "first message" },
    });

    const messageId = createMessageJson.message.id;

    // user2 now has permission via default role (invited users get default role)
    const { res: readRes, json: readJson } = await apiFetch(baseUrl, `/read/${channelId}`, {
      token: user2.token,
    });

    assert.strictEqual(readRes.status, 200);
    assert.ok(readJson.channelRead);
    assert.strictEqual(readJson.channelRead.channelId, channelId);
    assert.strictEqual(typeof readJson.channelRead.unreadCount, "number");
    assert.strictEqual(readJson.channelRead.unreadCount, 1);

    // mark read to message id
    const { res: updateRes, json: updateJson } = await apiFetch(baseUrl, `/read/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { lastReadMessageId: messageId },
    });

    assert.strictEqual(updateRes.status, 200);
    assert.strictEqual(updateJson.channelRead.unreadCount, 0);
  });

  it("should mark all as read and return 0 counts for channel and server scope", async () => {
    // posted by user2, because a message you sent yourself is never unread to
    // you - see the "does not count the reader's own messages" case below
    await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "another message" },
    });

    const { res: preMarkReadRes, json: preMarkReadJson } = await apiFetch(baseUrl, `/read/${channelId}`, {
      token: user1.token,
    });

    assert.strictEqual(preMarkReadRes.status, 200);
    assert.ok(preMarkReadJson.channelRead.unreadCount >= 1);

    const { res: markRes, json: markJson } = await apiFetch(baseUrl, `/read/${channelId}/mark-all`, {
      method: "POST",
      token: user1.token,
    });

    assert.strictEqual(markRes.status, 200);
    assert.strictEqual(markJson.channelRead.unreadCount, 0);

    const { res: countsRes, json: countsJson } = await apiFetch(baseUrl, `/read?serverId=${serverId}`, {
      token: user1.token,
    });

    assert.strictEqual(countsRes.status, 200);
    assert.strictEqual(countsJson.unreadCounts[channelId], 0);

    const { res: globalCountsRes, json: globalCountsJson } = await apiFetch(baseUrl, "/read", {
      token: user1.token,
    });

    assert.strictEqual(globalCountsRes.status, 200);
    assert.strictEqual(globalCountsJson.unreadCounts[channelId], 0);
  });

  it("should reject read updates when message belongs to another channel", async () => {
    const { json: secondChannelJson } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: user1.token,
      body: { serverId, name: "second-read-channel", type: "SERVER_TEXT" },
    });

    const secondChannelId = secondChannelJson.channel.id;

    const { json: otherMessageJson } = await apiFetch(baseUrl, `/message/channel/${secondChannelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "message in other channel" },
    });

    const otherChannelMessageId = otherMessageJson.message.id;

    const { res, json } = await apiFetch(baseUrl, `/read/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { lastReadMessageId: otherChannelMessageId },
    });

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "message_not_found");
  });

  it("should keep read position monotonic when older message is submitted", async () => {
    const { json: firstMessageJson } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "first chronological message" },
    });

    const { json: secondMessageJson } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "second chronological message" },
    });

    const firstMessageId = firstMessageJson.message.id;
    const secondMessageId = secondMessageJson.message.id;

    const { res: readLatestRes, json: readLatestJson } = await apiFetch(baseUrl, `/read/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { lastReadMessageId: secondMessageId },
    });

    assert.strictEqual(readLatestRes.status, 200);
    const latestReadAt = new Date(readLatestJson.channelRead.lastReadAt).getTime();

    const { res: readOlderRes, json: readOlderJson } = await apiFetch(baseUrl, `/read/${channelId}`, {
      method: "POST",
      token: user1.token,
      body: { lastReadMessageId: firstMessageId },
    });

    assert.strictEqual(readOlderRes.status, 200);
    const afterOlderAttemptReadAt = new Date(readOlderJson.channelRead.lastReadAt).getTime();

    assert.ok(afterOlderAttemptReadAt >= latestReadAt, "lastReadAt should not move backwards");
  });

  it("should aggregate unread counts across all channels in a server", async () => {
    // create a second text channel in the server
    const { json: newChannelJson } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: user1.token,
      body: { serverId, name: "second-channel", type: "SERVER_TEXT" },
    });

    const secondChannelId = newChannelJson.channel.id;

    // all posted by user2, so they are unread for user1 who does the reading
    await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "msg 1 in channel 1" },
    });
    await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "msg 2 in channel 1" },
    });

    // post messages to the second channel (3 messages)
    await apiFetch(baseUrl, `/message/channel/${secondChannelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "msg 1 in channel 2" },
    });
    await apiFetch(baseUrl, `/message/channel/${secondChannelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "msg 2 in channel 2" },
    });
    await apiFetch(baseUrl, `/message/channel/${secondChannelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "msg 3 in channel 2" },
    });

    // initialize read states for both channels by fetching individual states
    const { res: ch1ReadRes, json: ch1ReadJson } = await apiFetch(baseUrl, `/read/${channelId}`, {
      token: user1.token,
    });
    assert.strictEqual(ch1ReadRes.status, 200);
    assert.strictEqual(ch1ReadJson.channelRead.unreadCount, 2);

    const { res: ch2ReadRes, json: ch2ReadJson } = await apiFetch(baseUrl, `/read/${secondChannelId}`, {
      token: user1.token,
    });
    assert.strictEqual(ch2ReadRes.status, 200);
    assert.strictEqual(ch2ReadJson.channelRead.unreadCount, 3);

    // fetch aggregated unread counts scoped to this server
    const { res: serverCountsRes, json: serverCountsJson } = await apiFetch(baseUrl, `/read?serverId=${serverId}`, {
      token: user1.token,
    });

    assert.strictEqual(serverCountsRes.status, 200);
    assert.strictEqual(serverCountsJson.unreadCounts[channelId], 2);
    assert.strictEqual(serverCountsJson.unreadCounts[secondChannelId], 3);

    // verify global read also includes both channels
    const { res: globalRes, json: globalJson } = await apiFetch(baseUrl, "/read", {
      token: user1.token,
    });

    assert.strictEqual(globalRes.status, 200);
    assert.strictEqual(globalJson.unreadCounts[channelId], 2);
    assert.strictEqual(globalJson.unreadCounts[secondChannelId], 3);
  });

  it("should count unread messages in a dm channel via global read", async () => {
    // user1 opens a dm with user2, a friend
    await befriend(user1.id, user2.id);
    const { res: dmRes, json: dmJson } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });
    assert.strictEqual(dmRes.status, 200);
    const dmChannelId = dmJson.channel.id;

    // user2 sends two messages in the dm
    await apiFetch(baseUrl, `/message/channel/${dmChannelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "hey from user2 (1)" },
    });
    await apiFetch(baseUrl, `/message/channel/${dmChannelId}`, {
      method: "POST",
      token: user2.token,
      body: { content: "hey from user2 (2)" },
    });

    // user1 fetches their read state for the dm channel (initializes and counts)
    const { res: dmReadRes, json: dmReadJson } = await apiFetch(baseUrl, `/read/${dmChannelId}`, {
      token: user1.token,
    });
    assert.strictEqual(dmReadRes.status, 200);
    assert.strictEqual(dmReadJson.channelRead.channelId, dmChannelId);
    assert.strictEqual(dmReadJson.channelRead.unreadCount, 2);

    // global read (no serverId) must also include the dm channel
    const { res: globalRes, json: globalJson } = await apiFetch(baseUrl, "/read", {
      token: user1.token,
    });
    assert.strictEqual(globalRes.status, 200);
    assert.strictEqual(globalJson.unreadCounts[dmChannelId], 2);
    assert.ok(globalJson.unreadServerSources.every((source: any) => source.channelId !== dmChannelId));
  });

  it("should deny read access to a channel when role has view_channel denied", async () => {
    // get the member role id for this server
    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
      token: user1.token,
    });
    const memberRole = rolesJson.roles.find((r: any) => r.name === "Member");
    assert.ok(memberRole, "member role must exist");

    // user2 was already invited and has the member role by default
    // verify they have it
    const { json: user2RolesJson } = await apiFetch(baseUrl, `/role/${serverId}/member/${user2.guid}`, {
      token: user1.token,
    });
    assert.ok(
      user2RolesJson.roles.some((r: any) => r.id === memberRole.id),
      "user2 should have member role",
    );

    // create a restricted channel in the server
    const { json: restrictedChannelJson } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: user1.token,
      body: { serverId, name: "restricted-channel", type: "SERVER_TEXT" },
    });
    const restrictedChannelId = restrictedChannelJson.channel.id;

    // verify user2 can currently read it (member role has view_channel by default)
    const { res: preRestrict } = await apiFetch(baseUrl, `/read/${restrictedChannelId}`, {
      token: user2.token,
    });
    assert.strictEqual(preRestrict.status, 200);

    // deny view_channel for the member role on this specific channel
    const { res: overrideRes } = await apiFetch(
      baseUrl,
      `/role/${serverId}/channel/${restrictedChannelId}/role/${memberRole.id}`,
      {
        method: "PATCH",
        token: user1.token,
        body: { deny: { view_channel: true } },
      },
    );
    assert.strictEqual(overrideRes.status, 200);
    await apiFetch(baseUrl, `/message/channel/${restrictedChannelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "invisible unread source" },
    });
    const { json: restrictedSummary } = await apiFetch(baseUrl, "/read", { token: user2.token });
    assert.ok(restrictedSummary.unreadServerSources.every((source: any) => source.channelId !== restrictedChannelId));

    // user2 (member role only) should now be denied
    const { res: user2ReadRes } = await apiFetch(baseUrl, `/read/${restrictedChannelId}`, {
      token: user2.token,
    });
    assert.strictEqual(user2ReadRes.status, 403);

    // user2 should also be denied when trying to mark as read
    const { res: user2PostRes } = await apiFetch(baseUrl, `/read/${restrictedChannelId}/mark-all`, {
      method: "POST",
      token: user2.token,
    });
    assert.strictEqual(user2PostRes.status, 403);

    // user1 (admin role - bypasses channel overrides via server_admin) can still read
    const { res: user1ReadRes } = await apiFetch(baseUrl, `/read/${restrictedChannelId}`, {
      token: user1.token,
    });
    assert.strictEqual(user1ReadRes.status, 200);
  });
});
