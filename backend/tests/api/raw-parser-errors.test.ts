import assert from "node:assert/strict";
import http from "node:http";
import { gzipSync } from "node:zlib";
import express from "express";
import { after, before, describe, it } from "mocha";
import { JSON_PAYLOAD_LIMIT_BYTES } from "@refract-chat/sdk";
import errorHandler from "../../src/middleware/errors";

describe("raw webhook request parser errors", () => {
  let server: http.Server;
  let url: string;
  before(async () => {
    const app = express();
    app.use(express.raw({ type: "*/*", limit: JSON_PAYLOAD_LIMIT_BYTES, inflate: false }));
    app.post("/", (_request, response) => {
      response.json({ ok: true });
    });
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  });
  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("explains compressed-body rejection with 415", async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/webhook+json", "Content-Encoding": "gzip" },
      body: gzipSync("{}"),
    });
    assert.equal(response.status, 415);
    assert.match(JSON.stringify(await response.json()), /uncompressed request/);
  });

  it("enforces the exact byte boundary and explains an excessive body with 413", async () => {
    const exact = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/webhook+json" },
      body: Buffer.alloc(JSON_PAYLOAD_LIMIT_BYTES),
    });
    assert.equal(exact.status, 200);
    await exact.json();
    const excessive = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/webhook+json" },
      body: Buffer.alloc(JSON_PAYLOAD_LIMIT_BYTES + 1),
    });
    assert.equal(excessive.status, 413);
    assert.match(JSON.stringify(await excessive.json()), /102400 bytes/);
  });
});
