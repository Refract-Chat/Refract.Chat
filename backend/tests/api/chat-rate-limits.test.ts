import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import { createTestServer, createTestUser, apiFetch, setTestConfig } from "../helpers";
import UserService from "../../src/services/user";
import storage from "../../src/redis/redis";

async function enforcing<T>(
  operation: () => Promise<T>,
  mode: "production" | "development" = "production",
): Promise<T> {
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = mode;
  try {
    return await operation();
  } finally {
    process.env.NODE_ENV = environment;
  }
}

describe("saved message limits on the mounted API", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let owner: Awaited<ReturnType<typeof createTestUser>>;
  let other: Awaited<ReturnType<typeof createTestUser>>;
  let channelId: number;
  let messageId: number;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    owner = await createTestUser("chat-limit-owner@example.test");
    other = await createTestUser("chat-limit-other@example.test");
    await UserService.setInstanceRole(owner.id, "ADMIN");
    const server = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "limit test" },
    });
    channelId = server.json.channels.text.id;
    const message = await apiFetch(env.baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: owner.token,
      body: { content: "original" },
    });
    messageId = message.json.message.id;
  });

  const request = (path: string, options: Parameters<typeof apiFetch>[2] = {}) =>
    enforcing(() => apiFetch(env.baseUrl, path, { token: owner.token, ...options }));
  const save = (rateLimits: Record<string, number>) =>
    request("/admin/config", {
      method: "PATCH",
      body: {
        values: Object.fromEntries(Object.entries(rateLimits).map(([key, value]) => [`rateLimits.${key}`, value])),
      },
    });

  it("shares message sends, polls and forwards per account, then applies admin changes without restart", async () => {
    assert.equal((await save({ messagesPerMinute: 3 })).res.status, 200);
    assert.equal(
      (await request(`/message/channel/${channelId}`, { method: "POST", body: { content: "first" } })).res.status,
      200,
    );
    assert.equal(
      (
        await request(`/message/channel/${channelId}/poll`, {
          method: "POST",
          body: { question: "Choose", options: ["One", "Two"], durationSeconds: 3600 },
        })
      ).res.status,
      200,
    );
    assert.equal(
      (
        await request(`/message/channel/${channelId}/${messageId}/forward`, {
          method: "POST",
          body: { targetChannelId: channelId },
        })
      ).res.status,
      200,
    );
    const blocked = await request(`/message/channel/${channelId}`, { method: "POST", body: { content: "blocked" } });
    assert.equal(blocked.res.status, 429);
    assert.ok(Number(blocked.res.headers.get("retry-after")) > 0);
    assert.equal((await request(`/message/channel/${channelId}`)).res.status, 200, "history has its own action budget");
    assert.equal(
      (
        await request(`/message/channel/${channelId}`, {
          token: other.token,
          method: "POST",
          body: { content: "other" },
        })
      ).res.status,
      403,
      "other account reaches its permission check",
    );
    assert.equal((await save({ messagesPerMinute: 4 })).res.status, 200);
    assert.equal(
      (await request(`/message/channel/${channelId}`, { method: "POST", body: { content: "raised" } })).res.status,
      200,
    );
    assert.equal((await save({ messagesPerMinute: 2 })).res.status, 200);
    const lowered = await request(`/message/channel/${channelId}`, { method: "POST", body: { content: "lowered" } });
    assert.equal(lowered.res.status, 429);
    assert.equal(lowered.res.headers.get("ratelimit-limit"), "2");
    assert.equal((await save({ messagesPerMinute: 0 })).res.status, 200);
    for (let index = 0; index < 32; index++)
      assert.equal(
        (await request(`/message/channel/${channelId}`, { method: "POST", body: { content: `unlimited ${index}` } }))
          .res.status,
        200,
      );
  });

  it("applies saved limits in local development as well as production", async () => {
    await setTestConfig({ "rateLimits.messagesPerMinute": 1 });
    const send = () =>
      enforcing(
        () =>
          apiFetch(env.baseUrl, `/message/channel/${channelId}`, {
            token: owner.token,
            method: "POST",
            body: { content: "development message" },
          }),
        "development",
      );
    assert.equal((await send()).res.status, 200);
    assert.equal((await send()).res.status, 429);
  });

  it("shares all message actions while leaving normal user/admin requests independent", async () => {
    await save({ messageActionsPerMinute: 3 });
    assert.equal((await request(`/message/channel/${channelId}`)).res.status, 200);
    assert.equal(
      (await request(`/message/channel/${channelId}/${messageId}`, { method: "PATCH", body: { content: "edited" } }))
        .res.status,
      200,
    );
    assert.equal(
      (await request(`/message/channel/${channelId}/${messageId}/reactions`, { method: "PUT", body: { emoji: "👍" } }))
        .res.status,
      200,
    );
    for (const [path, method, body] of [
      [`/message/channel/${channelId}/${messageId}`, "DELETE", undefined],
      [`/message/channel/${channelId}/pin/${messageId}`, "POST", undefined],
      [`/message/channel/${channelId}/${messageId}/poll/votes`, "PUT", { optionIds: [1] }],
      ["/read", "GET", undefined],
      ["/search/messages?q=original", "GET", undefined],
      ["/media/pending", "POST", { mediaType: "message_attachment", filename: "notes.txt", file: "SGVsbG8=" }],
    ] as const) {
      assert.equal((await request(path, { method, ...(body ? { body } : {}) })).res.status, 429, path);
    }
    assert.equal((await request("/user")).res.status, 200);
    assert.equal((await request("/admin/config")).res.status, 200);
    assert.equal((await request("/read", { token: other.token })).res.status, 200);
    await save({ messageActionsPerMinute: 0 });
    assert.equal((await request(`/message/channel/${channelId}`)).res.status, 200);
    assert.equal(
      (
        await request("/media/pending", {
          method: "POST",
          body: { mediaType: "message_attachment", filename: "notes.txt", file: "SGVsbG8=" },
        })
      ).res.status,
      200,
    );
  });

  it("keeps private media authorization and caching while applying the saved media limit", async () => {
    const upload = await apiFetch(env.baseUrl, "/media/pending", {
      token: owner.token,
      method: "POST",
      body: { mediaType: "message_attachment", filename: "notes.txt", file: "SGVsbG8=" },
    });
    await apiFetch(env.baseUrl, `/message/channel/${channelId}`, {
      token: owner.token,
      method: "POST",
      body: { content: "file", mediaIds: [upload.json.media.id] },
    });
    const path = `/media/message_attachment/${upload.json.media.guid}`;
    await save({ mediaRequestsPerMinute: 1 });
    const first = await request(path);
    assert.equal(first.res.status, 200);
    assert.equal(first.res.headers.get("cache-control"), "private, no-store");
    assert.equal((await request(path)).res.status, 429);
    assert.equal((await request(path, { token: other.token })).res.status, 404);
    assert.equal((await request(path, { token: undefined })).res.status, 401);
    await save({ mediaRequestsPerMinute: 0 });
    assert.equal((await request(path)).res.status, 200);
    assert.equal((await request(path, { token: other.token })).res.status, 404);
  });

  it("shares the send allowance atomically across concurrent requests", async () => {
    await setTestConfig({ "rateLimits.messagesPerMinute": 5 });
    const responses = await enforcing(() =>
      Promise.all(
        Array.from({ length: 15 }, () =>
          apiFetch(env.baseUrl, `/message/channel/${channelId}`, {
            token: owner.token,
            method: "POST",
            // Invalid content still consumes an attempt, without concurrent
            // SQLite write transactions masking the limiter's atomicity.
            body: { content: "" },
          }),
        ),
      ),
    );
    assert.equal(responses.filter(({ res }) => res.status === 400).length, 5);
    assert.equal(responses.filter(({ res }) => res.status === 429).length, 10);
    const keys = await storage.client.keys("chat-rate:messages:*");
    assert.equal(keys.length, 1);
    assert.equal(await storage.client.get(keys[0]), "5");
  });
});
