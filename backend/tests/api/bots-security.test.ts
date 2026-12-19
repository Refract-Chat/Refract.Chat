import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { io as ioClient, type Socket } from "socket.io-client";
import {
  channelPermissions,
  combineChannelPermissions,
  serializePermissions,
  serverPermissions,
  SocketEventType,
} from "@refract-chat/sdk";

import database from "../../models";
import PermissionService from "../../src/services/permission";
import redis from "../../src/redis/redis";
import TokenService from "../../src/services/token";
import SocketService from "../../src/services/socket";
import ChannelMemberService from "../../src/services/channelMember";
import ChannelService from "../../src/services/channel";
import { apiFetch, createTestServer, createTestUser, joinServer } from "../helpers";
import { emitWithCallback, waitForEvent, waitForEventWithPredicate } from "../socket-helpers";
import { waitForSocketHandlers } from "../../src/routes/socket/socket";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;

describe("server bot security boundaries", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let owner: TestUser;
  let serverId: number;
  let channelId: number;
  let voiceChannelId: number;
  let foreignServerId: number;
  let foreignChannelId: number;
  let roles: Record<string, any>;
  const sockets: Socket[] = [];

  const botPath = () => `/server/${serverId}/bots`;
  const read = (token: string, targetChannelId = channelId) =>
    apiFetch(env.baseUrl, `/message/channel/${targetChannelId}`, { token });
  const send = (token: string, targetChannelId = channelId, extra: Record<string, unknown> = {}) =>
    apiFetch(env.baseUrl, `/message/channel/${targetChannelId}`, {
      method: "POST",
      token,
      body: { content: "bot boundary test", ...extra },
    });

  const createBot = async (overrides: Record<string, unknown> = {}, token = owner.token) => {
    const result = await apiFetch(env.baseUrl, botPath(), {
      method: "POST",
      token,
      body: {
        name: "Build helper",
        description: "Posts build results in this server",
        roleIds: [roles.member.id],
        serverPermissionMask: serializePermissions(0n),
        channelPermissionMask: serializePermissions(combineChannelPermissions("view_channel", "send_messages")),
        ...overrides,
      },
    });
    assert.ok([200, 201].includes(result.res.status), `bot creation returned ${result.res.status}`);
    assert.ok(result.json.bot?.id);
    assert.equal(typeof result.json.token, "string");
    return result.json as { bot: any; token: string };
  };

  const createDelegatedBot = async () => {
    const delegate = await createTestUser("bot-delegate@example.test");
    assert.equal((await joinServer(env.baseUrl, serverId, owner.token, delegate.token)).res.status, 200);
    assert.equal(
      (
        await apiFetch(env.baseUrl, `/role/${serverId}/${roles.moderator.id}`, {
          method: "PATCH",
          token: owner.token,
          body: { permissions: { create_bots: true } },
        })
      ).res.status,
      200,
    );
    assert.equal(
      (
        await apiFetch(env.baseUrl, `/role/${serverId}/member/${delegate.guid}`, {
          method: "PUT",
          token: owner.token,
          body: { roleIds: [roles.moderator.id] },
        })
      ).res.status,
      200,
    );
    return { delegate, ...(await createBot({}, delegate.token)) };
  };

  const denied = (status: number, label: string) =>
    assert.ok([401, 403, 404].includes(status), `${label} unexpectedly returned ${status}`);

  const connectBot = async (token: string) => {
    const socket = ioClient(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token },
      autoConnect: false,
      reconnection: false,
      transports: ["websocket"],
    });
    sockets.push(socket);
    const connected = waitForEvent(socket, "connect");
    socket.connect();
    await connected;
    // Transport connection precedes asynchronous session binding and handler registration.
    await waitForSocketHandlers();
    return socket;
  };

  before(async () => {
    env = await createTestServer();
  });

  beforeEach(async () => {
    owner = await createTestUser("bot-owner@example.test");
    const own = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Bot's server" },
    });
    assert.equal(own.res.status, 200);
    serverId = own.json.server.id;
    channelId = own.json.channels.text.id;
    voiceChannelId = own.json.channels.voice.id;
    const foreign = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Separate server" },
    });
    assert.equal(foreign.res.status, 200);
    foreignServerId = foreign.json.server.id;
    foreignChannelId = foreign.json.channels.text.id;
    const listed = await apiFetch(env.baseUrl, `/role/${serverId}`, { token: owner.token });
    assert.equal(listed.res.status, 200);
    roles = Object.fromEntries(listed.json.roles.map((role: any) => [role.systemKey, role]));
  });

  after(async () => {
    await new Promise<void>((resolve) => env.io.close(() => resolve()));
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  it("authenticates as its own BOT identity and never returns the credential in listings", async () => {
    const { bot, token } = await createBot();
    assert.equal(bot.serverId, serverId);
    assert.equal(bot.createdBy, owner.id);
    assert.notEqual(bot.userId, owner.id);
    assert.equal((await database.User.findByPk(bot.userId)).isBot, true);
    const claims = await TokenService.validate(token);
    assert.equal(claims?.type, "BOT");
    assert.equal(claims?.userId, bot.userId);
    const identity = await apiFetch(env.baseUrl, "/user", { token });
    assert.equal(identity.res.status, 200);
    assert.equal(identity.json.user.id, bot.userId);
    assert.equal(identity.json.user.username, bot.username);
    assert.equal(identity.json.user.isBot, true);
    assert.equal(identity.json.user.serverId, undefined);
    assert.equal(identity.json.user.channelPermissionMask, undefined);
    assert.equal((await read(token)).res.status, 200);
    const posted = await send(token);
    assert.equal(posted.res.status, 200);
    assert.equal(posted.json.message.createdBy, bot.userId);
    const listed = await apiFetch(env.baseUrl, botPath(), { token: owner.token });
    assert.equal(listed.res.status, 200);
    assert.equal(listed.json.bots.length, 1);
    const serialized = JSON.stringify(listed.json);
    assert.ok(!serialized.includes(token), "list response disclosed the bot credential");
    assert.ok(!serialized.includes("tokenHash"), "list response disclosed token storage details");
  });

  it("rejects foreign server and channel IDs even when the creator owns both servers", async () => {
    const { token } = await createBot();
    for (const path of [
      `/server/${foreignServerId}`,
      `/channel/server/${foreignServerId}`,
      `/message/channel/${foreignChannelId}`,
    ]) {
      const result = await apiFetch(env.baseUrl, path, { token });
      denied(result.res.status, `GET ${path}`);
    }
    denied((await send(token, foreignChannelId, { serverId })).res.status, "foreign channel send");
    assert.equal(await database.Message.count({ where: { channelId: foreignChannelId } }), 0);
    assert.equal((await read(token)).res.status, 200);
  });

  it("finds its own server, and only that one, in its server list", async () => {
    const { token } = await createBot();
    const listed = await apiFetch(env.baseUrl, "/server/list", { token });
    assert.equal(listed.res.status, 200);
    assert.deepEqual(
      listed.json.servers.map((server: any) => server.id),
      [serverId],
    );
  });

  it("cannot reveal, edit, delete, pin or react to a foreign message through an allowed channel ID", async () => {
    const { token } = await createBot({
      roleIds: [roles.moderator.id],
      channelPermissionMask: serializePermissions(
        combineChannelPermissions("view_channel", "send_messages", "manage_messages", "manage_pins", "add_reactions"),
      ),
    });
    const original = await send(owner.token, foreignChannelId, { content: "foreign secret" });
    assert.equal(original.res.status, 200);
    const messageId = original.json.message.id;
    const attacks = [
      { method: "GET", suffix: `/around/${messageId}` },
      { method: "PATCH", suffix: `/${messageId}`, body: { content: "changed" } },
      { method: "DELETE", suffix: `/${messageId}` },
      { method: "POST", suffix: `/pin/${messageId}` },
      { method: "PUT", suffix: `/${messageId}/reactions`, body: { emoji: "👍" } },
    ];
    for (const attack of attacks) {
      const result = await apiFetch(env.baseUrl, `/message/channel/${channelId}${attack.suffix}`, { token, ...attack });
      denied(result.res.status, `${attack.method} mismatched message ID`);
      assert.ok(!JSON.stringify(result.json).includes("foreign secret"));
    }
    const unchanged = await database.Message.findByPk(messageId);
    assert.ok(unchanged, "foreign message was deleted");
    assert.equal(unchanged.content, "foreign secret");
  });

  it("cannot reference a foreign message when posting into its own server", async () => {
    const { token } = await createBot();
    const original = await send(owner.token, foreignChannelId, { content: "foreign reply target" });
    assert.equal(original.res.status, 200);
    const reply = await send(token, channelId, { replyToMessageId: original.json.message.id });
    assert.ok([400, 403, 404].includes(reply.res.status));
    assert.equal(await database.Message.count({ where: { channelId } }), 0);
  });

  it("hides private server channels and refuses both reads and writes without the access role", async () => {
    const { token } = await createBot();
    const staff = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "staff", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [roles.moderator.id] },
    });
    assert.equal(staff.res.status, 200);
    const privateId = staff.json.channel.id;
    const listed = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, { token });
    assert.equal(listed.res.status, 200);
    assert.ok(!listed.json.channels.some((channel: any) => channel.id === privateId));
    denied((await read(token, privateId)).res.status, "private channel read");
    denied((await send(token, privateId)).res.status, "private channel send");
  });

  it("caps an admin role's channel and server permissions after role expansion", async () => {
    const { bot, token } = await createBot({
      channelPermissionMask: serializePermissions(channelPermissions.view_channel),
    });
    // Simulate an existing assigned role being promoted after creation. The bot's
    // saved privilege cap must still apply, including after cached lookups.
    assert.equal((await read(token)).res.status, 200);
    await database.ServerRole.update(
      { serverPermissionMask: serializePermissions(serverPermissions.server_admin) },
      { where: { id: roles.member.id } },
    );
    await redis.permissionCache.invalidateRolePermissions(serverId, roles.member.id);
    assert.equal((await read(token)).res.status, 200);
    denied((await send(token)).res.status, "send outside the saved cap");
    assert.equal(await PermissionService.getUserServerPermissions(serverId, bot.userId), 0n);
    const effective = await PermissionService.getUserChannelPermissions(channelId, bot.userId);
    assert.equal(effective & channelPermissions.send_messages, 0n);
    assert.equal(effective & channelPermissions.view_channel, channelPermissions.view_channel);
  });

  it("takes away cached access as soon as the assigned role loses permission", async () => {
    const { token } = await createBot();
    assert.equal((await send(token)).res.status, 200);
    const updated = await apiFetch(env.baseUrl, `/role/${serverId}/${roles.member.id}`, {
      method: "PATCH",
      token: owner.token,
      body: { defaultChannelPermissions: { view_channel: true, send_messages: false } },
    });
    assert.equal(updated.res.status, 200);
    assert.equal((await read(token)).res.status, 200);
    denied((await send(token)).res.status, "send after role permission removal");
  });

  for (const change of ["membership", "create_bots", "ban"] as const) {
    it(`suspends delegated bots after the approving human loses ${change}, with recovery through admin reapproval`, async () => {
      const { delegate, bot, token } = await createDelegatedBot();
      assert.equal((await read(token)).res.status, 200);
      // Write directly to leave old caches in place: runtime policy must re-read
      // approving authority even before distributed invalidation arrives.
      if (change === "membership") {
        await database.ServerMember.destroy({ where: { serverId, userId: delegate.id } });
      } else if (change === "create_bots") {
        await database.ServerRole.update(
          { serverPermissionMask: serializePermissions(0n) },
          { where: { id: roles.moderator.id } },
        );
      } else {
        await database.ServerBan.create({ serverId, userId: delegate.id, bannedBy: owner.id });
      }
      denied((await read(token)).res.status, `approving human lost ${change}`);
      const reapproved = await apiFetch(env.baseUrl, `${botPath()}/${bot.id}/rotate-token`, {
        method: "POST",
        token: owner.token,
      });
      assert.equal(reapproved.res.status, 200);
      assert.equal(reapproved.json.bot.createdBy, delegate.id, "the creator remains in the audit history");
      assert.equal((await database.ServerBot.findByPk(bot.id)).authorizedBy, owner.id);
      assert.equal((await read(reapproved.json.token)).res.status, 200);
      denied((await read(token)).res.status, "credential before reapproval");
    });
  }

  it("intersects bot writes with the approving human's live channel permissions and timeout", async () => {
    const { delegate, token } = await createDelegatedBot();
    assert.equal((await send(token)).res.status, 200);
    await database.ServerMember.update(
      { timeoutUntil: new Date(Date.now() + 60_000) },
      { where: { serverId, userId: delegate.id } },
    );
    denied((await send(token)).res.status, "timed-out approving human");
    await database.ServerMember.update({ timeoutUntil: null }, { where: { serverId, userId: delegate.id } });
    assert.equal((await send(token)).res.status, 200);
    await database.ServerRole.update(
      { defaultChannelPermissionMask: serializePermissions(channelPermissions.view_channel) },
      { where: { id: roles.moderator.id } },
    );
    assert.equal((await read(token)).res.status, 200);
    denied((await send(token)).res.status, "approving human lost send_messages");
  });

  it("withdraws a private channel when the approving human loses its access role", async () => {
    const { token } = await createDelegatedBot();
    const staff = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: {
        name: "delegated staff",
        type: "SERVER_TEXT",
        isPrivate: true,
        accessRoleIds: [roles.moderator.id, roles.member.id],
      },
    });
    assert.equal(staff.res.status, 200);
    const privateId = staff.json.channel.id;
    assert.equal((await read(token, privateId)).res.status, 200);
    await database.ChannelServerRole.destroy({ where: { channelId: privateId, roleId: roles.moderator.id } });
    denied((await read(token, privateId)).res.status, "approving human lost private access");
    const listed = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, { token });
    assert.equal(listed.res.status, 200);
    assert.ok(!listed.json.channels.some((channel: any) => channel.id === privateId));
  });

  it("rejects unapproved account, DM, voice, upload, server administration and bot-management routes", async () => {
    const { token } = await createBot();
    const requests = [
      { method: "GET", path: `/user/${owner.guid}/profile` },
      { method: "PATCH", path: "/user", body: { displayName: "Human impersonation" } },
      { method: "GET", path: "/channel/private" },
      { method: "POST", path: "/channel/private", body: { userGuids: [owner.guid] } },
      { method: "GET", path: `/livekit/token/${channelId}` },
      { method: "POST", path: "/media/pending", body: { mediaType: "message_attachment" } },
      { method: "POST", path: "/server", body: { name: "Unauthorized server" } },
      { method: "PATCH", path: `/server/${serverId}`, body: { name: "Unauthorized rename" } },
      { method: "GET", path: botPath() },
      { method: "POST", path: botPath(), body: { name: "Nested bot" } },
      { method: "GET", path: "/search?q=secret" },
      { method: "GET", path: "/message/urgent" },
      {
        method: "POST",
        path: `/message/channel/${channelId}/1/forward`,
        body: { targetChannelId: foreignChannelId },
      },
    ];
    for (const { path, ...options } of requests) {
      const result = await apiFetch(env.baseUrl, path, { token, ...options });
      denied(result.res.status, `${options.method} ${path}`);
    }
    assert.equal((await read(token)).res.status, 200);
  });

  it("cannot exchange a bot credential into a human login or refresh session", async () => {
    const { bot, token } = await createBot();
    for (const [path, body] of [
      ["/auth/email/refresh", { refreshToken: token }],
      ["/auth/email/check", { loginToken: token }],
    ] as const) {
      // No bearer header: these public routes must reject the credential type themselves.
      const result = await apiFetch(env.baseUrl, path, { method: "POST", body });
      denied(result.res.status, path);
      assert.equal(result.json.token, undefined);
      assert.equal(result.json.refreshToken, undefined);
    }
    assert.equal(await database.UserToken.count({ where: { userId: bot.userId, tokenType: "SESSION" } }), 0);
  });

  it("allows server audit access only when both its role and selected privilege grant it", async () => {
    const role = await apiFetch(env.baseUrl, `/role/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: {
        name: "Bot audit reader",
        permissions: { view_audit_log: true },
        defaultChannelPermissions: { view_channel: true },
      },
    });
    assert.equal(role.res.status, 201);
    const capped = await createBot({
      roleIds: [role.json.role.id],
      channelPermissionMask: serializePermissions(channelPermissions.view_channel),
    });
    denied(
      (await apiFetch(env.baseUrl, `/server/${serverId}/audit-log`, { token: capped.token })).res.status,
      "audit outside cap",
    );
    const granted = await createBot({
      name: "Audit bot",
      roleIds: [role.json.role.id],
      serverPermissionMask: serializePermissions(serverPermissions.view_audit_log),
      channelPermissionMask: serializePermissions(channelPermissions.view_channel),
    });
    const audit = await apiFetch(env.baseUrl, `/server/${serverId}/audit-log`, { token: granted.token });
    assert.equal(audit.res.status, 200);
    assert.ok(!JSON.stringify(audit.json).includes(granted.token));
    denied(
      (await apiFetch(env.baseUrl, `/server/${foreignServerId}/audit-log`, { token: granted.token })).res.status,
      "foreign audit log",
    );
  });

  it("prevents a human from inviting a bot elsewhere, starting its DMs, friending it or transferring ownership", async () => {
    const { bot } = await createBot();
    for (const [path, body] of [
      [`/server/${foreignServerId}/invites`, { userGuid: bot.userGuid }],
      ["/channel/private", { userGuids: [bot.userGuid] }],
      ["/friends/request", { recipientGuid: bot.userGuid }],
      [`/server/${serverId}/transfer`, { userGuid: bot.userGuid }],
    ] as const) {
      const result = await apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body });
      denied(result.res.status, `human mutation ${path}`);
    }
    assert.equal(await database.ServerMember.count({ where: { userId: bot.userId } }), 1);
    assert.equal(await database.ChannelMember.count({ where: { userId: bot.userId } }), 0);
    assert.equal((await database.Server.findByPk(serverId)).createdBy, owner.id);
    const peer = await createTestUser("bot-peer@example.test");
    const privateChannel = await ChannelService.createPrivateChannel([owner.id, peer.id]);
    await assert.rejects(() => ChannelMemberService.addMember(privateChannel.id, bot.userId), /own server/i);
    assert.equal(await database.ChannelMember.count({ where: { userId: bot.userId } }), 0);
  });

  it("requires the Bots lifecycle for role membership changes, including bulk role edits", async () => {
    const { bot } = await createBot();
    const requests = [
      { method: "POST", path: `/role/${serverId}/member/${bot.userGuid}`, body: { roleId: roles.moderator.id } },
      { method: "PUT", path: `/role/${serverId}/member/${bot.userGuid}`, body: { roleIds: [roles.guest.id] } },
      { method: "DELETE", path: `/role/${serverId}/member/${bot.userGuid}/${roles.member.id}` },
      { method: "PUT", path: `/role/${serverId}/${roles.moderator.id}/members`, body: { userGuids: [bot.userGuid] } },
      { method: "PUT", path: `/role/${serverId}/${roles.member.id}/members`, body: { userGuids: [] } },
    ];
    for (const { path, ...options } of requests) {
      const result = await apiFetch(env.baseUrl, path, { token: owner.token, ...options });
      denied(result.res.status, `${options.method} ${path}`);
    }
    const held = await database.ServerMemberRole.findAll({ where: { serverId, userId: bot.userId } });
    assert.deepEqual(
      held.map((role) => role.roleId),
      [roles.member.id],
    );
  });

  it("invalidates the previous token on rotation and preserves the bot identity", async () => {
    const { bot, token } = await createBot();
    assert.equal((await read(token)).res.status, 200);
    const rotated = await apiFetch(env.baseUrl, `${botPath()}/${bot.id}/rotate-token`, {
      method: "POST",
      token: owner.token,
    });
    assert.equal(rotated.res.status, 200);
    assert.equal(rotated.json.bot.userId, bot.userId);
    assert.equal(typeof rotated.json.token, "string");
    assert.ok(rotated.json.token !== token);
    denied((await read(token)).res.status, "rotated credential");
    assert.equal((await read(rotated.json.token)).res.status, 200);
  });

  it("immediately refuses disabled and deleted bots", async () => {
    const first = await createBot();
    assert.equal((await read(first.token)).res.status, 200);
    const disabled = await apiFetch(env.baseUrl, `${botPath()}/${first.bot.id}`, {
      method: "PATCH",
      token: owner.token,
      body: { enabled: false },
    });
    assert.equal(disabled.res.status, 200);
    denied((await read(first.token)).res.status, "disabled bot");
    const second = await createBot({ name: "Disposable bot" });
    assert.equal((await read(second.token)).res.status, 200);
    const deleted = await apiFetch(env.baseUrl, `${botPath()}/${second.bot.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.ok([200, 204].includes(deleted.res.status));
    denied((await read(second.token)).res.status, "deleted bot");
  });

  it("rejects expired credentials and bots without server membership", async () => {
    const first = await createBot();
    const stored = await TokenService.findByToken(first.token);
    assert.ok(stored);
    await database.UserToken.update({ expiresAt: new Date(0) }, { where: { id: stored.id } });
    denied((await read(first.token)).res.status, "expired bot credential");
    const second = await createBot({ name: "Former member" });
    await database.ServerMember.destroy({ where: { serverId, userId: second.bot.userId } });
    denied((await read(second.token)).res.status, "bot missing its server membership");
  });

  it("delivers allowed channel messages without leaking private, foreign or human account events", async () => {
    const { bot, token } = await createBot();
    const staff = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "staff", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [roles.moderator.id] },
    });
    assert.equal(staff.res.status, 200);
    const socket = await connectBot(token);
    const events: Array<{ event: string; payload: any }> = [];
    socket.onAny((event, payload) => events.push({ event, payload }));
    await send(owner.token, foreignChannelId, { content: "foreign websocket secret" });
    await send(owner.token, staff.json.channel.id, { content: "staff websocket secret" });
    await SocketService.emitToUser(bot.userId, "security-test:account", { secret: "human account event" });
    SocketService.emitToEveryone("security-test:everyone", { secret: "human broadcast" });
    const delivered = waitForEventWithPredicate(
      socket,
      SocketEventType.CHANNEL_MESSAGE_ADDED,
      (data) => data.message?.content === "allowed sentinel",
    );
    const sent = await send(owner.token, channelId, { content: "allowed sentinel" });
    assert.equal(sent.res.status, 200);
    await delivered;
    const serialized = JSON.stringify(events);
    for (const secret of [
      "foreign websocket secret",
      "staff websocket secret",
      "human account event",
      "human broadcast",
    ])
      assert.ok(!serialized.includes(secret), `bot received ${secret}`);
  });

  it("disconnects an active bot socket on rotation and rejects the revoked token on reconnect", async () => {
    const { bot, token } = await createBot();
    const socket = await connectBot(token);
    const disconnected = waitForEvent(socket, "disconnect");
    const rotated = await apiFetch(env.baseUrl, `${botPath()}/${bot.id}/rotate-token`, {
      method: "POST",
      token: owner.token,
    });
    assert.equal(rotated.res.status, 200);
    await disconnected;
    const rejected = waitForEvent(socket, "connect_error");
    socket.connect();
    await rejected;
    assert.equal(socket.connected, false);
  });

  it("rechecks live permission caps for inbound typing and outbound messages on an existing socket", async () => {
    const { bot, token } = await createBot();
    const socket = await connectBot(token);
    assert.equal((await emitWithCallback(socket, SocketEventType.TYPING_START, { channelId })).success, true);
    assert.ok((await emitWithCallback(socket, SocketEventType.TYPING_START, { channelId: foreignChannelId })).error);
    assert.ok((await emitWithCallback(socket, SocketEventType.TYPING_START, { channelId: voiceChannelId })).error);
    const events: any[] = [];
    socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (data) => events.push(data));
    // Change persisted policy without notifying sockets, simulating another worker
    // before its disconnect notification arrives. Old caches must not grant access.
    await database.ServerBot.update({ channelPermissionMask: serializePermissions(0n) }, { where: { id: bot.id } });
    assert.ok((await emitWithCallback(socket, SocketEventType.TYPING_START, { channelId })).error);
    assert.equal((await send(owner.token, channelId, { content: "removed access secret" })).res.status, 200);
    const barrier = waitForEvent(socket, "security-test:barrier");
    env.io.to(SocketService.botRoom(bot.userId)).emit("security-test:barrier");
    await barrier;
    assert.deepEqual(events, []);
  });

  it("stops live event delivery as soon as the approving human loses delegation", async () => {
    const { bot, token } = await createDelegatedBot();
    const socket = await connectBot(token);
    const events: any[] = [];
    socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (data) => events.push(data));
    await database.ServerRole.update(
      { serverPermissionMask: serializePermissions(0n) },
      { where: { id: roles.moderator.id } },
    );
    assert.equal((await send(owner.token, channelId, { content: "former delegation secret" })).res.status, 200);
    const barrier = waitForEvent(socket, "security-test:barrier");
    env.io.to(SocketService.botRoom(bot.userId)).emit("security-test:barrier");
    await barrier;
    assert.deepEqual(events, []);
    denied((await read(token)).res.status, "revoked delegation on HTTP");
  });

  it("revokes all server bot credentials and live connections when its server is deleted", async () => {
    const { bot, token } = await createBot();
    const socket = await connectBot(token);
    const disconnected = waitForEvent(socket, "disconnect");
    const deleted = await apiFetch(env.baseUrl, `/server/${serverId}`, { method: "DELETE", token: owner.token });
    assert.equal(deleted.res.status, 200);
    await disconnected;
    assert.equal(await database.UserToken.count({ where: { userId: bot.userId } }), 0);
    denied((await read(token)).res.status, "deleted server's bot");
  });
});
