import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import jwt from "jsonwebtoken";

// import database from "../../models/index.js";
import { SocketEventType } from "@refract-chat/sdk";
import { createTestServer, createTestUser, apiFetch, befriend } from "../helpers";
import ChannelService from "../../src/services/channel";
import SocketService from "../../src/services/socket";
import storage from "../../src/redis/redis";

let httpServer: http.Server;
let baseUrl: string;

let user1: { id: number; guid: string; username: string; token: string };
let user2: { id: number; guid: string; username: string; token: string };

describe("livekit api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    user1 = await createTestUser("livekit1@test.com");
    user2 = await createTestUser("livekit2@test.com");
  });

  after(async () => {
    httpServer.close();
  });

  it("generate token for server channel (happy path)", async () => {
    // create server with channel
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "livekit test server" },
    });
    const testServerId = createJson.server.id;

    // get the default "general" channel
    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    const channel = channelsJson.channels[0];

    const { res, json } = await apiFetch(baseUrl, `/livekit/token/${channel.id}`, {
      method: "GET",
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.participantToken && typeof json.participantToken === "string");
    const grants = jwt.verify(json.participantToken, process.env.LIVEKIT_API_SECRET!, {
      algorithms: ["HS256"],
    }) as jwt.JwtPayload;
    assert.equal(grants.video.roomAdmin, false, "even a server owner gets a participant token, not a management token");
    assert.equal(grants.video.ingressAdmin, false);
    assert.strictEqual(json.serverUrl, process.env.LIVEKIT_PUBLIC_URL);
    assert.equal(json.roomName, channel.guid);
    assert.equal(json.roomName, grants.video.room, "the response must name the actual signed LiveKit room");
  });

  it("tells the call which participants are in it from the mobile app", async () => {
    const channel = await ChannelService.createPrivateChannel([user1.id, user2.id]);
    const attributes = async (headers?: Record<string, string>) => {
      const { res, json } = await apiFetch(baseUrl, `/livekit/token/${channel.id}`, { token: user1.token, headers });
      assert.strictEqual(res.status, 200);
      const grants = jwt.verify(json.participantToken, process.env.LIVEKIT_API_SECRET!, {
        algorithms: ["HS256"],
      }) as jwt.JwtPayload;
      return grants.attributes ?? {};
    };

    assert.equal((await attributes({ "X-Refract-Client": "mobile" })).client, "mobile");
    // a browser or the desktop app sends nothing, and anything else counts as that
    for (const headers of [undefined, { "X-Refract-Client": "desktop" }, { "X-Refract-Client": "phone" }]) {
      const named = await attributes(headers);
      assert.equal(named.client, undefined, JSON.stringify(headers));
      assert.equal(named.userId, String(user1.id), "the rest of the attributes are unchanged");
    }
  });

  it("generate token for private channel (happy path)", async () => {
    // create private channel between two users
    const channel = await ChannelService.createPrivateChannel([user1.id, user2.id]);

    const { res, json } = await apiFetch(baseUrl, `/livekit/token/${channel.id}`, {
      method: "GET",
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.participantToken && typeof json.participantToken === "string");
    assert.strictEqual(json.serverUrl, process.env.LIVEKIT_PUBLIC_URL);
    const grants = jwt.verify(json.participantToken, process.env.LIVEKIT_API_SECRET!, {
      algorithms: ["HS256"],
    }) as jwt.JwtPayload;
    assert.equal(json.roomName, channel.guid);
    assert.equal(json.roomName, grants.video.room, "private room names must be portable across instances");
  });

  it("rings a direct message only as its call starts, not when someone answers it", async () => {
    // a call rings only someone who lets the caller message them
    await befriend(user1.id, user2.id);
    const channel = await ChannelService.createPrivateChannel([user1.id, user2.id]);
    const rings: { exceptUserId: number; event: string }[] = [];
    const emitToChannelExcept = SocketService.emitToChannelExcept;
    SocketService.emitToChannelExcept = async (_channelId: number, exceptUserId: number, event: string) => {
      if (event === SocketEventType.CHANNEL_CALL_RINGING) rings.push({ exceptUserId, event });
    };
    try {
      assert.strictEqual(
        (await apiFetch(baseUrl, `/livekit/token/${channel.id}`, { token: user1.token })).res.status,
        200,
      );
      assert.deepEqual(rings, [{ exceptUserId: user1.id, event: SocketEventType.CHANNEL_CALL_RINGING }]);

      // user1 is in the call now; user2 joining answers it, and must not ring user1's other devices
      await storage.channelLive.addUserToChannel(channel.id, channel.guid, {
        id: user1.id,
        guid: "caller-guid",
        username: user1.username,
        isMuted: false,
        isDeaf: false,
        streams: [],
      });
      assert.strictEqual(
        (await apiFetch(baseUrl, `/livekit/token/${channel.id}`, { token: user2.token })).res.status,
        200,
      );
      assert.equal(rings.length, 1);
    } finally {
      SocketService.emitToChannelExcept = emitToChannelExcept;
    }
  });

  it("missing channelId (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/livekit/token/", {
      method: "GET",
      token: user1.token,
    });

    console.log("Missing channelId response", res.status, json);

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "not_found");
  });

  it("invalid channelId (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/livekit/token/invalid", {
      method: "GET",
      token: user1.token,
    });

    console.log("Invalid channelId response", res.status, json);

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "channel_not_found");
  });

  it("channel not found (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/livekit/token/99999", {
      method: "GET",
      token: user1.token,
    });

    assert.strictEqual(res.status, 404);
    assert.strictEqual(json.error.code, "channel_not_found");
  });

  it("no access to channel (should fail)", async () => {
    // create server as user1
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "private livekit server" },
    });
    const testServerId = createJson.server.id;

    // get all channels for server
    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, { token: user1.token });
    const channel = channelsJson.channels[0];

    console.log("Created channel for no access test:", channel);

    // user2 tries to get token (not a member)
    const { res, json } = await apiFetch(baseUrl, `/livekit/token/${channel.id}`, {
      method: "GET",
      token: user2.token,
    });

    console.log("No access response", res.status, json);

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("unauthorized (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/livekit/token/1", {
      method: "GET",
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });
});
