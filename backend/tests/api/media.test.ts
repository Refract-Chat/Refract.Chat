import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import ConfigLibrary from "../../src/lib/config";
import MediaService, { S3Store } from "../../src/services/media";
import MessageService from "../../src/services/message";
import database from "../../models";
import { generateGuid } from "../../src/lib/utils";
import PermissionService from "../../src/services/permission";
import { channelPermissions } from "@refract-chat/sdk";
import { createTestServer, createTestUser, apiFetch, withEnvironment } from "../helpers";
import { cleanupConfiguredMediaStorage, prepareConfiguredMediaStorage, S3_TEST_ENVIRONMENT } from "../storage";
import { TINY_PNG_DATA_URL } from "../images";
import sharp from "sharp";
import { ATTACHMENT_PLAYBACK_EXTENSION } from "../../src/lib/media";

let httpServer: http.Server;
let baseUrl: string;

function bufferText(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("utf8");
}

async function createTextChannelForUser(baseUrl: string, token: string): Promise<number> {
  const { json: serverJson } = await apiFetch(baseUrl, "/server", {
    method: "POST",
    token,
    body: { name: `media-link-${Date.now()}` },
  });

  return serverJson.channels.text.id;
}

async function linkMessageAttachment(baseUrl: string, token: string, mediaId: number): Promise<any> {
  const channelId = await createTextChannelForUser(baseUrl, token);
  const { res, json } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
    method: "POST",
    token,
    body: {
      content: "",
      mediaIds: [mediaId],
    },
  });

  assert.strictEqual(res.status, 200);
  return json.message.media[0];
}

