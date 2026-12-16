import assert from "node:assert/strict";
import { describe, it } from "mocha";
import storage from "../../src/redis/redis";
import BotRateLimitService, { BOT_RATE_LIMITS, type BotRateBucket } from "../../src/services/botRateLimit";

describe("distributed bot rate limits", () => {
  it("accepts exactly the caller allowance under concurrent consumption", async () => {
    const { max, seconds } = BOT_RATE_LIMITS.write;
    const results = await Promise.all(
      Array.from({ length: max + 40 }, () => BotRateLimitService.consume(11, 21, "write")),
    );
    assert.equal(results.filter((wait) => wait === 0).length, max);
    assert.equal(results.filter((wait) => wait > 0 && wait <= seconds).length, 40);
    assert.ok((await BotRateLimitService.consume(11, 21, "write")) > 0);
  });

  it("shares the server allowance across callers and does not reset it for another user", async () => {
    const limit = BOT_RATE_LIMITS["manage-create"];
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        Promise.all(
          Array.from({ length: limit.max }, () => BotRateLimitService.consume(index + 1, 21, "manage-create")),
        ),
      ),
    );
    assert.equal(responses.flat().filter((wait) => wait === 0).length, limit.serverMax);
    for (const caller of responses) assert.ok(caller.filter((wait) => wait === 0).length <= limit.max);
    assert.ok((await BotRateLimitService.consume(100, 21, "manage-create")) > 0);
    assert.equal(await BotRateLimitService.consume(100, 22, "manage-create"), 0);
  });

  it("denials consume neither the shared budget nor extend its window", async () => {
    const limit = BOT_RATE_LIMITS["manage-create"];
    for (let index = 0; index < limit.max; index++)
      assert.equal(await BotRateLimitService.consume(1, 21, "manage-create"), 0);
    const key = "bot-rate:{21}:manage-create:server";
    const ttlBefore = await storage.client.pTTL(key);
    const denials = await Promise.all(
      Array.from({ length: 50 }, () => BotRateLimitService.consume(1, 21, "manage-create")),
    );
    assert.ok(denials.every((wait) => wait > 0));
    assert.ok((await storage.client.pTTL(key)) <= ttlBefore, "rejected requests must not restart the window");
    const remaining = await Promise.all(
      Array.from({ length: limit.serverMax - limit.max }, (_, index) =>
        BotRateLimitService.consume(index + 2, 21, "manage-create"),
      ),
    );
    assert.ok(
      remaining.every((wait) => wait === 0),
      "denials cannot take another caller's server allowance",
    );
    assert.ok((await BotRateLimitService.consume(1000, 21, "manage-create")) > 0);
    assert.equal(
      await storage.client.exists("bot-rate:{21}:manage-create:user:1000"),
      0,
      "server denial does not consume the fresh caller's budget",
    );
  });

  it("keeps API, voice, connection, packet and management buckets independent", async () => {
    for (let index = 0; index < BOT_RATE_LIMITS.read.max; index++) await BotRateLimitService.consume(1, 21, "read");
    assert.ok((await BotRateLimitService.consume(1, 21, "read")) > 0);
    for (const bucket of Object.keys(BOT_RATE_LIMITS) as BotRateBucket[]) {
      if (bucket !== "read") assert.equal(await BotRateLimitService.consume(1, 21, bucket), 0, bucket);
    }
    assert.equal(await BotRateLimitService.consume(2, 21, "read"), 0);
    assert.equal(await BotRateLimitService.consume(1, 22, "read"), 0);
  });

  it("fails closed while Redis is disconnected and resumes after reconnection", async () => {
    await storage.close();
    try {
      await assert.rejects(BotRateLimitService.consume(1, 21, "read"), /unavailable/);
    } finally {
      await storage.connect();
    }
    assert.equal(await BotRateLimitService.consume(1, 21, "read"), 0);
    for (const [userId, serverId] of [
      [0, 21],
      [1, -1],
      [1.5, 21],
      [1, Number.MAX_SAFE_INTEGER + 1],
    ])
      await assert.rejects(BotRateLimitService.consume(userId, serverId, "read"), /Invalid bot rate limit identity/);
  });
});
