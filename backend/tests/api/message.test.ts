import { describe, it, before, after, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { SocketEventType } from "@refract-chat/sdk";

import { createTestServer, createTestUser, apiFetch, withEnvironment, joinServer, befriend } from "../helpers";
import { setupSocketTest, waitForEvent, type SocketTestEnv } from "../socket-helpers";
import database from "../../models";
import { cleanupConfiguredMediaStorage, prepareConfiguredMediaStorage, S3_TEST_ENVIRONMENT } from "../storage";
import { TINY_PNG_DATA_URL } from "../images";
import MediaService, { S3Store } from "../../src/services/media";
import searchService from "../../src/lib/search";

let httpServer: http.Server;
let baseUrl: string;

let user1: { id: number; guid: string; username: string; token: string };
let user2: { id: number; guid: string; username: string; token: string };
let testServerId: number;
let testChannelId: number;

describe("message api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    user1 = await createTestUser("message1@test.com");
    user2 = await createTestUser("message2@test.com");

    // create test server
    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "test server" },
    });

    console.log("Created test server", serverJson);

    testServerId = serverJson.server.id;

    // get default channel
    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });

    console.log("Channels in test server:", channelsJson.channels);
    testChannelId = channelsJson.channels[0].id;
  });

  after(() => {
    httpServer.close();
  });

  it("create message (happy path)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "hello world",
      },
    });

    console.log("Create message response:", { res, json });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.message);
    assert.strictEqual(json.message.content, "hello world");
    assert.strictEqual(json.message.channelId, testChannelId);
    assert.strictEqual(json.message.createdBy, user1.id);
  });

  it("create message with media", async () => {
    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "hello with file",
        mediaIds: [uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.message.media[0].url, uploadJson.media.url);
  });

  it("create attachment-only message", async () => {
    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "",
        mediaIds: [uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.message.content, "");
    assert.strictEqual(json.message.media[0].url, uploadJson.media.url);
  });

  it("deduplicates media ids when creating a message", async () => {
    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "hello with duplicate ids",
        mediaIds: [uploadJson.media.id, uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.message.media.length, 1);
  });

  it("rejects linked media ids when creating another message", async () => {
    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const first = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "first use",
        mediaIds: [uploadJson.media.id],
      },
    });
    assert.strictEqual(first.res.status, 200);

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "second use",
        mediaIds: [uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("rejects media ids owned by another user", async () => {
    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user2.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "wrong owner",
        mediaIds: [uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("rejects attachments without upload_files permission", async () => {
    await joinServer(baseUrl, testServerId, user1.token, user2.token);

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${testServerId}`, {
      token: user1.token,
    });
    const memberRole = rolesJson.roles.find((role: any) => role.name === "Member");
    assert.ok(memberRole, "member role must exist");

    const overrideRes = await apiFetch(
      baseUrl,
      `/role/${testServerId}/channel/${testChannelId}/role/${memberRole.id}`,
      {
        method: "PATCH",
        token: user1.token,
        body: { deny: { upload_files: true } },
      },
    );
    assert.strictEqual(overrideRes.res.status, 200);

    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user2.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user2.token,
      body: {
        content: "cannot attach",
        mediaIds: [uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("creates a message with protected s3 media even when its stored URL is legacy public", async () => {
    await withEnvironment(S3_TEST_ENVIRONMENT, async () => {
      await prepareConfiguredMediaStorage();

      try {
        const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
          method: "POST",
          token: user1.token,
          body: {
            mediaType: "message_attachment",
            file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
            filename: "notes.txt",
          },
        });

        const media = await MediaService.getById(uploadJson.media.id);
        const legacyPublicUrl = S3Store.getPublicUrl(media.mediaType, media.guid, media.extension);
        await media.update({ storageUrl: legacyPublicUrl });

        const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
          method: "POST",
          token: user1.token,
          body: {
            content: "hello with s3 file",
            mediaIds: [uploadJson.media.id],
          },
        });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(json.success, true);
        assert.ok(json.message.media[0].url.startsWith("/api/v1/media/message_attachment/media:"));
        assert.strictEqual(json.message.media[0].url, uploadJson.media.url);
        assert.notStrictEqual(json.message.media[0].url, legacyPublicUrl);
        const attachmentPath = json.message.media[0].url.replace(/^\/api\/v1/, "");
        assert.strictEqual((await apiFetch(baseUrl, attachmentPath)).res.status, 401);
        assert.strictEqual((await apiFetch(baseUrl, attachmentPath, { token: user2.token })).res.status, 404);
        const authorized = await apiFetch(baseUrl, attachmentPath, { token: user1.token, redirect: "manual" });
        assert.strictEqual(authorized.res.status, 200);
        assert.strictEqual(authorized.res.headers.get("location"), null);
        assert.strictEqual(Buffer.from(authorized.buffer).toString("utf8"), "Hello world");
        assert.strictEqual((await fetch(legacyPublicUrl)).status, 403);
      } finally {
        await cleanupConfiguredMediaStorage();
      }
    });
  });

  it("rejects non-attachment media ids when creating a message", async () => {
    const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "user_icon",
        file: TINY_PNG_DATA_URL,
        filename: "icon.png",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "hello with wrong media",
        mediaIds: [uploadJson.media.id],
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("create message without auth (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      body: {
        content: "unauthorized message",
      },
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });

  it("create empty message (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "   ",
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "content_required");
  });

  it("create message in inaccessible channel (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user2.token,
      body: {
        content: "no access",
      },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("edit own message (happy path)", async () => {
    // create message
    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "original content",
      },
    });

    console.log("Created message:", createJson);

    const messageId = createJson.message.id;

    // edit message
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
      method: "PATCH",
      token: user1.token,
      body: { content: "edited content" },
    });

    console.log("Edited message response:", { res, json });

    assert.strictEqual(res.status, 200);
    assert.ok(json.message);
    assert.strictEqual(json.message.content, "edited content");
  });

  it("isEdited property toggles when message is edited", async () => {
    // create message
    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "original content",
      },
    });

    const messageId = createJson.message.id;
    assert.strictEqual(createJson.message.isEdited, false, "isEdited should be false initially");

    // edit message
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
      method: "PATCH",
      token: user1.token,
      body: { content: "edited content" },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.message.isEdited, true, "isEdited should be true after editing");
    assert.strictEqual(json.message.content, "edited content");
  });

  it("edit someone else's message without perms (should fail)", async () => {
    // add user2 as regular member
    await apiFetch(baseUrl, `/server/${testServerId}/member/${user2.id}`, {
      method: "POST",
      token: user1.token,
    });

    // create message as user1
    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "user1 message",
      },
    });
    const messageId = createJson.message.id;

    // try to edit as user2 (no permissions)
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
      method: "PATCH",
      token: user2.token,
      body: { content: "hacked" },
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("edit message with empty content (should fail)", async () => {
    // create a message first
    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "original",
      },
    });
    const messageId = createJson.message.id;

    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
      method: "PATCH",
      token: user1.token,
      body: { content: "" },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "content_required");
  });

  it("delete own message (happy path)", async () => {
    // create message
    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "to be deleted",
      },
    });

    console.log("Created message:", createJson);

    const messageId = createJson.message.id;

    // delete message
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
      method: "DELETE",
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
  });

  it("delete someone else's message without perms (should fail)", async () => {
    // create message as user1
    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: {
        content: "protected message",
      },
    });
    const messageId = createJson.message.id;

    // try to delete as user2 (no permissions)
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
      method: "DELETE",
      token: user2.token,
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("delete non-existent message (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/999999`, {
      method: "DELETE",
      token: user1.token,
    });

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "message_not_found");
  });

  it("invalid message id (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/invalid`, {
      method: "PATCH",
      token: user1.token,
      body: { content: "test" },
    });

    console.log("Response for invalid message id:", { res, json });

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "message_not_found");
  });

  it("get messages around returns nearest newer messages, not newest tail", async () => {
    const messageIds: number[] = [];

    for (let i = 1; i <= 60; i++) {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
        method: "POST",
        token: user1.token,
        body: {
          content: `around-seq-${i}`,
        },
      });

      assert.strictEqual(res.status, 200);
      messageIds.push(json.message.id);
    }

    const targetMessageId = messageIds[19]; // around-seq-20
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/around/${targetMessageId}`, {
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    const contents = json.items.map((item: any) => item.content);

    assert.ok(contents.includes("around-seq-20"), "target message should be present");
    assert.ok(contents.includes("around-seq-21"), "nearest newer message should be included");
    assert.ok(contents.includes("around-seq-19"), "nearest older message should be included");
  });

  it("finds a message by its GUID, for a link, only for someone who can read it", async () => {
    const send = async (token: string, channelId: number, content: string) =>
      (await apiFetch(baseUrl, `/message/channel/${channelId}`, { method: "POST", token, body: { content } })).json
        .message;
    const locate = (token: string, guid: string) =>
      apiFetch(baseUrl, `/message/guid/${encodeURIComponent(guid)}`, { token });
    const assertNotFound = async (answer: Promise<{ res: any; json: any }>, label: string) => {
      const { res, json } = await answer;
      assert.strictEqual(res.status, 404, label);
      assert.strictEqual(json.error.code, "message_not_found", label);
    };

    const sent = await send(user1.token, testChannelId, "link me");
    const found = await locate(user1.token, sent.guid);
    assert.strictEqual(found.res.status, 200, JSON.stringify(found.json));
    assert.deepStrictEqual(
      { messageId: found.json.messageId, channelId: found.json.channelId, serverId: found.json.serverId },
      { messageId: sent.id, channelId: testChannelId, serverId: testServerId },
    );
    assert.strictEqual(found.json.content, undefined, "only where it is, never what it says");

    // someone outside the server learns no more than from a GUID naming nothing
    await assertNotFound(locate(user2.token, sent.guid), "outsider");
    await assertNotFound(
      locate(user1.token, `${sent.guid.slice(0, sent.guid.lastIndexOf(":") + 1)}${randomUUID()}`),
      "unknown",
    );
    await assertNotFound(locate(user1.token, "not-a-guid"), "malformed");
    // being an instance admin is no way past a channel's permissions here either
    const admin = await createTestUser("message-link-admin@test.com");
    await database.User.update({ instanceRole: "ADMIN" }, { where: { id: admin.id } });
    await assertNotFound(locate(admin.token, sent.guid), "admin");

    // a conversation deleted for yourself stays deleted, while the other person keeps it
    await befriend(user1.id, user2.id);
    const conversation = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });
    const direct = await send(user2.token, conversation.json.channel.id, "in private");
    const before = await locate(user1.token, direct.guid);
    assert.strictEqual(before.res.status, 200);
    assert.strictEqual(before.json.serverId, null);
    await apiFetch(baseUrl, `/channel/private/${conversation.json.channel.id}/history`, {
      method: "DELETE",
      token: user1.token,
    });
    await assertNotFound(locate(user1.token, direct.guid), "deleted for themselves");
    assert.strictEqual((await locate(user2.token, direct.guid)).res.status, 200);
  });

  describe("paging through messages sharing a millisecond", () => {
    const at = new Date(Date.now() - 60_000);
    let ids: number[];

    beforeEach(async () => {
      // a burst in one millisecond, as a bot or a bulk federation apply writes them
      const rows = await database.Message.bulkCreate(
        Array.from({ length: 6 }, (_, index) => ({
          channelId: testChannelId,
          createdBy: user1.id,
          content: `same-ms-${index}`,
          guid: `same-ms-${index}-${at.getTime()}`,
          createdAt: at,
          updatedAt: at,
        })),
      );
      ids = rows.map((row: any) => row.id).sort((a: number, b: number) => a - b);
    });

    const page = (query: string) =>
      apiFetch(baseUrl, `/message/channel/${testChannelId}?${query}`, { token: user1.token }).then(({ res, json }) => {
        assert.strictEqual(res.status, 200, JSON.stringify(json));
        return json.items.map((item: any) => item.id);
      });

    it("continues older from a message's own id, skipping none that share its time", async () => {
      const first = await page(`limit=2&beforeTimestamp=${at.getTime() + 1}`);
      assert.deepStrictEqual(first, [ids[5], ids[4]]);
      const next = await page(`limit=2&beforeTimestamp=${at.getTime()}&beforeId=${ids[4]}`);
      assert.deepStrictEqual(next, [ids[3], ids[2]]);
    });

    it("continues newer from a message's own id, skipping none that share its time", async () => {
      const newer = await page(`limit=100&afterTimestamp=${at.getTime()}&afterId=${ids[1]}`);
      // the channel's own messages from setting it up are newer still
      assert.deepStrictEqual(
        newer.filter((id: number) => ids.includes(id)),
        [ids[5], ids[4], ids[3], ids[2]],
      );
    });

    it("keeps a jumped-to message's neighbours that share its time", async () => {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/around/${ids[2]}`, {
        token: user1.token,
      });
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(
        json.items.map((item: any) => item.id).filter((id: number) => ids.includes(id)),
        ids,
      );
    });
  });

  describe("message search", () => {
    const send = (channelId: number, content: string) =>
      apiFetch(baseUrl, `/message/channel/${channelId}`, { method: "POST", token: user1.token, body: { content } });

    it("search messages in channel (happy path)", async () => {
      await send(testChannelId, "the quick brown fox jumps");
      await send(testChannelId, "hello world message");
      await send(testChannelId, "another quick message here");
      // indexing runs in the background after the message is sent
      await searchService.idle();

      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=quick`, {
        token: user1.token,
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.success, true);
      assert.strictEqual(json.query, "quick");
      assert.strictEqual(json.items.length, 2);
      assert.strictEqual(json.estimatedTotal, 2);
      // newest first by default
      assert.deepStrictEqual(
        json.items.map((item: any) => item.message.content),
        ["another quick message here", "the quick brown fox jumps"],
      );
      const [first] = json.items;
      assert.strictEqual(first.message.author.id, user1.id);
      assert.strictEqual(first.message.serverId, testServerId);
      assert.strictEqual(typeof first.channelName, "string");
      assert.deepStrictEqual(first.matches, [{ start: 8, length: 5 }]);
    });

    it("search messages — only returns results from the specified channel", async () => {
      const { json: server2Json } = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: user1.token,
        body: { name: "second server" },
      });
      const { json: channels2Json } = await apiFetch(baseUrl, `/channel/server/${server2Json.server.id}`, {
        token: user1.token,
      });
      const otherChannelId = channels2Json.channels[0].id;

      await send(testChannelId, "unique-term in channel one");
      await send(otherChannelId, "unique-term in channel two");
      await searchService.idle();

      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=unique-term`, {
        token: user1.token,
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.items.length, 1);
      assert.ok(json.items[0].message.content.includes("channel one"));
    });

    it("search messages follows edits and deletes", async () => {
      const { json: kept } = await send(testChannelId, "draft wording");
      const { json: gone } = await send(testChannelId, "draft to delete");
      await apiFetch(baseUrl, `/message/channel/${testChannelId}/${kept.message.id}`, {
        method: "PATCH",
        token: user1.token,
        body: { content: "final wording" },
      });
      await apiFetch(baseUrl, `/message/channel/${testChannelId}/${gone.message.id}`, {
        method: "DELETE",
        token: user1.token,
      });
      await searchService.idle();

      const search = async (q: string) =>
        (await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=${q}`, { token: user1.token })).json;

      assert.strictEqual((await search("draft")).items.length, 0);
      const final = await search("final");
      assert.strictEqual(final.items.length, 1);
      assert.strictEqual(final.items[0].message.id, kept.message.id);
    });

    it("search messages hides a message the index still has but the database no longer does", async () => {
      const { json } = await send(testChannelId, "stale entry");
      await searchService.idle();
      // deleted behind the index's back, as a missed write would leave it
      await database.Message.destroy({ where: { id: json.message.id } });

      const { json: result } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=stale`, {
        token: user1.token,
      });
      assert.strictEqual(result.items.length, 0);
    });

    it("search messages skips hidden messages", async () => {
      const { json } = await send(testChannelId, "moderated remark");
      await searchService.idle();
      await database.Message.update({ hiddenReason: "ban", hiddenAt: new Date() }, { where: { id: json.message.id } });

      const { json: result } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=moderated`, {
        token: user1.token,
      });
      assert.strictEqual(result.items.length, 0);
    });

    it("search messages needs view access to the channel", async () => {
      await send(testChannelId, "members only");
      await searchService.idle();

      // user2 is not in the server
      const { res } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=members`, {
        token: user2.token,
      });
      assert.strictEqual(res.status, 403);
    });

    it("search messages without query (should fail)", async () => {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search`, {
        token: user1.token,
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "search_query_required");
    });

    it("search messages rejects an out of range page", async () => {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=hello&limit=500`, {
        token: user1.token,
      });

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error.code, "invalid_parameters");
    });

    it("search messages without auth (should fail)", async () => {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=hello`);

      assert.strictEqual(res.status, 401);
      assert.strictEqual(json.error.code, "unauthorized");
    });

    it("search messages — no results returns empty array", async () => {
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/search?q=xyzzy-no-match-ever`, {
        token: user1.token,
      });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.items));
      assert.strictEqual(json.items.length, 0);
    });
  });

  it("returns message timestamps as epoch milliseconds", async () => {
    // sequelize hands back Date instances, which JSON-serialise to iso strings.
    // clients compare these numerically (ordering, pagination, message grouping),
    // so every message-returning endpoint must emit epoch milliseconds
    const assertEpochMs = (message: any, label: string) => {
      assert.strictEqual(typeof message.createdAt, "number", `${label} createdAt should be a number`);
      assert.strictEqual(typeof message.updatedAt, "number", `${label} updatedAt should be a number`);
      assert.ok(message.createdAt > 0, `${label} createdAt should be a positive epoch value`);
    };

    const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "timestamp shape" },
    });
    assertEpochMs(createJson.message, "created message");

    const { json: listJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      token: user1.token,
    });
    assert.ok(listJson.items.length > 0);
    listJson.items.forEach((item: any) => assertEpochMs(item, "listed message"));

    const { json: aroundJson } = await apiFetch(
      baseUrl,
      `/message/channel/${testChannelId}/around/${createJson.message.id}`,
      { token: user1.token },
    );
    assert.ok(aroundJson.items.length > 0);
    aroundJson.items.forEach((item: any) => assertEpochMs(item, "around message"));
  });

  describe("message pinning", () => {
    it("pin a message and list pins (happy path)", async () => {
      // create a message
      const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
        method: "POST",
        token: user1.token,
        body: { content: "message to pin" },
      });
      const messageId = createJson.message.id;

      // pin the message
      const { res: pinRes, json: pinJson } = await apiFetch(
        baseUrl,
        `/message/channel/${testChannelId}/pin/${messageId}`,
        {
          method: "POST",
          token: user1.token,
        },
      );

      assert.strictEqual(pinRes.status, 200);
      assert.strictEqual(pinJson.success, true);
      assert.ok(pinJson.pin);
      assert.strictEqual(pinJson.pin.channelId, testChannelId);
      assert.strictEqual(pinJson.pin.messageId, messageId);
      assert.strictEqual(pinJson.pin.createdBy, user1.id);

      // list pinned messages
      const { res: listRes, json: listJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/pins`, {
        token: user1.token,
      });

      assert.strictEqual(listRes.status, 200);
      assert.ok(listJson.pins);
      assert.strictEqual(listJson.pins.length, 1);
      assert.strictEqual(listJson.pins[0].message.content, "message to pin");
      assert.ok(listJson.pins[0].pinnedBy);
    });

    it("list empty pins", async () => {
      // list pinned messages when there are none
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/pins`, {
        token: user1.token,
      });

      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(json.pins));
      assert.strictEqual(json.pins.length, 0);
    });

    it("deleting a pinned message removes its pin, and pins left from before are not listed", async () => {
      const { json: createJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
        method: "POST",
        token: user1.token,
        body: { content: "pinned then deleted" },
      });
      const messageId = createJson.message.id;
      await apiFetch(baseUrl, `/message/channel/${testChannelId}/pin/${messageId}`, {
        method: "POST",
        token: user1.token,
      });

      const { res: deleteRes } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/${messageId}`, {
        method: "DELETE",
        token: user1.token,
      });
      assert.strictEqual(deleteRes.status, 200);
      assert.strictEqual(await database.ChannelPin.count({ where: { messageId } }), 0);

      // a pin whose message was deleted before deletion removed pins (the clients crashed on its null message).
      // Migrated databases have no foreign key here; the schema these tests build from the models does.
      await database.sequelize.query("PRAGMA foreign_keys = OFF");
      try {
        await database.ChannelPin.create({ channelId: testChannelId, messageId, createdBy: user1.id });
      } finally {
        await database.sequelize.query("PRAGMA foreign_keys = ON");
      }
      const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}/pins`, {
        token: user1.token,
      });
      assert.strictEqual(res.status, 200);
      assert.deepEqual(json.pins, []);
    });
  });
});

