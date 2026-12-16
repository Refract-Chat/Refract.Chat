import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "mocha";
import { MeiliSearchEngine } from "../../src/lib/search/meiliEngine";

describe("Meilisearch HTTP adapter", () => {
  it("propagates API errors other than a missing index without attempting writes", async () => {
    const requests: string[] = [];
    const apiError = { code: "invalid_api_key", message: "Invalid API key", type: "auth" };
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify(apiError));
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const engine = new MeiliSearchEngine({ host }, "refract_test_messages_v1", "refract_test_messages_v");
      await assert.rejects(engine.ensureIndex(), { cause: apiError });
      assert.deepEqual(requests, ["GET /indexes/refract_test_messages_v1"]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("creates a missing index, waits for writes and preserves filters and Unicode match positions", async () => {
    const indexUid = "refract_test_messages_v1";
    const content = "hello 😀 match";
    const requests: Array<{ method: string; path: string; query: string; body: any }> = [];
    let taskUid = 0;
    const server = createServer(async (request, response) => {
      const url = new URL(request.url!, "http://localhost");
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString();
      requests.push({
        method: request.method!,
        path: url.pathname,
        query: url.search,
        body: raw ? JSON.parse(raw) : null,
      });
      response.setHeader("Content-Type", "application/json");
      const reply = (value: unknown) => response.end(JSON.stringify(value));
      if (request.method === "GET" && url.pathname === `/indexes/${indexUid}`) {
        response.statusCode = 404;
        reply({ code: "index_not_found", message: "Index not found", type: "invalid_request" });
      } else if (request.method === "GET" && /^\/tasks\/\d+$/.test(url.pathname)) {
        reply({ uid: Number(url.pathname.split("/").pop()), status: "succeeded" });
      } else if (request.method === "GET" && url.pathname === "/tasks") {
        reply({ results: [{ uid: taskUid, status: "processing" }] });
      } else if (request.method === "GET" && url.pathname === "/indexes") {
        reply({ results: [{ uid: indexUid }] });
      } else if (request.method === "POST" && url.pathname === `/indexes/${indexUid}/search`) {
        reply({
          hits: [
            { id: 7, content, _matchesPosition: { content: [{ start: Buffer.byteLength("hello 😀 "), length: 5 }] } },
          ],
          estimatedTotalHits: 1,
        });
      } else if (
        (request.method === "POST" && ["/indexes", `/indexes/${indexUid}/documents`].includes(url.pathname)) ||
        (request.method === "PATCH" && url.pathname === `/indexes/${indexUid}/settings`)
      ) {
        response.statusCode = 202;
        reply({ taskUid: ++taskUid, indexUid, status: "enqueued", type: "documentAdditionOrUpdate" });
      } else {
        response.statusCode = 404;
        reply({ message: "Unexpected search request" });
      }
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const engine = new MeiliSearchEngine({ host }, indexUid, "refract_test_messages_v");
      await engine.ensureIndex();
      assert.deepEqual(requests.find((request) => request.method === "POST" && request.path === "/indexes")?.body, {
        uid: indexUid,
        primaryKey: "id",
      });
      assert.ok(
        requests.some((request) => request.path === "/tasks/1"),
        "index creation must finish before use",
      );
      assert.ok(
        requests.some((request) => request.path === "/tasks/2"),
        "settings must finish before indexing",
      );

      const document = { id: 7, channelId: 3, serverId: 1, authorId: 2, createdAt: 2000, content, hasMedia: false };
      await engine.upsert([document]);
      await engine.idle();
      const write = requests.find((request) => request.path === `/indexes/${indexUid}/documents`);
      assert.equal(new URLSearchParams(write?.query).get("primaryKey"), "id");
      assert.deepEqual(write?.body, [document]);
      assert.ok(
        requests.some((request) => request.path === "/tasks/3"),
        "queued writes must drain before idle resolves",
      );

      const result = await engine.search({
        query: "match",
        filter: { channels: [{ channelId: 3, after: 1000 }], authorId: 2 },
        limit: 20,
        offset: 0,
        sort: "newest",
      });
      const search = requests.find((request) => request.path === `/indexes/${indexUid}/search`)!;
      assert.equal(search.body.filter, "(channelId = 3 AND createdAt > 1000) AND authorId = 2");
      assert.deepEqual(search.body.sort, ["createdAt:desc", "id:desc"]);
      assert.equal(search.body.matchingStrategy, "all");
      assert.equal(result.estimatedTotal, 1);
      assert.equal(result.hits[0].id, document.id);
      assert.equal(content.slice(result.hits[0].matches[0].start, result.hits[0].matches[0].start + 5), "match");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
