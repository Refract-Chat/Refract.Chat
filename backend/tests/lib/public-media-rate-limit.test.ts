import { describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { ensureChatRateLimit } from "../../src/middleware/chatRateLimit";
import storage from "../../src/redis/redis";
import { setTestConfig } from "../helpers";

async function withMediaServer(run: (request: (path: string, userId?: number) => Promise<Response>) => Promise<void>) {
  const app = express();
  app.use((request, _response, next) => {
    if (request.path.startsWith("/message_attachment/") && request.get("x-test-user"))
      request.user = { id: Number(request.get("x-test-user")) } as any;
    next();
  });
  const serve = (_request: express.Request, response: express.Response) => response.sendStatus(200);
  // Separate middleware objects still use the same distributed budget.
  app.get("/:type/:guid", ensureChatRateLimit("media"), serve);
  app.get("/:type/:guid/poster", ensureChatRateLimit("media"), serve);
  app.use((_error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) =>
    response.sendStatus(503),
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await run(async (path, userId) => {
      const response = await fetch(`${baseUrl}${path}`, { headers: userId ? { "x-test-user": String(userId) } : {} });
      await response.text();
      return response;
    });
  } finally {
    process.env.NODE_ENV = environment;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

describe("configurable media request limits", () => {
  it("defaults to unlimited, including beyond the old 1000-image ceiling", async () => {
    await withMediaServer(async (request) => {
      for (let batch = 0; batch < 34; batch++) {
        const responses = await Promise.all(
          Array.from({ length: 30 }, (_, index) => request(`/custom_emoji/${batch}-${index}`)),
        );
        assert.ok(responses.every((response) => response.status === 200));
      }
      for (const path of ["/user_icon/avatar", "/user_icon/avatar/poster", "/message_attachment/file"])
        assert.equal((await request(path, 1)).status, 200);
      assert.deepEqual(await storage.client.keys("chat-rate:media:*"), []);
    });
  });
  it("applies saved limits immediately across public originals/posters and independently per private account", async () => {
    await setTestConfig({ "rateLimits.mediaRequestsPerMinute": 2 });
    await withMediaServer(async (request) => {
      assert.equal((await request("/custom_emoji/first")).status, 200);
      assert.equal((await request("/user_icon/avatar/poster")).status, 200);
      const blocked = await request("/user_icon/avatar");
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get("retry-after")) > 0);
      assert.equal((await request("/message_attachment/one", 1)).status, 200);
      assert.equal((await request("/message_attachment/two", 1)).status, 200);
      assert.equal((await request("/message_attachment/three", 1)).status, 429);
      assert.equal((await request("/message_attachment/three", 2)).status, 200);
      await setTestConfig({ "rateLimits.mediaRequestsPerMinute": 3 });
      assert.equal((await request("/user_icon/avatar")).status, 200);
      assert.equal((await request("/user_banner/banner")).status, 429);
      await setTestConfig({ "rateLimits.mediaRequestsPerMinute": 0 });
      assert.equal((await request("/user_icon/avatar")).status, 200);
      assert.equal((await request("/message_attachment/three", 1)).status, 200);
    });
  });
  it("allows configured media limits above 1000 without a hidden fixed cap", async () => {
    await setTestConfig({ "rateLimits.mediaRequestsPerMinute": 1001 });
    await withMediaServer(async (request) => {
      const results: Response[] = [];
      for (let batch = 0; batch < 34; batch++)
        results.push(...(await Promise.all(Array.from({ length: 30 }, () => request("/custom_emoji/image")))));
      assert.equal(results.filter((response) => response.status === 200).length, 1001);
      assert.equal(results.filter((response) => response.status === 429).length, 19);
    });
  });
  it("fails closed for an unavailable counter and bypasses it only when the saved limit is zero", async () => {
    await setTestConfig({ "rateLimits.mediaRequestsPerMinute": 2 });
    const original = storage.client.eval;
    (storage.client as any).eval = async () => {
      throw new Error("Redis unavailable");
    };
    try {
      await withMediaServer(async (request) => {
        assert.equal((await request("/user_icon/avatar")).status, 503);
        await setTestConfig({ "rateLimits.mediaRequestsPerMinute": 0 });
        assert.equal((await request("/user_icon/avatar")).status, 200);
      });
    } finally {
      (storage.client as any).eval = original;
    }
  });
});
