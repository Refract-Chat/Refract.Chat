import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { channelPermissions, serverPermissions, serializePermissions } from "@refract-chat/sdk";
import database from "../../models";
import { generateGuid } from "../../src/lib/utils";
import ServerBotService from "../../src/services/serverBot";
import TokenService from "../../src/services/token";
import BotAccessService from "../../src/services/botAccess";
import UserService from "../../src/services/user";
import ConfigLibrary from "../../src/lib/config";
import MediaService from "../../src/services/media";
import InstanceSettingsService from "../../src/services/instanceSettings";
import { TINY_PNG, makeImage } from "../images";
import sharp from "sharp";

const {
  User,
  Server,
  ServerRole,
  ServerMember,
  ServerMemberRole,
  ServerBot,
  UserToken,
  ServerAuditLog,
  Channel,
  ChannelServerRole,
  Message,
} = database;
const chat = channelPermissions.view_channel | channelPermissions.send_messages;
const forbidden = (error: any) => error.status === 403;
const invalid = (error: any) => error.status === 400;

async function fixture() {
  const owner = await User.create({ guid: generateGuid("user"), username: "bot-owner", instanceRole: "USER" });
  const delegate = await User.create({ guid: generateGuid("user"), username: "bot-delegate", instanceRole: "USER" });
  const server = await Server.create({ guid: generateGuid("server"), name: "Bots", createdBy: owner.id });
  const delegateRole = await ServerRole.create({
    guid: generateGuid("role"),
    serverId: server.id,
    name: "Delegated",
    position: 2,
    serverPermissionMask: serializePermissions(serverPermissions.create_bots),
    defaultChannelPermissionMask: serializePermissions(chat),
  });
  const botRole = await ServerRole.create({
    guid: generateGuid("role"),
    serverId: server.id,
    name: "Bot access",
    position: 3,
    serverPermissionMask: "0",
    defaultChannelPermissionMask: serializePermissions(chat),
  });
  await ServerMember.create({ serverId: server.id, userId: owner.id });
  const member = await ServerMember.create({ serverId: server.id, userId: delegate.id });
  await ServerMemberRole.create({
    serverId: server.id,
    userId: delegate.id,
    serverMemberId: member.id,
    roleId: delegateRole.id,
  });
  const settings = {
    name: "Announcer",
    roleIds: [botRole.id],
    serverPermissionMask: "0",
    channelPermissionMask: serializePermissions(chat),
  };
  return { owner, delegate, server, delegateRole, botRole, settings };
}

