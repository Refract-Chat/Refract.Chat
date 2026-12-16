import assert from "node:assert/strict";
import { before, beforeEach, after, afterEach, describe, it } from "mocha";
import jwt from "jsonwebtoken";
import { TrackSource } from "livekit-server-sdk";
import { combineChannelPermissions, serializePermissions, SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import storage from "../../src/redis/redis";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import TokenService from "../../src/services/token";
import LivekitRoomService from "../../src/services/livekitRoom";
import ChannelRoleService from "../../src/services/channelRole";
import PermissionService from "../../src/services/permission";
import MediaService from "../../src/services/media";
import SocketService from "../../src/services/socket";
import { io as ioClient, type Socket } from "socket.io-client";
import { waitForEvent } from "../socket-helpers";
import { waitForSocketHandlers } from "../../src/routes/socket/socket";

describe("bot attachment and voice boundaries", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let owner: Awaited<ReturnType<typeof createTestUser>>;
  let serverId: number, channelId: number, voiceId: number, otherTextId: number, foreignVoiceId: number;
  let role: any;
  const sockets: Socket[] = [];
  const originalClient = LivekitRoomService.getClient;
  let participants: any[], updates: any[], removals: string[], offline: boolean;

  before(async () => {
    env = await createTestServer();
  });
  beforeEach(async () => {
    owner = await createTestUser("bot-media-owner@test.example");
    const created = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Bot media" },
    });
    assert.equal(created.res.status, 200);
    serverId = created.json.server.id;
    channelId = created.json.channels.text.id;
    voiceId = created.json.channels.voice.id;
    const other = await apiFetch(env.baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "Other text", type: "SERVER_TEXT" },
    });
    otherTextId = other.json.channel.id;
    const foreign = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Foreign" },
    });
    foreignVoiceId = foreign.json.channels.voice.id;
    const listed = await apiFetch(env.baseUrl, `/role/${serverId}`, { token: owner.token });
    role = listed.json.roles.find((item: any) => item.systemKey === "member");
    participants = [];
    updates = [];
    removals = [];
    offline = false;
    const online = () => {
      if (offline) throw new Error("provider unavailable");
    };
    LivekitRoomService.getClient = () =>
      ({
        getParticipant: async (_room: string, identity: string) => {
          online();
          const found = participants.find((item) => item.identity === identity);
          if (!found) throw Object.assign(new Error("missing"), { code: "not_found" });
          return found;
        },
        listParticipants: async () => {
          online();
          return [...participants];
        },
        updateParticipant: async (_room: string, identity: string, options: any) => {
          online();
          updates.push(options.permission);
          const found = participants.find((item) => item.identity === identity);
          found.permission = options.permission;
          return found;
        },
        removeParticipant: async (_room: string, identity: string) => {
          online();
          removals.push(identity);
          participants = participants.filter((item) => item.identity !== identity);
        },
      }) as any;
  });
  afterEach(() => {
    LivekitRoomService.getClient = originalClient;
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });
  after(async () => {
    await new Promise<void>((resolve) => env.io.close(() => resolve()));
  });

  async function createBot(...permissions: Parameters<typeof combineChannelPermissions>) {
    const result = await apiFetch(env.baseUrl, `/server/${serverId}/bots`, {
      method: "POST",
      token: owner.token,
      body: {
        name: "Media helper",
        roleIds: [role.id],
        serverPermissionMask: "0",
        channelPermissionMask: serializePermissions(combineChannelPermissions(...permissions)),
      },
    });
    assert.equal(result.res.status, 201, JSON.stringify(result.json));
    return result.json as { bot: any; token: string };
  }
  async function upload(
    token: string,
    target: number | undefined = channelId,
    type = "message_attachment",
    body?: any,
  ) {
    const query = new URLSearchParams({ mediaType: type, filename: "report.txt", mimeType: "text/plain" });
    if (target !== undefined) query.set("channelId", String(target));
    const response = await fetch(`${env.baseUrl}/media/pending?${query}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": body ? "application/json" : "application/octet-stream",
      },
      body: body ? JSON.stringify(body) : Buffer.from("Build completed"),
    });
    return { res: response, json: (await response.json()) as any };
  }
  const send = (token: string, mediaId: number, target = channelId) =>
    apiFetch(env.baseUrl, `/message/channel/${target}`, {
      method: "POST",
      token,
      body: { content: "Report", mediaIds: [mediaId] },
    });
  async function join(token: string) {
    const result = await apiFetch(env.baseUrl, `/livekit/token/${voiceId}`, { token });
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    const raw = result.json.participantToken;
    assert.equal(typeof raw, "string");
    const payload = jwt.verify(raw, process.env.LIVEKIT_API_SECRET!) as any;
    const participant: any = {
      identity: payload.sub,
      metadata: payload.metadata,
      permission: {
        canSubscribe: false,
        canPublish: false,
        canPublishData: false,
        canUpdateMetadata: false,
        canPublishSources: [],
      },
    };
    participants.push(participant);
    const channel = await database.Channel.findByPk(voiceId);
    return { channel, payload, participant };
  }

  it("binds bot uploads to an allowed text channel and checks attachment downloads", async () => {
    const { bot, token } = await createBot("view_channel", "send_messages", "upload_files");
    const uploaded = await upload(token);
    assert.equal(uploaded.res.status, 200, JSON.stringify(uploaded.json));
    const media = await database.Media.findByPk(uploaded.json.media.id);
    assert.equal(media.botChannelId, channelId);
    assert.equal(media.createdBy, bot.userId);
    assert.equal((await send(token, media.id, otherTextId)).res.status, 403);
    assert.equal((await send(token, media.id)).res.status, 200);
    const downloaded = await fetch(`${env.baseUrl}/media/message_attachment/${media.guid}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(downloaded.status, 200);
    assert.equal(await downloaded.text(), "Build completed");
    await ChannelRoleService.setOverride(serverId, channelId, role.id, 0n, combineChannelPermissions("view_channel"));
    assert.equal(
      (
        await fetch(`${env.baseUrl}/media/message_attachment/${media.guid}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
      404,
    );
  });

  it("rejects missing, voice, foreign, JSON and profile upload contexts before storing media", async () => {
    const { token } = await createBot("view_channel", "send_messages", "upload_files", "connect");
    const missingQuery = await fetch(`${env.baseUrl}/media/pending?mediaType=message_attachment&filename=x.txt`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
      body: "x",
    });
    assert.equal(missingQuery.status, 403);
    for (const target of [voiceId, foreignVoiceId, 999999]) assert.equal((await upload(token, target)).res.status, 403);
    assert.equal((await upload(token, channelId, "user_icon")).res.status, 403);
    assert.equal(
      (
        await upload(token, channelId, "message_attachment", {
          mediaType: "user_icon",
          filename: "x.png",
          file: "aA==",
        })
      ).res.status,
      403,
    );
    assert.equal(await database.Media.count(), 0);
  });

  it("enforces upload caps again when attaching and denies another user's pending file", async () => {
    const { token } = await createBot("view_channel", "send_messages", "upload_files");
    const other = await MediaService.createPendingMedia(
      owner.id,
      "message_attachment",
      Buffer.from("private"),
      "private.txt",
    );
    assert.equal((await send(token, other.id)).res.status, 400);
    const uploaded = await upload(token);
    assert.equal(uploaded.res.status, 200);
    await ChannelRoleService.setOverride(serverId, channelId, role.id, 0n, combineChannelPermissions("upload_files"));
    assert.equal((await send(token, uploaded.json.media.id)).res.status, 403);
    assert.equal((await upload(token)).res.status, 403);
  });

  it("does not download attachments linked only to a foreign server", async () => {
    const { token } = await createBot("view_channel", "send_messages", "upload_files");
    const foreignVoice = await database.Channel.findByPk(foreignVoiceId);
    const foreignText = await database.Channel.findOne({
      where: { serverId: foreignVoice.serverId, type: "SERVER_TEXT" },
    });
    const media = await MediaService.createPendingMedia(
      owner.id,
      "message_attachment",
      Buffer.from("Foreign report"),
      "foreign.txt",
    );
    assert.equal((await send(owner.token, media.id, foreignText.id)).res.status, 200);
    const response = await fetch(`${env.baseUrl}/media/message_attachment/${media.guid}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 404);
    assert.ok(!(await response.text()).includes("Foreign report"));
  });

  it("admits voice only with connect and grants only selected media sources", async () => {
    const noVoice = await createBot("view_channel", "send_messages");
    assert.equal((await apiFetch(env.baseUrl, `/livekit/token/${voiceId}`, { token: noVoice.token })).res.status, 403);
    const { token } = await createBot("view_channel", "connect", "speak");
    for (const target of [foreignVoiceId, channelId])
      assert.equal((await apiFetch(env.baseUrl, `/livekit/token/${target}`, { token })).res.status, 403);
    const { channel, payload, participant } = await join(token);
    assert.equal(payload.video.canSubscribe, false);
    assert.equal(payload.video.canPublish, false);
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), true);
    assert.deepEqual(participant.permission.canPublishSources, [TrackSource.MICROPHONE]);
    assert.equal(participant.permission.canPublishData, false);
    assert.equal(participant.permission.canUpdateMetadata, false);
    await ChannelRoleService.setOverride(serverId, voiceId, role.id, 0n, combineChannelPermissions("speak"));
    await PermissionService.invalidateChannelPermissions(serverId, voiceId);
    assert.equal(participant.permission.canPublish, false);
    assert.equal(participant.permission.canSubscribe, true);
  });

  it("lets a bot in the call report itself deafened without being muted", async () => {
    const { bot, token } = await createBot("view_channel", "connect", "speak");
    const setState = (target: number, body: any) =>
      apiFetch(env.baseUrl, `/livekit/state/${target}`, { method: "PATCH", token, body });
    const deafened = { isMuted: false, isDeaf: true };
    assert.equal((await setState(voiceId, deafened)).res.status, 403, "not in the call yet");
    await join(token);
    for (const target of [foreignVoiceId, channelId]) assert.equal((await setState(target, deafened)).res.status, 403);

    const result = await setState(voiceId, deafened);
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.deepEqual([result.json.isMuted, result.json.isDeaf], [false, true]);
    const listed = async () =>
      (await storage.channelLive.getChannelLive(voiceId))?.users.find((user) => user.id === bot.userId);
    assert.deepEqual([(await listed())?.isMuted, (await listed())?.isDeaf], [false, true]);
    // a later write, such as its microphone being published, keeps both
    await storage.channelLive.addUserMediaStream(voiceId, bot.userId, { streamType: "audio", streamData: {} });
    assert.deepEqual([(await listed())?.isMuted, (await listed())?.isDeaf], [false, true]);
  });

  it("issues a bot voice token only in its own server's voice channels, even asked directly", async () => {
    const { bot, token } = await createBot("view_channel", "connect", "speak");
    const user = await database.User.findByPk(bot.userId);
    const claims = await TokenService.validate(token);
    const issue = async (id: number) => {
      const channel = await database.Channel.findByPk(id);
      return TokenService.generateLivekitToken(
        user.id,
        user.guid,
        channel.id,
        channel.guid,
        user.username,
        claims!.guid,
      );
    };
    // the route refuses these first; the token service holds the same line on its own
    assert.equal(await issue(foreignVoiceId), null);
    assert.equal(await issue(channelId), null);
    assert.notEqual(await issue(voiceId), null);
  });

  it("persists voice revocation through provider failure when the BOT token rotates", async () => {
    const { bot, token } = await createBot("view_channel", "connect", "speak");
    const { channel, participant } = await join(token);
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), true);
    offline = true;
    const rotated = await apiFetch(env.baseUrl, `/server/${serverId}/bots/${bot.id}/rotate-token`, {
      method: "POST",
      token: owner.token,
    });
    assert.equal(rotated.res.status, 200);
    assert.equal(await TokenService.validate(token), null);
    assert.equal(await database.UserToken.count({ where: { userId: bot.userId, tokenType: "LIVEKIT" } }), 0);
    assert.equal(await database.VoiceEnforcement.count({ where: { action: "remove", roomName: channel.guid } }), 1);
    offline = false;
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), false);
    assert.ok(removals.includes(participant.identity));
  });

  it("rechecks approved bots when the approving human loses access", async () => {
    const { token } = await createBot("view_channel", "connect", "speak");
    const { channel, participant } = await join(token);
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), true);
    await database.ServerMember.destroy({ where: { serverId, userId: owner.id } });
    await LivekitRoomService.reconcilePermissions({ serverId }, owner.id);
    assert.ok(removals.includes(participant.identity));
    assert.equal((await apiFetch(env.baseUrl, `/livekit/token/${voiceId}`, { token })).res.status, 401);
  });

  it("sends voice events only to current scoped bot sessions with connect", async () => {
    const { bot, token } = await createBot("view_channel", "connect");
    const socket = ioClient(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token },
      transports: ["websocket"],
      autoConnect: false,
      reconnection: false,
    });
    sockets.push(socket);
    const connected = waitForEvent(socket, "connect");
    socket.connect();
    await connected;
    await waitForSocketHandlers();
    const received = waitForEvent(socket, SocketEventType.CHANNEL_ROOM_STARTED);
    await SocketService.emitToChannel(voiceId, SocketEventType.CHANNEL_ROOM_STARTED, { channelId: voiceId });
    assert.equal(((await received) as any).channelId, voiceId);
    const observed: any[] = [];
    socket.on(SocketEventType.CHANNEL_ROOM_STARTED, (event) => observed.push(event));
    await SocketService.emitToChannel(foreignVoiceId, SocketEventType.CHANNEL_ROOM_STARTED, {
      channelId: foreignVoiceId,
    });
    await database.ServerBot.update(
      { channelPermissionMask: serializePermissions(combineChannelPermissions("view_channel")) },
      { where: { id: bot.id } },
    );
    await SocketService.emitToChannel(voiceId, SocketEventType.CHANNEL_ROOM_STARTED, { channelId: voiceId });
    // Delivery is ordered on the socket. Receiving a later packet proves the
    // forbidden events had their chance to arrive, even on a busy runner.
    const barrier = waitForEvent(socket, "voice-test:barrier");
    env.io.to(SocketService.botRoom(bot.userId)).emit("voice-test:barrier");
    await barrier;
    assert.deepEqual(observed, []);
  });
});
