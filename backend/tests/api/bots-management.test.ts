import assert from "node:assert/strict";
import { after, before, describe, it } from "mocha";
import { combineChannelPermissions, serializePermissions, serverPermissions } from "@refract-chat/sdk";
import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import InstanceSettingsService from "../../src/services/instanceSettings";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { TINY_PNG, uploadBinary } from "../images";

describe("bot management API", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  before(async () => {
    env = await createTestServer();
  });
  after(async () => {
    await new Promise<void>((resolve) => env.io.close(() => resolve()));
  });

  async function fixture() {
    const owner = await createTestUser("bot-management-owner@example.test");
    const created = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Bot API" },
    });
    assert.equal(created.res.status, 200);
    const serverId = created.json.server.id;
    const roleRows = await database.ServerRole.findAll({ where: { serverId } });
    const roles = Object.fromEntries(roleRows.map((role) => [role.systemKey, role]));
    const path = `/server/${serverId}/bots`;
    const settings = {
      name: "Helper",
      roleIds: [roles.member.id],
      serverPermissionMask: "0",
      channelPermissionMask: serializePermissions(combineChannelPermissions("view_channel", "send_messages")),
    };
    return { owner, serverId, roles, path, settings, channelId: created.json.channels.text.id };
  }

  async function raw(path: string, token?: string, body = TINY_PNG, extraHeaders: Record<string, string> = {}) {
    const response = await fetch(`${env.baseUrl}${path}`, {
      method: "POST",
      body: new Uint8Array(body),
      headers: {
        "Content-Type": "application/octet-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
    });
    return { status: response.status, json: (await response.json()) as any };
  }

  it("authenticates binary avatar uploads, rejects bot self-management and unsupported content, and clears old media", async () => {
    const { owner, path, settings } = await fixture();
    const created = await apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body: settings });
    assert.equal(created.res.status, 201);
    const bot = created.json.bot;
    const uploadPath = `${path}/${bot.id}/avatar?filename=avatar.png`;
    assert.equal((await raw(uploadPath)).status, 401);
    assert.ok([401, 403, 404].includes((await raw(uploadPath, created.json.token)).status));
    assert.equal((await raw(uploadPath, owner.token, Buffer.from("<svg><script>alert(1)</script></svg>"))).status, 400);
    assert.equal((await raw(`${path}/${bot.id}/rotate-token`, owner.token)).status, 415);
    assert.equal((await raw(uploadPath, owner.token, TINY_PNG, { "Content-Encoding": "gzip" })).status, 415);
    assert.equal(await database.Media.count(), 0);
    const uploaded = await raw(uploadPath, owner.token);
    assert.equal(uploaded.status, 200);
    assert.ok(uploaded.json.bot.icon.url.includes("/media/user_icon/"));
    assert.equal(uploaded.json.bot.status, "active");
    assert.equal(uploaded.json.bot.authorizedBy, owner.id);
    const user = await database.User.findByPk(bot.userId);
    const avatarId = user.icon;
    const fetched = await fetch(new URL(uploaded.json.bot.icon.url, env.baseUrl));
    assert.equal(fetched.status, 200);
    assert.equal(fetched.headers.get("x-content-type-options"), "nosniff");
    await fetched.arrayBuffer();
    const removed = await apiFetch(env.baseUrl, `${path}/${bot.id}/avatar`, { method: "DELETE", token: owner.token });
    assert.equal(removed.res.status, 200);
    assert.equal(removed.json.bot.icon, null);
    assert.equal((await database.Media.findByPk(avatarId)).status, "removed");
  });

  it("names bots by a chosen or suggested handle, unique across the instance and checked before saving", async () => {
    const { owner, serverId, path, settings } = await fixture();
    const create = (body: object) => apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body });
    const check = (username: string, botId?: number) =>
      apiFetch(
        env.baseUrl,
        `${path}/username?${new URLSearchParams({ username, ...(botId ? { botId: String(botId) } : {}) })}`,
        { token: owner.token },
      );

    const suggested = await create({ ...settings, name: "Rain Bot" });
    assert.equal(suggested.res.status, 201);
    assert.equal(suggested.json.bot.username, "Rain_Bot");
    assert.equal((await database.User.findByPk(suggested.json.bot.userId)).username, "Rain_Bot");
    const numbered = await create({ ...settings, name: "Rain Bot" });
    assert.equal(numbered.json.bot.username, "Rain_Bot2");

    assert.deepEqual((await check("Forecaster")).json, { success: true, username: "Forecaster", available: true });
    const chosen = await create({ ...settings, name: "Weather", username: " Forecaster " });
    assert.equal(chosen.res.status, 201);
    assert.equal(chosen.json.bot.username, "Forecaster");
    assert.equal((await check("forecaster")).json.available, false);
    assert.equal((await check("forecaster", chosen.json.bot.id)).json.available, true);
    assert.equal((await check(owner.username)).json.available, false);
    assert.equal((await check("not a handle")).res.status, 400);

    const bots = await database.ServerBot.count();
    for (const username of ["FORECASTER", owner.username]) {
      const clash = await create({ ...settings, username });
      assert.equal(clash.res.status, 409);
      assert.equal(clash.json.error.code, "username_taken");
    }
    assert.equal((await create({ ...settings, username: "a".repeat(33) })).res.status, 400);
    assert.equal(await database.ServerBot.count(), bots);

    const rename = (botId: number, username: string) =>
      apiFetch(env.baseUrl, `${path}/${botId}`, { method: "PATCH", token: owner.token, body: { username } });
    assert.equal((await rename(chosen.json.bot.id, "Rain_bot")).res.status, 409);
    const renamed = await rename(chosen.json.bot.id, "Nimbus");
    assert.equal(renamed.res.status, 200);
    assert.equal(renamed.json.bot.username, "Nimbus");
    assert.equal(renamed.json.bot.name, "Weather");
    const user = await database.User.findByPk(chosen.json.bot.userId);
    assert.equal(user.username, "Nimbus");
    // a new handle is not new access: the bot keeps its token and approver
    assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "BOT" } }), 1);

    // only people who manage this server's bots may ask
    const outsider = await createTestUser("bot-handle-outsider@example.test");
    const outside = await apiFetch(env.baseUrl, `/server/${serverId}/bots/username?username=Anything`, {
      token: outsider.token,
    });
    assert.ok([403, 404].includes(outside.res.status));
    const fromBot = await apiFetch(env.baseUrl, `/server/${serverId}/bots/username?username=Anything`, {
      token: chosen.json.token,
    });
    assert.ok([401, 403, 404].includes(fromBot.res.status));
  });

  it("lets the bot's managers style its profile with their own uploads, as people style theirs", async () => {
    const { owner, serverId, roles, path, settings } = await fixture();
    const created = await apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body: settings });
    const bot = created.json.bot;
    const save = (body: object, token = owner.token) =>
      apiFetch(env.baseUrl, `${path}/${bot.id}/profile`, { method: "PATCH", token, body });

    const banner = await uploadBinary(env.baseUrl, owner.token, "user_banner", "wide.png", TINY_PNG);
    assert.equal(banner.status, 200);
    const saved = await save({
      pronouns: "Forecasts on the hour",
      bio: "Ask me about the weather",
      avatarShape: "hexagon",
      primaryColor: "#112233",
      customCss: ".profile-bio-text { font-style: italic; }",
      banner: banner.json.media.id,
    });
    assert.equal(saved.res.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.bot.id, bot.id);
    const profile = await apiFetch(env.baseUrl, `/user/${bot.userGuid}/profile`, { token: owner.token });
    assert.equal(profile.json.profile.pronouns, "Forecasts on the hour");
    assert.equal(profile.json.profile.bio, "Ask me about the weather");
    assert.equal(profile.json.profile.primaryColor, "#112233");
    assert.equal(profile.json.profile.customCss, ".profile-bio-text { font-style: italic; }");
    assert.equal(profile.json.profile.user.avatarShape, "hexagon");
    assert.equal(profile.json.profile.user.isBot, true);
    assert.ok(profile.json.profile.user.banner.url.includes("/media/user_banner/"));
    assert.equal((await database.Media.findByPk(banner.json.media.id)).status, "linked");
    assert.equal(await database.UserToken.count({ where: { userId: bot.userId, tokenType: "BOT" } }), 1);
    assert.equal(await database.ServerAuditLog.count({ where: { action: "bot_update", targetId: bot.id } }), 1);

    // clearing a field and removing a picture
    const cleared = await save({ bio: null, banner: null });
    assert.equal(cleared.res.status, 200);
    assert.equal((await database.Media.findByPk(banner.json.media.id)).status, "removed");
    const after = await apiFetch(env.baseUrl, `/user/${bot.userGuid}/profile`, { token: owner.token });
    assert.equal(after.json.profile.bio, null);
    assert.equal(after.json.profile.user.banner, null);

    // name and handle are bot settings; bad values and other people's uploads are refused
    assert.equal((await save({ displayName: "Renamed" })).res.status, 400);
    assert.equal((await save({ username: "renamed" })).res.status, 400);
    assert.equal((await save({ primaryColor: "red" })).res.status, 400);
    assert.equal((await save({})).res.status, 400);
    const delegate = await createTestUser("bot-profile-delegate@example.test");
    const theirs = await uploadBinary(env.baseUrl, delegate.token, "user_icon", "me.png", TINY_PNG);
    assert.equal((await save({ icon: theirs.json.media.id })).res.status, 400);
    const wrongKind = await uploadBinary(env.baseUrl, owner.token, "user_icon", "me.png", TINY_PNG);
    assert.equal((await save({ banner: wrongKind.json.media.id })).res.status, 400);

    // a member who does not manage the bot, and the bot itself, cannot change it
    const member = await database.ServerMember.create({ serverId, userId: delegate.id });
    await database.ServerMemberRole.create({
      serverId,
      userId: delegate.id,
      serverMemberId: member.id,
      roleId: roles.member.id,
    });
    assert.equal((await save({ bio: "hijacked" }, delegate.token)).res.status, 403);
    await roles.moderator.update({ serverPermissionMask: serializePermissions(serverPermissions.create_bots) });
    await database.ServerMemberRole.create({
      serverId,
      userId: delegate.id,
      serverMemberId: member.id,
      roleId: roles.moderator.id,
    });
    // a delegated creator only manages the bots they created
    assert.equal((await save({ bio: "hijacked" }, delegate.token)).res.status, 404);
    assert.ok([401, 403, 404].includes((await save({ bio: "self-styled" }, created.json.token)).res.status));
    assert.equal(
      (await apiFetch(env.baseUrl, `/user/${bot.userGuid}/profile`, { token: owner.token })).json.profile.bio,
      null,
    );
  });

  it("rejects an avatar above the current instance cap before creating media", async () => {
    const { owner, path, settings } = await fixture();
    const created = await apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body: settings });
    const original = InstanceSettingsService.getProfileLimits;
    const limits = await original.call(InstanceSettingsService);
    InstanceSettingsService.getProfileLimits = async () => ({ ...limits, avatarMaxBytes: 1 });
    try {
      const uploaded = await raw(`${path}/${created.json.bot.id}/avatar?filename=avatar.png`, owner.token);
      assert.equal(uploaded.status, 413);
      assert.equal(await database.Media.count(), 0);
      assert.equal((await database.User.findByPk(created.json.bot.userId)).icon, null);
    } finally {
      InstanceSettingsService.getProfileLimits = original;
    }
  });

  it("previews server-calculated denies while withholding private channel identities from delegated creators", async () => {
    const { owner, serverId, roles, path, settings, channelId } = await fixture();
    const delegate = await createTestUser("bot-preview-delegate@example.test");
    const member = await database.ServerMember.create({ serverId, userId: delegate.id });
    await roles.moderator.update({ serverPermissionMask: serializePermissions(serverPermissions.create_bots) });
    await database.ServerMemberRole.create({
      serverId,
      userId: delegate.id,
      serverMemberId: member.id,
      roleId: roles.moderator.id,
    });
    const hidden = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "hidden-finance", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [roles.admin.id] },
    });
    assert.equal(hidden.res.status, 200);
    await database.ChannelServerRole.create({
      serverId,
      channelId,
      roleId: roles.member.id,
      allowPermissionMask: "0",
      denyPermissionMask: "2",
    });
    const audits = await database.ServerAuditLog.count();
    const { name, ...input } = settings;
    const previewed = await apiFetch(env.baseUrl, `${path}/preview`, {
      method: "POST",
      token: delegate.token,
      body: input,
    });
    assert.equal(previewed.res.status, 200);
    assert.equal(previewed.json.preview.channels.find((channel: any) => channel.id === channelId).permissions, "1");
    assert.equal(
      previewed.json.preview.channels.some((channel: any) => channel.id === hidden.json.channel.id),
      false,
    );
    assert.equal(JSON.stringify(previewed.json).includes("hidden-finance"), false);
    assert.equal(await database.ServerBot.count(), 0);
    assert.equal(await database.ServerAuditLog.count(), audits);
    const denied = await apiFetch(env.baseUrl, `${path}/preview`, {
      method: "POST",
      token: delegate.token,
      body: { ...input, roleIds: [roles.admin.id] },
    });
    assert.equal(denied.res.status, 403);
  });

  it("returns accurate quota usage and prevents concurrent requests bypassing a creator limit", async () => {
    const { owner, path, settings } = await fixture();
    const original = ConfigLibrary.getBotsConfig;
    ConfigLibrary.getBotsConfig = () => ({ maxPerServer: 2, maxPerCreator: 1 });
    try {
      const create = () => apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body: settings });
      const raced = await Promise.all([create(), create()]);
      assert.deepEqual(raced.map((result) => result.res.status).sort(), [201, 403]);
      const listed = await apiFetch(env.baseUrl, path, { token: owner.token });
      assert.deepEqual(listed.json.limits, { server: { used: 1, max: 2 }, creator: { used: 1, max: 1 } });
      const botId = listed.json.bots[0].id;
      await apiFetch(env.baseUrl, `${path}/${botId}`, {
        method: "PATCH",
        token: owner.token,
        body: { enabled: false },
      });
      assert.equal((await create()).res.status, 403);
      await apiFetch(env.baseUrl, `${path}/${botId}`, { method: "DELETE", token: owner.token });
      assert.equal((await create()).res.status, 201);
    } finally {
      ConfigLibrary.getBotsConfig = original;
    }
  });
});
