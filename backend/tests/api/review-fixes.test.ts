import { after, before, describe, it } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";
import { access } from "node:fs/promises";
import {
  combineChannelPermissions,
  hasChannelPermission,
  serializePermissions,
  MAX_SERVER_NAME_LENGTH,
  MAX_SERVER_DESCRIPTION_LENGTH,
  MESSAGE_PAGE_SIZE,
} from "@refract-chat/sdk";
import database from "../../models";
import MediaService, { LocalStore } from "../../src/services/media";
import MessageService from "../../src/services/message";
import PermissionService from "../../src/services/permission";
import ServerService from "../../src/services/server";
import UserService from "../../src/services/user";
import { generateGuid } from "../../src/lib/utils";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { TINY_PNG } from "../images";

describe("review permission and cleanup regressions", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());

  it("requires viewing access for hidden-channel messages, replies, reactions, pins, polls, voice and forwards", async () => {
    const owner = await createTestUser("review-owner@test.com");
    const member = await createTestUser("review-member@test.com");
    const created = await ServerService.create({ name: "review server", createdBy: owner.id });
    const serverId = created.server.id;
    const visibleId = created.channels.text.id;
    const hidden = await database.Channel.create({
      serverId,
      type: "SERVER_TEXT",
      guid: generateGuid("channel"),
      name: "hidden",
    });
    const role = await database.ServerRole.create({
      guid: generateGuid("role"),
      serverId,
      name: "actions",
      position: 10,
      serverPermissionMask: "0",
      defaultChannelPermissionMask: serializePermissions(
        combineChannelPermissions(
          "view_channel",
          "send_messages",
          "add_reactions",
          "manage_pins",
          "create_polls",
          "connect",
        ),
      ),
    });
    const membership = await database.ServerMember.create({ serverId, userId: member.id });
    await database.ServerMemberRole.create({
      serverId,
      serverMemberId: membership.id,
      userId: member.id,
      roleId: role.id,
    });
    await database.ChannelServerRole.create({
      serverId,
      channelId: hidden.id,
      roleId: role.id,
      allowPermissionMask: "0",
      denyPermissionMask: serializePermissions(combineChannelPermissions("view_channel")),
    });
    const secret = await MessageService.create({ channelId: hidden.id, createdBy: owner.id, content: "private text" });
    const visible = await MessageService.create({ channelId: visibleId, createdBy: owner.id, content: "public text" });
    const permissions = await PermissionService.getUserChannelPermissions(hidden.id, member.id);
    assert.equal(hasChannelPermission(permissions, "view_channel"), false);
    assert.equal(hasChannelPermission(permissions, "send_messages"), true);
    const attempts = [
      {
        path: `/message/channel/${hidden.id}`,
        method: "POST",
        body: { content: "probe", replyToMessageId: secret.id },
      },
      { path: `/message/channel/${hidden.id}/${secret.id}/reactions`, method: "PUT", body: { emoji: "😀" } },
      { path: `/message/channel/${hidden.id}/pin/${secret.id}`, method: "POST" },
      { path: `/message/channel/${hidden.id}/pin/${secret.id}`, method: "DELETE" },
      { path: `/message/channel/${hidden.id}/poll`, method: "POST", body: {} },
      { path: `/livekit/token/${hidden.id}`, method: "GET" },
      {
        path: `/message/channel/${visibleId}/${visible.id}/forward`,
        method: "POST",
        body: { targetChannelId: hidden.id },
      },
    ];
    for (const attempt of attempts) {
      const { res } = await apiFetch(baseUrl, attempt.path, { ...attempt, token: member.token });
      assert.equal(res.status, 403, attempt.path);
    }
    assert.equal(await database.Message.count({ where: { channelId: hidden.id } }), 1);
  });

  it("hides cleared attachments but permits a later visible copy of the same file", async () => {
    const author = await createTestUser("review-attachment-author@test.com");
    const viewer = await createTestUser("review-attachment-viewer@test.com");
    const channel = await database.Channel.create({
      type: "PRIVATE",
      guid: generateGuid("channel"),
      createdBy: author.id,
    });
    await database.ChannelMember.bulkCreate([
      { channelId: channel.id, userId: author.id, role: "ADMIN" },
      { channelId: channel.id, userId: viewer.id, role: "MEMBER", clearedAt: new Date(Date.now() - 1000) },
    ]);
    const media = await MediaService.createPendingMedia(
      author.id,
      "message_attachment",
      Buffer.from("secret"),
      "secret.txt",
    );
    const original = await database.Message.create({
      channelId: channel.id,
      guid: generateGuid("message"),
      createdBy: author.id,
      createdAt: new Date(Date.now() - 2000),
    });
    await database.MessageMedia.create({ messageId: original.id, mediaId: media.id });
    await MediaService.markMedia([media.id], "linked");
    const path = `/media/message_attachment/${media.guid}`;
    assert.equal((await apiFetch(baseUrl, path, { token: viewer.token })).res.status, 404);
    assert.equal((await apiFetch(baseUrl, path, { token: author.token })).res.status, 200);
    await MessageService.create({
      channelId: channel.id,
      createdBy: author.id,
      content: "shared again",
      mediaIds: [media.id],
    });
    assert.equal((await apiFetch(baseUrl, path, { token: viewer.token })).res.status, 200);
  });

  it("preserves every kind of live media reference when stale rows are queued for cleanup", async () => {
    const user = await createTestUser("review-media-references@test.com");
    const created = await ServerService.create({ name: "media refs", createdBy: user.id });
    const serverId = created.server.id;
    const message = await MessageService.create({
      channelId: created.channels.text.id,
      createdBy: user.id,
      content: "attachment",
    });
    const references: Array<(id: number) => Promise<unknown>> = [
      ...["icon", "banner", "background"].map(
        (field) => (id: number) => database.User.update({ [field]: id }, { where: { id: user.id } }),
      ),
      ...["icon", "banner"].map(
        (field) => (id: number) => database.Server.update({ [field]: id }, { where: { id: serverId } }),
      ),
      (id) => database.MessageMedia.create({ messageId: message.id, mediaId: id }),
      (id) => database.Badge.create({ name: "badge", serverId, createdBy: user.id, icon: id }),
      (id) =>
        database.CustomEmoji.create({
          name: "emoji",
          guid: generateGuid("emoji"),
          serverId,
          createdBy: user.id,
          mediaId: id,
        }),
      (id) =>
        database.ServerSound.create({
          name: "sound",
          guid: generateGuid("sound"),
          serverId,
          createdBy: user.id,
          mediaId: id,
          durationMs: 100,
        }),
    ];
    for (const reference of references) {
      const media = await MediaService.createPendingMedia(
        user.id,
        "message_attachment",
        Buffer.from("keep"),
        "keep.txt",
      );
      await reference(media.id);
      // Simulate an older partial deletion that queued a still-referenced file.
      await media.update({ status: "removed" });
      assert.equal(await MediaService.purgeRemoved([media.id]), 0);
      assert.equal((await media.reload()).status, "linked");
      await access(await LocalStore.getLocalFilePath(media.mediaType, media.guid, media.extension));
    }
    const unused = await MediaService.createPendingMedia(
      user.id,
      "message_attachment",
      Buffer.from("remove"),
      "remove.txt",
    );
    await MediaService.markMedia([unused.id], "removed");
    assert.equal(await MediaService.cleanupUnlinkedMedia(), 1);
    assert.equal(await MediaService.getById(unused.id), null);
  });

  it("keeps an attachment linked while another message still uses it", async () => {
    const user = await createTestUser("review-shared-attachment@test.com");
    const created = await ServerService.create({ name: "shared", createdBy: user.id });
    const media = await MediaService.createPendingMedia(
      user.id,
      "message_attachment",
      Buffer.from("shared"),
      "shared.txt",
    );
    const payload = { channelId: created.channels.text.id, createdBy: user.id, content: "copy", mediaIds: [media.id] };
    const first = await MessageService.create(payload);
    const second = await MessageService.create(payload);
    await MessageService.delete(first.id);
    assert.equal((await media.reload()).status, "linked");
    assert.equal(await MediaService.canReadAttachment(media.id, user.id), true);
    await MessageService.delete(second.id);
    assert.equal((await media.reload()).status, "removed");
  });

  it("rolls back message deletion when queuing its attachment cleanup fails", async () => {
    const user = await createTestUser("review-message-rollback@test.com");
    const created = await ServerService.create({ name: "rollback", createdBy: user.id });
    const media = await MediaService.createPendingMedia(user.id, "message_attachment", Buffer.from("keep"), "keep.txt");
    const message = await MessageService.create({
      channelId: created.channels.text.id,
      createdBy: user.id,
      content: "keep",
      mediaIds: [media.id],
    });
    const update = database.Media.update;
    database.Media.update = async () => {
      throw new Error("cleanup queue failure");
    };
    try {
      await assert.rejects(() => MessageService.delete(message.id), /cleanup queue failure/);
    } finally {
      database.Media.update = update;
    }
    assert.ok(await MessageService.getById(message.id));
    assert.equal((await media.reload()).status, "linked");
    assert.equal(await database.MessageMedia.count({ where: { messageId: message.id, mediaId: media.id } }), 1);
  });

  it("rolls back account credential and picture changes if account deletion fails", async () => {
    const user = await createTestUser("review-account-rollback@test.com");
    const media = await MediaService.createPendingMedia(user.id, "user_icon", TINY_PNG, "icon.png");
    await UserService.updateUserMedia(user.id, { icon: media.id });
    const destroy = database.User.destroy;
    database.User.destroy = async () => {
      throw new Error("account deletion failure");
    };
    try {
      await assert.rejects(() => UserService.deleteUserAccount(user.id), /account deletion failure/);
    } finally {
      database.User.destroy = destroy;
    }
    assert.ok(await database.UserAuthMethod.findOne({ where: { userId: user.id } }));
    assert.equal((await database.User.findByPk(user.id)).icon, media.id);
    assert.equal((await media.reload()).status, "linked");
  });

  it("keeps a shared profile file available when deleting one account", async () => {
    const owner = await createTestUser("review-picture-owner@test.com");
    const remaining = await createTestUser("review-picture-remaining@test.com");
    // The surviving user owns the file so deletion does not exercise unrelated
    // creator foreign-key behavior in the model-generated test schema.
    const media = await MediaService.createPendingMedia(remaining.id, "user_icon", TINY_PNG, "shared.png");
    await UserService.updateUserMedia(owner.id, { icon: media.id });
    await UserService.updateUserMedia(remaining.id, { icon: media.id });
    await UserService.deleteUserAccount(owner.id);
    assert.equal((await media.reload()).status, "linked");
    assert.equal((await apiFetch(baseUrl, `/media/user_icon/${media.guid}`)).res.status, 200);
  });

  it("rolls back new references when their upload has already been reclaimed", async () => {
    const user = await createTestUser("review-reclaimed-upload@test.com");
    const staleId = 999999;
    await assert.rejects(
      () => UserService.updateUserMedia(user.id, { icon: staleId }),
      /upload is no longer available|FOREIGN KEY/,
    );
    assert.equal((await database.User.findByPk(user.id)).icon, null);
  });

  it("removes saved upload bytes if creating the media row fails", async () => {
    const user = await createTestUser("review-upload-compensation@test.com");
    const create = database.Media.create;
    let captured: any;
    database.Media.create = async (payload: any) => {
      captured = payload;
      throw new Error("media row failure");
    };
    try {
      await assert.rejects(
        () => MediaService.createPendingMedia(user.id, "message_attachment", Buffer.from("orphan"), "orphan.txt"),
        /media row failure/,
      );
    } finally {
      database.Media.create = create;
    }
    assert.ok(captured);
    await assert.rejects(() => LocalStore.getLocalFilePath(captured.mediaType, captured.guid, captured.extension), {
      code: "ENOENT",
    });
  });

  it("enforces the same server limits on create/update and bounds message page sizes", async () => {
    const user = await createTestUser("review-limits@test.com");
    const { res, json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user.token,
      body: { name: "x".repeat(MAX_SERVER_NAME_LENGTH), description: "d".repeat(MAX_SERVER_DESCRIPTION_LENGTH) },
    });
    assert.equal(res.status, 200);
    const path = `/server/${json.server.id}`;
    for (const body of [
      { name: "x".repeat(MAX_SERVER_NAME_LENGTH + 1) },
      { description: "d".repeat(MAX_SERVER_DESCRIPTION_LENGTH + 1) },
    ]) {
      assert.equal((await apiFetch(baseUrl, path, { method: "PATCH", token: user.token, body })).res.status, 400);
    }
    const messagesPath = `/message/channel/${json.channels.text.id}`;
    for (const limit of [0, -1, MESSAGE_PAGE_SIZE + 1, 1.5, "bad"]) {
      assert.equal((await apiFetch(baseUrl, `${messagesPath}?limit=${limit}`, { token: user.token })).res.status, 400);
    }
    assert.equal(
      (await apiFetch(baseUrl, `${messagesPath}?limit=${MESSAGE_PAGE_SIZE}`, { token: user.token })).res.status,
      200,
    );
  });
});