describe("media api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  it("uploads pending user icon media", async () => {
    const user = await createTestUser("media-user-icon@test.com");

    const { res, json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "user_icon",
        file: TINY_PNG_DATA_URL,
        filename: "icon.png",
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.media.id);
    assert.ok(json.media.guid);
    assert.strictEqual(json.media.url, `/api/v1/media/user_icon/${json.media.guid}`);
  });

  it("does not serve pending message attachment media", async () => {
    const user = await createTestUser("media-attachment@test.com");

    const { res, json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.media.id);
    assert.strictEqual(json.media.url, `/api/v1/media/message_attachment/${json.media.guid}`);

    const mediaResponse = await apiFetch(baseUrl, `/media/message_attachment/${json.media.guid}`, {
      token: user.token,
    });
    assert.strictEqual(mediaResponse.res.status, 404);
  });

  it("serves linked message attachment media with a non-image file", async () => {
    const user = await createTestUser("media-linked-attachment@test.com");

    const { json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    await linkMessageAttachment(baseUrl, user.token, json.media.id);

    const mediaResponse = await apiFetch(baseUrl, `/media/message_attachment/${json.media.guid}`, {
      token: user.token,
    });
    assert.strictEqual(mediaResponse.res.status, 200);
    assert.match(mediaResponse.res.headers.get("content-type") || "", /^application\/octet-stream/);
    assert.strictEqual(bufferText(mediaResponse.buffer), "Hello world");
  });

  it("serves audio and video attachments with their own type so they can be played", async () => {
    const user = await createTestUser("media-playable-attachment@test.com");

    for (const [filename, type] of [
      ["clip.mp4", "video/mp4"],
      ["clip.webm", "video/webm"],
      ["song.mp3", "audio/mpeg"],
    ]) {
      const { json } = await apiFetch(baseUrl, "/media/pending", {
        method: "POST",
        token: user.token,
        body: { mediaType: "message_attachment", file: "data:application/octet-stream;base64,AAAAIGZ0eXA=", filename },
      });
      await linkMessageAttachment(baseUrl, user.token, json.media.id);

      const { res } = await apiFetch(baseUrl, `/media/message_attachment/${json.media.guid}`, { token: user.token });
      assert.strictEqual(res.status, 200, filename);
      assert.strictEqual(res.headers.get("content-type"), type, filename);
      // still never sniffed, sandboxed, and offered as a download when opened directly
      assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
      assert.match(res.headers.get("content-security-policy") || "", /sandbox/);
      assert.match(res.headers.get("content-disposition") || "", /^attachment;/);
    }
  });

  it("authorizes cached playback copies exactly like their original private attachments", async () => {
    const owner = await createTestUser("playback-owner@test.com");
    const outsider = await createTestUser("playback-outsider@test.com");
    const { json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: owner.token,
      body: { mediaType: "message_attachment", file: "data:video/webm;base64,AAAAIGZ0eXA=", filename: "clip.webm" },
    });
    const path = `/media/message_attachment/${json.media.guid}/playback`;
    assert.strictEqual((await apiFetch(baseUrl, path, { token: owner.token })).res.status, 404);
    await linkMessageAttachment(baseUrl, owner.token, json.media.id);
    const media = await MediaService.getById(json.media.id);
    await MediaService.getStoreInstance().save(
      media.mediaType,
      media.storageKey,
      ATTACHMENT_PLAYBACK_EXTENSION,
      Buffer.from("mp4 copy"),
      "playback.mp4",
    );
    assert.strictEqual((await apiFetch(baseUrl, path)).res.status, 401);
    assert.strictEqual((await apiFetch(baseUrl, path, { token: outsider.token })).res.status, 404);
    const result = await apiFetch(baseUrl, path, { token: owner.token });
    assert.strictEqual(result.res.status, 200);
    assert.strictEqual(result.res.headers.get("content-type"), "video/mp4");
    assert.strictEqual(bufferText(result.buffer), "mp4 copy");
    await MediaService.deleteStorageObject(media);
    await assert.rejects(MediaService.openStream(media, ATTACHMENT_PLAYBACK_EXTENSION));
  });

  it("converts an existing WebM attachment into a cached playable MP4", async () => {
    const webm = readFileSync(join(__dirname, "../../../docker/fixtures/playback.webm"));
    const owner = await createTestUser("playback-convert@test.com");
    const { json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: owner.token,
      body: {
        mediaType: "message_attachment",
        file: `data:video/webm;base64,${webm.toString("base64")}`,
        filename: "clip.webm",
      },
    });
    await linkMessageAttachment(baseUrl, owner.token, json.media.id);
    const path = `/media/message_attachment/${json.media.guid}/playback`;
    const first = await apiFetch(baseUrl, path, { token: owner.token });
    assert.strictEqual(first.res.status, 200, bufferText(first.buffer));
    assert.match(bufferText(first.buffer).slice(0, 64), /ftyp/);
    const second = await apiFetch(baseUrl, path, { token: owner.token });
    assert.deepStrictEqual(Buffer.from(second.buffer), Buffer.from(first.buffer));
  });

  it("rejects non-image file uploads for image media types", async () => {
    const user = await createTestUser("media-invalid-image@test.com");

    const { res, json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "user_icon",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "text-as-png.png",
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("rejects raw base64 uploads for image media types", async () => {
    const user = await createTestUser("media-raw-image@test.com");

    const { res, json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "user_icon",
        file: "AAAA",
        filename: "icon.png",
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("rejects malformed base64 uploads", async () => {
    const user = await createTestUser("media-malformed-base64@test.com");

    const { res, json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,not base64",
        filename: "notes.txt",
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("returns 404 for removed media and cleans it up", async () => {
    const user = await createTestUser("media-removed@test.com");

    const { json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    await linkMessageAttachment(baseUrl, user.token, json.media.id);

    const linkedRead = await apiFetch(baseUrl, `/media/message_attachment/${json.media.guid}`, { token: user.token });
    assert.strictEqual(linkedRead.res.status, 200);

    const attachment = await database.MessageMedia.findOne({ where: { mediaId: json.media.id } });
    await MessageService.delete(attachment!.messageId);

    const removedRead = await apiFetch(baseUrl, `/media/message_attachment/${json.media.guid}`, { token: user.token });
    assert.strictEqual(removedRead.res.status, 404);

    const deleted = await MediaService.cleanupUnlinkedMedia(30);
    assert.strictEqual(deleted, 1);
    assert.strictEqual(await database.Media.findByPk(json.media.id), null);
  });

  it("cleans up expired pending media", async () => {
    const user = await createTestUser("media-cleanup-pending@test.com");

    const { json } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    await database.Media.update({ createdAt: new Date(Date.now() - 60 * 60 * 1000) }, { where: { id: json.media.id } });

    const deleted = await MediaService.cleanupUnlinkedMedia(30);
    assert.strictEqual(deleted, 1);
    assert.strictEqual(await database.Media.findByPk(json.media.id), null);
  });

  it("uploads pending user icon media to s3 and returns the API media url", async () => {
    await withEnvironment(S3_TEST_ENVIRONMENT, async () => {
      await prepareConfiguredMediaStorage();

      try {
        const mediaConfig = ConfigLibrary.getMediaConfig();
        assert.strictEqual(mediaConfig.storage, "s3");

        const user = await createTestUser("media-user-icon-s3@test.com");

        const { res, json } = await apiFetch(baseUrl, "/media/pending", {
          method: "POST",
          token: user.token,
          body: {
            mediaType: "user_icon",
            file: TINY_PNG_DATA_URL,
            filename: "icon.png",
          },
        });

        assert.strictEqual(res.status, 200);
        assert.strictEqual(json.success, true);
        assert.ok(json.media.id);
        assert.ok(json.media.guid);
        assert.strictEqual(json.media.url, `/api/v1/media/user_icon/${json.media.guid}`);

        const pendingRead = await apiFetch(baseUrl, `/media/user_icon/${json.media.guid}`);
        assert.strictEqual(pendingRead.res.status, 404);

        const { json: updateJson } = await apiFetch(baseUrl, "/user", {
          method: "PATCH",
          token: user.token,
          body: {
            icon: json.media.id,
          },
        });

        const linkedUrl = updateJson.user.icon.url;
        assert.strictEqual(linkedUrl, `/api/v1/media/user_icon/${json.media.guid}`);

        const objectRes = await fetch(baseUrl.replace("/api/v1", "") + linkedUrl);
        assert.strictEqual(objectRes.status, 200);
        assert.strictEqual(objectRes.headers.get("content-type"), "image/png");

        // stills are re-encoded to drop their metadata, so the bytes differ but the picture is the same
        const objectData = Buffer.from(await objectRes.arrayBuffer());
        const stored = await sharp(objectData).metadata();
        assert.deepStrictEqual([stored.format, stored.width, stored.height], ["png", 1, 1]);
      } finally {
        await cleanupConfiguredMediaStorage();
      }
    });
  });

  it("proxies private s3 attachments without exposing a storage URL", async () => {
    await withEnvironment(S3_TEST_ENVIRONMENT, async () => {
      await prepareConfiguredMediaStorage();
      try {
        const user = await createTestUser("media-s3-private@test.com");
        const { json: uploadJson } = await apiFetch(baseUrl, "/media/pending", {
          method: "POST",
          token: user.token,
          body: {
            mediaType: "message_attachment",
            file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
            filename: "notes.txt",
          },
        });
        const linkedMedia = await linkMessageAttachment(baseUrl, user.token, uploadJson.media.id);
        assert.strictEqual(linkedMedia.url, `/api/v1/media/message_attachment/${uploadJson.media.guid}`);
        const path = `/media/message_attachment/${uploadJson.media.guid}`;
        assert.strictEqual((await apiFetch(baseUrl, path)).res.status, 401);
        const response = await apiFetch(baseUrl, path, { token: user.token, redirect: "manual" });
        assert.strictEqual(response.res.status, 200);
        assert.strictEqual(response.res.headers.get("location"), null);
        assert.strictEqual(response.res.headers.get("cache-control"), "private, no-store");
        assert.strictEqual(bufferText(response.buffer), "Hello world");
        const media = await MediaService.getById(uploadJson.media.id);
        await S3Store.assertPrivateStorage(true);
        const oldPublicUrl = media.storageUrl;
        assert.strictEqual((await fetch(oldPublicUrl)).status, 403);
      } finally {
        await cleanupConfiguredMediaStorage();
      }
    });
  });

  it("requires a fresh session and current private-conversation membership for every attachment read", async () => {
    const owner = await createTestUser("private-owner@test.com");
    const member = await createTestUser("private-member@test.com");
    const outsider = await createTestUser("private-outsider@test.com");
    const channel = await database.Channel.create({
      guid: generateGuid("channel"),
      type: "PRIVATE",
      createdBy: owner.id,
    });
    await database.ChannelMember.bulkCreate([
      { channelId: channel.id, userId: owner.id, role: "ADMIN" },
      { channelId: channel.id, userId: member.id, role: "MEMBER" },
    ]);
    const media = await MediaService.createPendingMedia(
      owner.id,
      "message_attachment",
      Buffer.from("secret"),
      "secret.txt",
    );
    const message = await database.Message.create({
      guid: generateGuid("message"),
      channelId: channel.id,
      createdBy: owner.id,
    });
    await database.MessageMedia.create({ messageId: message.id, mediaId: media.id });
    await MediaService.markMedia([media.id], "linked");
    const path = `/media/message_attachment/${media.guid}`;
    assert.strictEqual((await apiFetch(baseUrl, path)).res.status, 401);
    assert.strictEqual((await apiFetch(baseUrl, path, { token: outsider.token })).res.status, 404);
    const read = await apiFetch(baseUrl, path, { token: member.token });
    assert.strictEqual(read.res.status, 200);
    assert.strictEqual(bufferText(read.buffer), "secret");
    assert.strictEqual(read.res.headers.get("cache-control"), "private, no-store");
    assert.strictEqual(read.res.headers.get("x-content-type-options"), "nosniff");
    await database.ChannelMember.destroy({ where: { channelId: channel.id, userId: member.id } });
    assert.strictEqual((await apiFetch(baseUrl, path, { token: member.token })).res.status, 404);
    await database.UserToken.destroy({ where: { userId: owner.id } });
    assert.strictEqual((await apiFetch(baseUrl, path, { token: owner.token })).res.status, 401);
  });

  it("does not reuse a stale channel-view grant after roles or membership change", async () => {
    const owner = await createTestUser("media-perm-owner@test.com");
    const viewer = await createTestUser("media-perm-viewer@test.com");
    const { json: server } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "private files" },
    });
    const channelId = server.channels.text.id;
    const serverId = server.server.id;
    const role = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
    assert.ok(role);
    const membership = await database.ServerMember.create({ serverId, userId: viewer.id });
    await database.ServerMemberRole.create({
      serverId,
      serverMemberId: membership.id,
      roleId: role.id,
      userId: viewer.id,
    });
    const media = await MediaService.createPendingMedia(
      owner.id,
      "message_attachment",
      Buffer.from("secret"),
      "secret.txt",
    );
    await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: owner.token,
      body: { mediaIds: [media.id] },
    });
    const path = `/media/message_attachment/${media.guid}`;
    await PermissionService.getUserChannelPermissions(channelId, viewer.id);
    assert.strictEqual((await apiFetch(baseUrl, path, { token: viewer.token })).res.status, 200);
    await database.ChannelServerRole.create({
      serverId,
      channelId,
      roleId: role.id,
      allowPermissionMask: "0",
      denyPermissionMask: channelPermissions.view_channel.toString(),
    });
    assert.strictEqual((await apiFetch(baseUrl, path, { token: viewer.token })).res.status, 404);
    await database.ServerMember.destroy({ where: { serverId, userId: viewer.id } });
    await database.ChannelServerRole.destroy({ where: { channelId, roleId: role.id } });
    assert.strictEqual((await apiFetch(baseUrl, path, { token: viewer.token })).res.status, 404);
  });
});
