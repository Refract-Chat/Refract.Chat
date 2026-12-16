import assert from "node:assert/strict";
import { after, before, describe, it } from "mocha";
import { io as connectSocket } from "socket.io-client";
import { SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import storage from "../../src/redis/redis";
import BotRateLimitService, { BOT_RATE_LIMITS, type BotRateBucket } from "../../src/services/botRateLimit";
import { botRequestBucket } from "../../src/middleware/botRateLimit";
import { apiFetch, createTestServer, createTestUser } from "../helpers";

describe("bot rate limit API", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  before(async () => {
    env = await createTestServer();
  });
  after(async () => {
    await new Promise<void>((resolve) => env.io.close(() => resolve()));
  });

  async function fixture() {
    const owner = await createTestUser("bot-rate-owner@example.test");
    const created = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "Bot rates" },
    });
    assert.equal(created.res.status, 200);
    const serverId = created.json.server.id;
    const role = await database.ServerRole.findOne({ where: { serverId, systemKey: "member" } });
    const input = { name: "Rate bot", roleIds: [role.id], serverPermissionMask: "0", channelPermissionMask: "3" };
    const path = `/server/${serverId}/bots`;
    const issued = await apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body: input });
    assert.equal(issued.res.status, 201);
    return {
      owner,
      path,
      input,
      serverId,
      channelId: created.json.channels.text.id,
      bot: issued.json.bot,
      token: issued.json.token,
    };
  }

  const exhaust = async (userId: number, serverId: number, bucket: BotRateBucket) => {
    await Promise.all(
      Array.from({ length: BOT_RATE_LIMITS[bucket].max }, () => BotRateLimitService.consume(userId, serverId, bucket)),
    );
  };

  it("returns 429 and Retry-After, preserves limits across token rotation, and leaves human reads available", async () => {
    const { owner, serverId, path, bot, token } = await fixture();
    await exhaust(bot.userId, serverId, "read");
    const denied = await apiFetch(env.baseUrl, `/server/${serverId}`, { token });
    assert.equal(denied.res.status, 429);
    assert.equal(denied.json.error.code, "rate_limited");
    assert.ok(Number(denied.res.headers.get("retry-after")) > 0);
    assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token: owner.token })).res.status, 200);
    const rotated = await apiFetch(env.baseUrl, `${path}/${bot.id}/rotate-token`, {
      method: "POST",
      token: owner.token,
      body: {},
    });
    assert.equal(rotated.res.status, 200);
    assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token: rotated.json.token })).res.status, 429);
    assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token })).res.status, 401);
  });

  it("rejects writes before their side effects while keeping the read allowance independent", async () => {
    const { serverId, channelId, bot, token } = await fixture();
    await exhaust(bot.userId, serverId, "write");
    const count = await database.Message.count();
    const denied = await apiFetch(env.baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token,
      body: { content: "Must not be persisted" },
    });
    assert.equal(denied.res.status, 429);
    assert.equal(await database.Message.count(), count);
    assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token })).res.status, 200);
  });

  it("fails closed with 503 if the Redis limiter cannot execute", async () => {
    const { serverId, token } = await fixture();
    const original = storage.client.eval;
    (storage.client as any).eval = async () => {
      throw new Error("isolated limiter outage");
    };
    try {
      const denied = await apiFetch(env.baseUrl, `/server/${serverId}`, { token });
      assert.equal(denied.res.status, 503);
      assert.equal(denied.json.error.code, "internal_server_error");
      assert.equal(denied.res.headers.get("retry-after"), null);
      assert.ok(!JSON.stringify(denied.json).includes(token));
    } finally {
      (storage.client as any).eval = original;
    }
    assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token })).res.status, 200);
  });

  it("limits human creation before mutation while allowing bot inventory reads", async () => {
    const { owner, path, input, serverId } = await fixture();
    await exhaust(owner.id, serverId, "manage-create");
    const count = await database.ServerBot.count();
    const denied = await apiFetch(env.baseUrl, path, { method: "POST", token: owner.token, body: input });
    assert.equal(denied.res.status, 429);
    assert.ok(Number(denied.res.headers.get("retry-after")) > 0);
    assert.equal(await database.ServerBot.count(), count);
    assert.equal((await apiFetch(env.baseUrl, path, { token: owner.token })).res.status, 200);
  });

  it("does not charge a server's management budget for requests from an outsider", async () => {
    const { serverId, path, input } = await fixture();
    const outsider = await createTestUser("bot-rate-outsider@example.test");
    const key = `bot-rate:{${serverId}}:manage-create:server`;
    const before = await storage.client.get(key);
    assert.equal(
      (await apiFetch(env.baseUrl, path, { method: "POST", token: outsider.token, body: input })).res.status,
      403,
    );
    assert.equal(await storage.client.get(key), before);
    assert.equal(await storage.client.get(`bot-rate:{${serverId}}:manage-create:user:${outsider.id}`), null);
  });

  it("classifies attachment and voice requests separately from ordinary reads and writes", () => {
    const bucket = (method: string, originalUrl: string) => botRequestBucket({ method, originalUrl } as any);
    assert.equal(bucket("POST", "/api/v1/media/pending?channelId=1"), "upload");
    assert.equal(bucket("GET", "/api/v1/livekit/token/1"), "voice");
    assert.equal(bucket("HEAD", "/api/v1/server/1"), "read");
    assert.equal(bucket("PUT", "/api/v1/message/channel/1/2/reactions"), "write");
  });

  it("connection exhaustion cannot be bypassed by reconnecting and does not spend the HTTP allowance", async () => {
    const { bot, serverId, token } = await fixture();
    await exhaust(bot.userId, serverId, "connect");
    const socket = connectSocket(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      autoConnect: false,
    });
    try {
      const refused = new Promise<Error>((resolve, reject) => {
        socket.once("connect_error", resolve);
        socket.once("connect", () => reject(new Error("An exhausted bot connected")));
      });
      socket.connect();
      assert.equal((await refused).message, "rate_limit_exceeded");
      assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token })).res.status, 200);
    } finally {
      socket.disconnect();
    }
  });

  it("packet exhaustion disconnects a bot before its typing handler and leaves HTTP reads available", async () => {
    const { bot, serverId, channelId, token } = await fixture();
    const socket = connectSocket(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      autoConnect: false,
    });
    try {
      const connected = new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
      });
      socket.connect();
      await connected;
      // Wait for a packet round trip so the session middleware and typing handler are registered.
      await new Promise<void>((resolve) => socket.emit(SocketEventType.TYPING_STOP, { channelId }, () => resolve()));
      await exhaust(bot.userId, serverId, "packet");
      const disconnected = new Promise<void>((resolve) => socket.once("disconnect", () => resolve()));
      socket.emit(SocketEventType.TYPING_START, { channelId });
      await disconnected;
      const live = await storage.channelLive.getChannelLive(channelId);
      assert.ok(!(live?.typing ?? []).some((user: any) => user.userId === bot.userId));
      assert.equal((await apiFetch(env.baseUrl, `/server/${serverId}`, { token })).res.status, 200);
    } finally {
      socket.disconnect();
    }
  });
});
