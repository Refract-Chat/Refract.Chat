import { describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import express from "express";

import { ensureChatRateLimit } from "../../src/middleware/chatRateLimit";
import { DEFAULT_INSTANCE_RATE_LIMITS } from "@refract-chat/sdk";

describe("reaction rate limits", () => {
  it("allows twenty rapid reactions per account on a shared IP and still limits abuse", async () => {
    const originalEnvironment = process.env.NODE_ENV;
    const limiter = ensureChatRateLimit("messageActions");

    const app = express();
    app.put(
      "/:userId",
      (request, response, next) => {
        request.user = { id: Number(request.params.userId) } as any;
        next();
      },
      limiter!,
      (_request, response) => response.sendStatus(200),
    );
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;

    const react = async (userId: number) => {
      const response = await fetch(`${baseUrl}/${userId}`, { method: "PUT" });
      await response.text();
      return response.status;
    };
    try {
      process.env.NODE_ENV = "production";
      for (let attempt = 0; attempt < 20; attempt += 1) {
        for (const userId of [1, 2]) {
          assert.strictEqual(await react(userId), 200);
        }
      }
      for (let attempt = 20; attempt < DEFAULT_INSTANCE_RATE_LIMITS.messageActionsPerMinute; attempt += 1) {
        assert.strictEqual(await react(1), 200);
      }
      assert.strictEqual(await react(1), 429);
      assert.strictEqual(await react(2), 200, "the other account keeps its own allowance");
    } finally {
      process.env.NODE_ENV = originalEnvironment;
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