describe("message polls", () => {
  let owner: { id: number; guid: string; username: string; token: string };
  let member: { id: number; guid: string; username: string; token: string };
  let serverId: number;
  let channelId: number;

  const lunch = {
    question: "Where  should we get   lunch?",
    options: ["Tacos", "Ramen", "", "Pizza"],
    allowMultiple: false,
    chartType: "pie",
    durationSeconds: 3600,
  };

  const postPoll = (token: string, body: any, inChannel = channelId) =>
    apiFetch(baseUrl, `/message/channel/${inChannel}/poll`, { method: "POST", token, body });
  const vote = (token: string, messageId: number, optionIds: number[]) =>
    apiFetch(baseUrl, `/message/channel/${channelId}/${messageId}/poll/votes`, {
      method: "PUT",
      token,
      body: { optionIds },
    });
  const pollIn = async (token: string, messageId: number) => {
    const { json } = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token });
    return json.items.find((item: any) => item.id === messageId)?.poll;
  };
  // gives the member only these channel permissions, in place of the Member role
  const restrictMember = async (name: string, defaultChannelPermissions: Record<string, boolean>) => {
    const { json } = await apiFetch(baseUrl, `/role/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name, defaultChannelPermissions },
    });
    await apiFetch(baseUrl, `/role/${serverId}/member/${member.guid}`, {
      method: "PUT",
      token: owner.token,
      body: { roleIds: [json.role.id] },
    });
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    owner = await createTestUser("poll-owner@test.com");
    member = await createTestUser("poll-member@test.com");

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "poll server" },
    });
    serverId = serverJson.server.id;
    await joinServer(baseUrl, serverId, owner.token, member.token);

    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: owner.token });
    channelId = channelsJson.channels.find((channel: any) => channel.type === "SERVER_TEXT").id;
  });

  it("posts a poll as a message carrying it, tidied", async () => {
    const before = Date.now();
    const { res, json } = await postPoll(member.token, lunch);
    assert.strictEqual(res.status, 200, JSON.stringify(json));

    const { message } = json;
    assert.strictEqual(message.content, "Poll: Where should we get lunch?");
    assert.strictEqual(message.poll.question, "Where should we get lunch?");
    assert.deepStrictEqual(
      message.poll.options,
      ["Tacos", "Ramen", "Pizza"].map((text, index) => ({ id: index + 1, text, votes: 0, me: false })),
      "blank answers are dropped and the rest numbered in order",
    );
    assert.strictEqual(message.poll.allowMultiple, false);
    assert.strictEqual(message.poll.chartType, "pie");
    assert.strictEqual(message.poll.totalVoters, 0);
    assert.strictEqual(message.poll.createdBy, member.id);
    const endsAt = Date.parse(message.poll.endsAt);
    assert.ok(endsAt >= before + 3600_000 && endsAt <= Date.now() + 3600_000);

    // and it comes back with the channel's history
    assert.strictEqual((await pollIn(owner.token, message.id)).question, "Where should we get lunch?");
  });

  it("refuses a poll that asks nothing, offers too little, or runs too long", async () => {
    const refused = [
      { ...lunch, question: "   " },
      { ...lunch, question: "x".repeat(301) },
      { ...lunch, options: ["Only one", " "] },
      { ...lunch, options: Array.from({ length: 9 }, (_, index) => `Answer ${index}`) },
      { ...lunch, options: ["Tacos", "tacos"] },
      { ...lunch, options: ["Tacos", "y".repeat(81)] },
      { ...lunch, options: ["Tacos", 7] },
      { ...lunch, chartType: "donut" },
      { ...lunch, allowMultiple: "yes" },
      { ...lunch, durationSeconds: 30 },
      { ...lunch, durationSeconds: 31 * 24 * 3600 },
      { ...lunch, durationSeconds: 90.5 },
    ];
    for (const body of refused) {
      const { res, json } = await postPoll(owner.token, body);
      assert.strictEqual(res.status, 400, JSON.stringify(body));
      assert.strictEqual(json.error.code, "invalid_parameters");
    }

    const { json } = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: owner.token });
    assert.strictEqual(json.items.length, 0, "nothing refused was posted");
  });

  it("goes in group chats but not one-to-one conversations", async () => {
    const third = await createTestUser("poll-third@test.com");
    for (const peer of [member, third]) {
      await befriend(owner.id, peer.id);
    }
    const conversation = async (userGuids: string[]) =>
      (await apiFetch(baseUrl, "/channel/private", { method: "POST", token: owner.token, body: { userGuids } })).json
        .channel.id;

    const direct = await postPoll(owner.token, lunch, await conversation([member.guid]));
    assert.strictEqual(direct.res.status, 400);
    assert.strictEqual(direct.json.error.code, "polls_not_allowed");

    const group = await postPoll(owner.token, lunch, await conversation([member.guid, third.guid]));
    assert.strictEqual(group.res.status, 200, JSON.stringify(group.json));
    assert.ok(group.json.message.poll);
  });

  it("needs create_polls to post one and add_reactions to vote", async () => {
    const { json } = await postPoll(owner.token, lunch);
    const messageId = json.message.id;

    // can talk but not poll or react
    await restrictMember("talker", { view_channel: true, send_messages: true });
    assert.strictEqual((await postPoll(member.token, lunch)).res.status, 403);
    assert.strictEqual((await vote(member.token, messageId, [1])).res.status, 403);

    // an announcements-style role: cannot post, but can still vote
    await restrictMember("reader", { view_channel: true, add_reactions: true });
    assert.strictEqual((await postPoll(member.token, lunch)).res.status, 403);
    assert.strictEqual((await vote(member.token, messageId, [1])).res.status, 200);
  });

  it("tallies votes anonymously and lets people change or take back theirs", async () => {
    const { json } = await postPoll(owner.token, lunch);
    const messageId = json.message.id;

    const first = await vote(member.token, messageId, [2]);
    assert.strictEqual(first.res.status, 200, JSON.stringify(first.json));
    assert.deepStrictEqual(
      first.json.poll.options.map((option: any) => [option.votes, option.me]),
      [
        [0, false],
        [1, true],
        [0, false],
      ],
    );
    assert.strictEqual(first.json.poll.totalVoters, 1);

    // others see the count, but not as theirs
    const ownerView = await pollIn(owner.token, messageId);
    assert.deepStrictEqual(
      ownerView.options.map((option: any) => [option.votes, option.me]),
      [
        [0, false],
        [1, false],
        [0, false],
      ],
    );
    assert.strictEqual(JSON.stringify(ownerView).includes(String(member.username)), false);

    const changed = await vote(member.token, messageId, [3]);
    assert.deepStrictEqual(
      changed.json.poll.options.map((option: any) => option.votes),
      [0, 0, 1],
    );

    const withdrawn = await vote(member.token, messageId, []);
    assert.strictEqual(withdrawn.res.status, 200);
    assert.strictEqual(withdrawn.json.poll.totalVoters, 0);
    assert.ok(withdrawn.json.poll.options.every((option: any) => option.votes === 0 && !option.me));
  });

  it("takes several answers only when the poll allows them, counting each voter once", async () => {
    const single = (await postPoll(owner.token, lunch)).json.message.id;
    const multiple = (await postPoll(owner.token, { ...lunch, allowMultiple: true })).json.message.id;

    const tooMany = await vote(member.token, single, [1, 2]);
    assert.strictEqual(tooMany.res.status, 400);
    const unknown = await vote(member.token, single, [9]);
    assert.strictEqual(unknown.res.status, 400);
    const malformed = await vote(member.token, single, ["1"] as any);
    assert.strictEqual(malformed.res.status, 400);

    await vote(owner.token, multiple, [1, 3]);
    const { json } = await vote(member.token, multiple, [1, 2, 2]);
    assert.deepStrictEqual(
      json.poll.options.map((option: any) => option.votes),
      [2, 1, 1],
    );
    assert.strictEqual(json.poll.totalVoters, 2, "four votes from two people");
  });

  it("ends early for its creator or a moderator only, and then takes no votes", async () => {
    const { json } = await postPoll(owner.token, lunch);
    const messageId = json.message.id;
    const endPoll = (token: string) =>
      apiFetch(baseUrl, `/message/channel/${channelId}/${messageId}/poll/end`, { method: "POST", token });

    assert.strictEqual((await endPoll(member.token)).res.status, 403);
    await vote(member.token, messageId, [1]);

    const ended = await endPoll(owner.token);
    assert.strictEqual(ended.res.status, 200);
    assert.ok(Date.parse(ended.json.poll.endsAt) <= Date.now());
    assert.strictEqual(ended.json.poll.options[0].votes, 1, "the result stands");

    const late = await vote(member.token, messageId, [2]);
    assert.strictEqual(late.res.status, 409);
    assert.strictEqual(late.json.error.code, "poll_closed");
  });

  it("cannot be edited, and goes with its message", async () => {
    const { json } = await postPoll(owner.token, lunch);
    const messageId = json.message.id;
    await vote(member.token, messageId, [1]);

    const edit = await apiFetch(baseUrl, `/message/channel/${channelId}/${messageId}`, {
      method: "PATCH",
      token: owner.token,
      body: { content: "Poll: something else entirely" },
    });
    assert.strictEqual(edit.res.status, 403);

    const removed = await apiFetch(baseUrl, `/message/channel/${channelId}/${messageId}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.strictEqual(removed.res.status, 200);
    assert.strictEqual(await database.Poll.count(), 0);
    assert.strictEqual(await database.PollVote.count(), 0);
  });

  describe("live tallies", () => {
    let env: SocketTestEnv;

    beforeEach(async () => {
      env = await setupSocketTest(2);
    });

    afterEach(async () => {
      await env.cleanup();
    });

    it("tell the channel the counts, and only the voter what they picked", async () => {
      const [creator, voter] = env.users;
      const textChannelId = env.createdServer.channels.text.id;
      const { json } = await apiFetch(env.baseUrl, `/message/channel/${textChannelId}/poll`, {
        method: "POST",
        token: creator.token,
        body: lunch,
      });
      assert.strictEqual(json.success, true, JSON.stringify(json));

      const seenByCreator = waitForEvent(creator.socket, SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED);
      const seenByVoter = waitForEvent(voter.socket, SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED);
      await apiFetch(env.baseUrl, `/message/channel/${textChannelId}/${json.message.id}/poll/votes`, {
        method: "PUT",
        token: voter.token,
        body: { optionIds: [2] },
      });

      const [creatorEvent, voterEvent] = await Promise.all([seenByCreator, seenByVoter]);
      for (const event of [creatorEvent, voterEvent]) {
        assert.strictEqual(event.messageId, json.message.id);
        assert.strictEqual(event.totalVoters, 1);
        assert.deepStrictEqual(
          event.options.map((option: any) => option.votes),
          [0, 1, 0],
        );
      }
      assert.strictEqual(creatorEvent.myOptionIds, undefined, "nobody else learns who chose what");
      assert.deepStrictEqual(voterEvent.myOptionIds, [2]);
    });
  });
});
