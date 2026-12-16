import { describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { ensureRateLimit } from "../../src/middleware/rateLimit";
import { setTestConfig } from "../helpers";

describe("configured API rate limits", () => {
  it("follows the saved allowance without remounting, and refuses one below its minimum", async () => {
    const environment = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const app = express();
    app.get("/", ensureRateLimit({ type: "passwordReset" }), (_request, response) => {
      response.sendStatus(200);
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const status = async () => {
      const response = await fetch(url);
      await response.text();
      return response.status;
    };
    try {
      await setTestConfig({ "rateLimits.passwordResetsPerHour": 2 });
      assert.equal(await status(), 200);
      assert.equal(await status(), 200);
      assert.equal(await status(), 429);

      // rejected requests count too, so the third one has used up an allowance of 3
      await setTestConfig({ "rateLimits.passwordResetsPerHour": 4 });
      assert.equal(await status(), 200);
      assert.equal(await status(), 429);

      await assert.rejects(setTestConfig({ "rateLimits.passwordResetsPerHour": 0 }));
      await assert.rejects(setTestConfig({ "rateLimits.signInsPer15Minutes": 4 }));
    } finally {
      process.env.NODE_ENV = environment;
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
