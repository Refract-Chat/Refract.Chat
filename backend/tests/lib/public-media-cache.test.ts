import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import express from "express";

import MediaController from "../../src/controllers/media";
import MediaService, { S3Store } from "../../src/services/media";
import { productionSecurityMiddleware } from "../../src/middleware/security";
import { sendError } from "../../src/lib/responseHelper";

describe("public media caching", () => {
  let server: http.Server;
  let baseUrl: string;
  let media: any;
  let attachmentAllowed: boolean;
  let storageError: Error | undefined;
  let streamError: boolean;
  let storageReads: number;

  const originalGetByGuid = MediaService.getByGuid;
  const originalIsLocalStorage = MediaService.isLocalStorage;
  const originalCanReadAttachment = MediaService.canReadAttachment;
  const originalRead = S3Store.read;

  before(async () => {
    const app = express();
    app.use(productionSecurityMiddleware);
    app.use("/api/v1/media", (request, response, next) => {
      response.setHeader("Cache-Control", "private, no-store");
      response.vary("Authorization");
      if (request.get("x-test-user")) request.auth = { userId: 1 } as any;
      next();
    });
    app.get(
      "/api/v1/media/:type/:guid/poster",
      (request, _response, next) => {
        (request.params as Record<string, string>).variant = "poster";
        next();
      },
      MediaController.getMedia,
    );
    app.get("/api/v1/media/:type/:guid", MediaController.getMedia);
    app.use((_error: Error, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
      sendError(response, "internal_server_error", undefined, 500);
    });

    server = http.createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/v1/media`;
  });

  beforeEach(() => {
    media = { id: 1, guid: "image", mediaType: "custom_emoji", status: "linked", extension: "png" };
    attachmentAllowed = true;
    storageError = undefined;
    streamError = false;
    storageReads = 0;
    MediaService.getByGuid = async () => media;
    MediaService.isLocalStorage = () => false;
    MediaService.canReadAttachment = async () => attachmentAllowed;
    S3Store.read = async () => {
      storageReads += 1;
      if (storageError) throw storageError;
      return {
        Body: streamError
          ? new Readable({
              read() {
                this.destroy(new Error("image stream failed"));
              },
            })
          : Readable.from([Buffer.from("image bytes")]),
        ContentLength: 11,
      } as any;
    };
  });

  afterEach(() => {
    MediaService.getByGuid = originalGetByGuid;
    MediaService.isLocalStorage = originalIsLocalStorage;
    MediaService.canReadAttachment = originalCanReadAttachment;
    S3Store.read = originalRead;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("allows the browser to reuse emoji, avatars and video posters for five minutes", async () => {
    for (const [type, extension, suffix] of [
      ["custom_emoji", "png", ""],
      ["user_icon", "png", ""],
      ["user_icon", "webm", "/poster"],
    ]) {
      media.mediaType = type;
      media.extension = extension;
      const response = await fetch(`${baseUrl}/${type}/image${suffix}`);
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get("cache-control"), "private, max-age=300");
      assert.strictEqual(response.headers.get("pragma"), null);
      assert.strictEqual(response.headers.get("expires"), null);
      assert.strictEqual(response.headers.get("content-type"), suffix ? "image/webp" : "image/png");
      assert.strictEqual(await response.text(), "image bytes");
    }
  });

  it("keeps authorized private attachments uncached", async () => {
    media.mediaType = "message_attachment";
    const response = await fetch(`${baseUrl}/message_attachment/image`, { headers: { "x-test-user": "1" } });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers.get("cache-control"), "private, no-store");
    assert.strictEqual(await response.text(), "image bytes");
    assert.strictEqual(storageReads, 1);
  });

  it("keeps private attachment denials uncached and does not fetch their bytes", async () => {
    media.mediaType = "message_attachment";
    attachmentAllowed = false;
    for (const authenticated of [false, true]) {
      const response = await fetch(`${baseUrl}/message_attachment/image`, {
        headers: authenticated ? { "x-test-user": "1" } : undefined,
      });
      assert.strictEqual(response.status, 404);
      assert.strictEqual(response.headers.get("cache-control"), "private, no-store");
      await response.text();
    }
    assert.strictEqual(storageReads, 0);
  });

  it("keeps missing, pending, mismatched and invalid poster responses uncached", async () => {
    const linked = { ...media };
    for (const [record, suffix] of [
      [null, ""],
      [{ ...linked, status: "pending" }, ""],
      [{ ...linked, mediaType: "user_icon" }, ""],
      [linked, "/poster"],
    ] as const) {
      media = record;
      const response = await fetch(`${baseUrl}/custom_emoji/image${suffix}`);
      assert.strictEqual(response.status, 404);
      assert.strictEqual(response.headers.get("cache-control"), "private, no-store");
      await response.text();
    }
    assert.strictEqual(storageReads, 0);
  });

  it("does not cache missing objects or storage failures", async () => {
    for (const [error, status] of [
      [Object.assign(new Error("missing image"), { name: "NoSuchKey" }), 404],
      [new Error("storage unavailable"), 500],
    ] as const) {
      storageError = error;
      const response = await fetch(`${baseUrl}/custom_emoji/image`);
      assert.strictEqual(response.status, status);
      assert.strictEqual(response.headers.get("cache-control"), "private, no-store");
      await response.text();
    }
  });

  it("restores no-store when an image stream fails before sending headers", async () => {
    streamError = true;
    const response = await fetch(`${baseUrl}/custom_emoji/image`);
    assert.strictEqual(response.status, 500);
    assert.strictEqual(response.headers.get("cache-control"), "private, no-store");
    const body = (await response.json()) as { error: { code: string } };
    assert.strictEqual(body.error.code, "internal_server_error");
  });
});