describe("server bot lifecycle security", () => {
  it("rejects unknown settings, unsafe masks, malformed role lists and administrator roles", async () => {
    const { owner, server, settings, botRole } = await fixture();
    for (const changes of [
      { instanceRole: "ADMIN" },
      { enabled: true },
      { name: " " },
      { name: "a".repeat(33) },
      { roleIds: [] },
      { roleIds: [botRole.id, botRole.id] },
      { roleIds: [String(botRole.id)] },
      { channelPermissionMask: "-1" },
      { channelPermissionMask: 3 },
      { serverPermissionMask: "1" },
      { channelPermissionMask: serializePermissions(channelPermissions.move_members) },
      { description: "x".repeat(501) },
    ]) {
      await assert.rejects(ServerBotService.create(server.id, owner.id, { ...settings, ...changes }), invalid);
    }
    await botRole.update({ serverPermissionMask: serializePermissions(serverPermissions.server_admin) });
    await assert.rejects(ServerBotService.create(server.id, owner.id, settings), forbidden);
    assert.equal(await ServerBot.count(), 0);
    assert.equal(await UserToken.count(), 0);
  });

  it("allows a delegated creator's lower role but rejects private-channel and explicit-deny escalation", async () => {
    const { delegate, server, settings, delegateRole, botRole } = await fixture();
    const first = await ServerBotService.create(server.id, delegate.id, settings);
    assert.equal(first.bot.createdBy, delegate.id);
    const channel = await Channel.create({
      guid: generateGuid("channel"),
      serverId: server.id,
      type: "SERVER_TEXT",
      isPrivate: true,
    });
    await ChannelServerRole.create({
      serverId: server.id,
      channelId: channel.id,
      roleId: botRole.id,
      allowPermissionMask: "0",
      denyPermissionMask: "0",
    });
    await assert.rejects(ServerBotService.create(server.id, delegate.id, settings), forbidden);
    await channel.update({ isPrivate: false });
    await ChannelServerRole.create({
      serverId: server.id,
      channelId: channel.id,
      roleId: delegateRole.id,
      allowPermissionMask: "0",
      denyPermissionMask: serializePermissions(channelPermissions.send_messages),
    });
    await assert.rejects(ServerBotService.create(server.id, delegate.id, settings), forbidden);
    assert.equal(await ServerBot.count(), 1);
  });

  it("rechecks current grants for rotation and expansion while retaining revocation after a role promotion", async () => {
    const { delegate, server, settings, botRole } = await fixture();
    const result = await ServerBotService.create(server.id, delegate.id, settings);
    await botRole.update({ position: 1 });
    await assert.rejects(ServerBotService.rotate(server.id, result.bot.id, delegate.id), forbidden);
    await assert.rejects(ServerBotService.update(server.id, result.bot.id, delegate.id, { enabled: true }), forbidden);
    await ServerBotService.update(server.id, result.bot.id, delegate.id, { enabled: false });
    assert.equal(await UserToken.count({ where: { userId: result.bot.userId } }), 0);
    await ServerBotService.delete(server.id, result.bot.id, delegate.id);
    assert.equal((await ServerBot.findByPk(result.bot.id)).enabled, false);
  });

  it("serializes concurrent rotations, revokes every previous token, and audits without secrets", async () => {
    const { owner, server, settings } = await fixture();
    const created = await ServerBotService.create(server.id, owner.id, settings);
    const rotations = await Promise.all(
      Array.from({ length: 3 }, () => ServerBotService.rotate(server.id, created.bot.id, owner.id)),
    );
    assert.equal(await UserToken.count({ where: { userId: created.bot.userId } }), 1);
    const active = await Promise.all(rotations.map(({ token }) => TokenService.validate(token, false)));
    assert.equal(active.filter(Boolean).length, 1);
    assert.equal(await TokenService.validate(created.token, false), null);
    const listed = await ServerBotService.list(server.id, owner.id);
    const audits = await ServerAuditLog.findAll({ where: { serverId: server.id } });
    assert.equal(audits.length, 4);
    assert.equal(listed[0].expiresAt! > Date.now(), true);
    const publicData = JSON.stringify({ listed, audits });
    for (const result of [created, ...rotations]) assert.equal(publicData.includes(result.token), false);
    const stored = await UserToken.scope("withHash").findOne({ where: { userId: created.bot.userId } });
    assert.match(stored.tokenHash, /^[0-9a-f]{64}$/);
  });

  it("records access reapproval separately from creation and retains it for name edits and disabling", async () => {
    const { owner, delegate, server, settings } = await fixture();
    const created = await ServerBotService.create(server.id, delegate.id, settings);
    const stored = () => ServerBot.findByPk(created.bot.id);
    assert.equal((await stored()).authorizedBy, delegate.id);
    await ServerBotService.update(server.id, created.bot.id, owner.id, { name: "Renamed" });
    assert.equal((await stored()).authorizedBy, delegate.id);
    await ServerBotService.rotate(server.id, created.bot.id, owner.id);
    assert.equal((await stored()).authorizedBy, owner.id);
    assert.equal((await stored()).createdBy, delegate.id);
    await ServerBotService.update(server.id, created.bot.id, delegate.id, { enabled: false });
    assert.equal((await stored()).authorizedBy, owner.id);
    await ServerBotService.update(server.id, created.bot.id, delegate.id, { enabled: true });
    assert.equal((await stored()).authorizedBy, delegate.id);
    await ServerBotService.update(server.id, created.bot.id, owner.id, { channelPermissionMask: "1" });
    assert.equal((await stored()).authorizedBy, owner.id);
    assert.equal((await stored()).createdBy, delegate.id);
    const audit = await ServerAuditLog.findOne({ where: { targetId: created.bot.id }, order: [["id", "DESC"]] });
    assert.equal(audit.details.authorizedBy, owner.id);
  });

  it("rolls back bot identity, membership, and token when transactional audit persistence fails", async () => {
    const { owner, server, settings } = await fixture();
    const beforeMembers = await ServerMember.count();
    const original = ServerAuditLog.create;
    ServerAuditLog.create = async () => {
      throw new Error("simulated audit write failure");
    };
    try {
      await assert.rejects(ServerBotService.create(server.id, owner.id, settings), /simulated audit write failure/);
    } finally {
      ServerAuditLog.create = original;
    }
    assert.equal(await ServerBot.count(), 0);
    assert.equal(await User.count({ where: { isBot: true } }), 0);
    assert.equal(await UserToken.count(), 0);
    assert.equal(await ServerMember.count(), beforeMembers);
  });

  it("revokes a departed creator's known token before an administrator reapproves access", async () => {
    const { owner, delegate, server, settings } = await fixture();
    const created = await ServerBotService.create(server.id, delegate.id, settings);
    await ServerMemberRole.destroy({ where: { serverId: server.id, userId: delegate.id } });
    await ServerMember.destroy({ where: { serverId: server.id, userId: delegate.id } });
    const updated = await ServerBotService.update(server.id, created.bot.id, owner.id, { channelPermissionMask: "1" });
    assert.equal((await ServerBot.findByPk(created.bot.id)).authorizedBy, owner.id);
    assert.equal(updated.bot.expiresAt, null);
    assert.equal(await TokenService.validate(created.token, false), null);
    assert.equal(await UserToken.count({ where: { userId: created.bot.userId } }), 0);
    const rotated = await ServerBotService.rotate(server.id, created.bot.id, owner.id);
    assert.ok(await TokenService.validate(rotated.token, false));
    assert.equal(await TokenService.validate(created.token, false), null);
  });

  it("soft deletion keeps the author and message while removing credentials and server membership", async () => {
    const { owner, server, settings } = await fixture();
    const created = await ServerBotService.create(server.id, owner.id, settings);
    const channel = await Channel.create({ guid: generateGuid("channel"), serverId: server.id, type: "SERVER_TEXT" });
    const message = await Message.create({
      guid: generateGuid("message"),
      channelId: channel.id,
      createdBy: created.bot.userId,
      content: "Retain this",
    });
    await ServerBotService.delete(server.id, created.bot.id, owner.id);
    assert.equal((await User.findByPk(created.bot.userId)).isBot, true);
    assert.equal((await Message.findByPk(message.id)).content, "Retain this");
    assert.ok((await ServerBot.findByPk(created.bot.id)).deletedAt);
    assert.equal(await ServerMember.count({ where: { userId: created.bot.userId } }), 0);
    assert.equal(await UserToken.count({ where: { userId: created.bot.userId } }), 0);
    assert.deepEqual(await ServerBotService.list(server.id, owner.id), []);
  });

  it("reports lifecycle status from the same approving-human checks used by authentication", async () => {
    const { owner, delegate, server, settings } = await fixture();
    const created = await ServerBotService.create(server.id, delegate.id, settings);
    assert.equal(created.bot.status, "active");
    assert.equal(created.bot.authorizedBy, delegate.id);
    assert.equal(created.bot.authorizedByName, delegate.username);
    assert.equal(created.bot.icon, null);
    await ServerMember.destroy({ where: { serverId: server.id, userId: delegate.id } });
    const suspended = (await ServerBotService.list(server.id, owner.id))[0];
    assert.equal(suspended.status, "suspended");
    assert.match(suspended.statusReason!, /approving member has left/i);
    assert.equal(await BotAccessService.active(created.bot.userId, server.id), null);
    const recovered = await ServerBotService.rotate(server.id, created.bot.id, owner.id);
    assert.equal(recovered.bot.status, "active");
    await UserToken.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { userId: created.bot.userId } });
    assert.equal((await ServerBotService.list(server.id, owner.id))[0].status, "expired");
    const disabled = await ServerBotService.update(server.id, created.bot.id, owner.id, { enabled: false });
    assert.equal(disabled.bot.status, "disabled");
    const enabled = await ServerBotService.update(server.id, created.bot.id, owner.id, { enabled: true });
    assert.equal(enabled.bot.status, "missing_token");
  });

  it("previews real private-channel and deny grants without exposing hidden channels or persisting rows", async () => {
    const { owner, delegate, server, settings, botRole } = await fixture();
    const publicChannel = await Channel.create({
      guid: generateGuid("channel"),
      serverId: server.id,
      name: "Public",
      type: "SERVER_TEXT",
    });
    const hiddenChannel = await Channel.create({
      guid: generateGuid("channel"),
      serverId: server.id,
      name: "Hidden finance",
      type: "SERVER_TEXT",
      isPrivate: true,
    });
    await ChannelServerRole.create({
      serverId: server.id,
      channelId: publicChannel.id,
      roleId: botRole.id,
      allowPermissionMask: "0",
      denyPermissionMask: serializePermissions(channelPermissions.send_messages),
    });
    const { name, ...input } = settings;
    const { preview } = await ServerBotService.preview(server.id, delegate.id, input);
    assert.deepEqual(preview.channels, [
      { id: publicChannel.id, name: "Public", type: "SERVER_TEXT", permissions: "1" },
    ]);
    assert.equal(JSON.stringify(preview).includes("Hidden finance"), false);
    const ownerPreview = await ServerBotService.preview(server.id, owner.id, input);
    assert.equal(ownerPreview.preview.channels.find((channel) => channel.id === hiddenChannel.id)?.permissions, "0");
    assert.equal(await ServerBot.count(), 0);
    assert.equal(await UserToken.count(), 0);
    assert.equal(await ServerAuditLog.count(), 0);
    await assert.rejects(ServerBotService.preview(server.id, owner.id, { ...input, name: "unexpected" }), invalid);
  });

  it("enforces creator and server quotas atomically including disabled bots, releasing deleted slots", async () => {
    const { owner, delegate, server, settings } = await fixture();
    const original = ConfigLibrary.getBotsConfig;
    ConfigLibrary.getBotsConfig = () => ({ maxPerServer: 2, maxPerCreator: 1 });
    try {
      const raced = await Promise.allSettled([
        ServerBotService.create(server.id, delegate.id, settings),
        ServerBotService.create(server.id, delegate.id, settings),
      ]);
      assert.equal(raced.filter((result) => result.status === "fulfilled").length, 1);
      const delegated = (await ServerBotService.list(server.id, delegate.id))[0];
      await ServerBotService.update(server.id, delegated.id, delegate.id, { enabled: false });
      await assert.rejects(ServerBotService.create(server.id, delegate.id, settings), forbidden);
      await ServerBotService.create(server.id, owner.id, settings);
      const listed = await ServerBotService.listWithLimits(server.id, delegate.id);
      assert.deepEqual(listed.limits, { server: { used: 2, max: 2 }, creator: { used: 1, max: 1 } });
      await assert.rejects(ServerBotService.create(server.id, owner.id, settings), forbidden);
      await ServerBotService.delete(server.id, delegated.id, delegate.id);
      await ServerBotService.create(server.id, delegate.id, settings);
      assert.equal((await ServerBotService.listWithLimits(server.id, delegate.id)).limits.server.used, 2);
    } finally {
      ConfigLibrary.getBotsConfig = original;
    }
  });

  it("validates and sanitizes bot avatars, replaces references safely, and enforces instance limits", async () => {
    const { owner, delegate, server, settings } = await fixture();
    const created = await ServerBotService.create(server.id, owner.id, settings);
    await assert.rejects(
      ServerBotService.uploadAvatar(server.id, created.bot.id, delegate.id, TINY_PNG, "avatar.png"),
      (error: any) => error.status === 404,
    );
    for (const [buffer, filename] of [
      [Buffer.from("<svg onload='alert(1)'/>"), "avatar.png"],
      [TINY_PNG, "avatar.svg"],
      [TINY_PNG, "avatar.webm"],
      [TINY_PNG, "../avatar.png"],
    ] as const) {
      await assert.rejects(
        ServerBotService.uploadAvatar(server.id, created.bot.id, owner.id, buffer, filename),
        invalid,
      );
    }
    const photo = await makeImage({ format: "jpeg", exif: "private camera data" });
    const uploaded = await ServerBotService.uploadAvatar(server.id, created.bot.id, owner.id, photo, "avatar.jpg");
    assert.ok(uploaded.bot.icon?.url);
    const initialId = (await User.findByPk(created.bot.userId)).icon;
    const initialMedia = await database.Media.findByPk(initialId);
    assert.equal(initialMedia.status, "linked");
    assert.equal((await sharp(await MediaService.readBuffer(initialMedia)).metadata()).exif, undefined);
    await ServerBotService.uploadAvatar(server.id, created.bot.id, owner.id, TINY_PNG, "avatar.png");
    assert.equal((await initialMedia.reload()).status, "removed");
    const currentId = (await User.findByPk(created.bot.userId)).icon;
    const cleared = await ServerBotService.removeAvatar(server.id, created.bot.id, owner.id);
    assert.equal(cleared.bot.icon, null);
    assert.equal((await database.Media.findByPk(currentId)).status, "removed");
    const original = InstanceSettingsService.getProfileLimits;
    const limits = await original.call(InstanceSettingsService);
    InstanceSettingsService.getProfileLimits = async () => ({ ...limits, avatarMaxBytes: 1 });
    try {
      await assert.rejects(
        ServerBotService.uploadAvatar(server.id, created.bot.id, owner.id, TINY_PNG, "avatar.png"),
        (error: any) => error.status === 413,
      );
    } finally {
      InstanceSettingsService.getProfileLimits = original;
    }
  });

  it("cleans up generic account deletion without leaving live bot credentials or an active orphan", async () => {
    const { owner, delegate, server, settings } = await fixture();
    const approved = await ServerBotService.create(server.id, delegate.id, settings);
    await UserService.deleteUserAccount(delegate.id);
    assert.equal(await UserToken.count({ where: { userId: approved.bot.userId } }), 0);
    const suspended = (await ServerBotService.list(server.id, owner.id))[0];
    assert.equal(suspended.status, "suspended");
    assert.equal(suspended.authorizedByName, null);
    const channel = await Channel.create({ guid: generateGuid("channel"), serverId: server.id, type: "SERVER_TEXT" });
    const message = await Message.create({
      guid: generateGuid("message"),
      channelId: channel.id,
      createdBy: approved.bot.userId,
      content: "Kept after deletion",
    });
    await UserService.deleteUserAccount(approved.bot.userId);
    const tombstone = await ServerBot.findByPk(approved.bot.id);
    assert.equal(tombstone.enabled, false);
    assert.ok(tombstone.deletedAt);
    assert.equal(await User.findByPk(approved.bot.userId), null);
    assert.equal((await Message.findByPk(message.id)).createdBy, null);
    assert.equal(await ServerAuditLog.count({ where: { action: "bot_delete", targetId: approved.bot.id } }), 1);
  });
});
