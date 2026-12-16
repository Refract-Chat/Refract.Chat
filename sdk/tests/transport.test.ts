import assert from "node:assert/strict";
import http, { type ServerResponse } from "node:http";
import { before, after, beforeEach, describe, it } from "mocha";
import { RESTClient } from "../src/client.js";
import { MediaEndpoint } from "../src/endpoints/media.js";
import { UserEndpoint } from "../src/endpoints/user.js";
import { BotEndpoint } from "../src/endpoints/bot.js";
import { EmojiEndpoint, EmojiImportError } from "../src/endpoints/emoji.js";
import {
  normalizeImageRotation,
  rotatedCropCoverage,
  rotatedImageSize,
  rotatedPointToSource,
  sourcePointToRotated,
} from "../src/imageRotation.js";
import { MediaType } from "../src/types/index.js";

type ReceivedRequest = { url: URL; headers: http.IncomingHttpHeaders; body: Buffer };

describe("SDK HTTP transport boundaries", () => {
  let server: http.Server;
  let client: RESTClient;
  let media: MediaEndpoint;
  let emoji: EmojiEndpoint;
  let baseUrl: string;
  let received: ReceivedRequest[];
  let respond: (request: ReceivedRequest, response: ServerResponse) => void;

  const sendJson = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };

  before(async () => {
    server = http.createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const captured = {
        url: new URL(request.url!, "http://test.invalid"),
        headers: request.headers,
        body: Buffer.concat(chunks),
      };
      received.push(captured);
      respond(captured, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  });
  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  beforeEach(() => {
    received = [];
    client = new RESTClient(baseUrl);
    media = new MediaEndpoint(client);
    emoji = new EmojiEndpoint(client);
    respond = (_request, response) => sendJson(response, 200, { success: true, media: { id: 7 } });
  });

  it("sends large Blob bytes unchanged while encoding metadata separately from session credentials", async () => {
    client.setToken("synthetic-test-session");
    const bytes = Buffer.alloc(120 * 1024);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 256;
    await media.uploadMediaFile({
      mediaType: MediaType.MESSAGE_ATTACHMENT,
      file: new Blob([bytes], { type: "application/pdf" }),
      filename: "notes & details #1?.pdf",
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].url.pathname, "/api/v1/media/pending");
    assert.equal(received[0].url.searchParams.get("filename"), "notes & details #1?.pdf");
    assert.equal(received[0].url.searchParams.get("mimeType"), "application/pdf");
    assert.equal(received[0].url.searchParams.get("mediaType"), "message_attachment");
    assert.equal(received[0].headers.authorization, "Bearer synthetic-test-session");
    assert.equal(received[0].headers["content-type"], "application/octet-stream");
    assert.doesNotMatch(received[0].url.href, /synthetic-test-session|token=/);
    assert.deepEqual(received[0].body, bytes);
  });

  it("never JSON-encodes a Blob axios doesn't recognise, as React Native's", async () => {
    // React Native's Blob has no toStringTag, so axios's own Blob check misses it
    class UntaggedBlob extends Blob {
      get [Symbol.toStringTag]() {
        return "Object";
      }
    }
    const file = new UntaggedBlob(["image bytes"], { type: "application/octet-stream" });
    assert.equal(Object.prototype.toString.call(file), "[object Object]");
    // Node's own request layer can't send it either, so it may refuse; what
    // must never happen is the server storing a JSON description as the file
    await media
      .uploadMediaFile({ mediaType: MediaType.MESSAGE_ATTACHMENT, file, filename: "photo.jpg" })
      .catch(() => undefined);
    for (const request of received) {
      assert.doesNotMatch(request.body.toString("utf8"), /^\s*[{[]/);
    }
  });

  it("keeps bot attachment channel scope separate from bytes and avatar credentials out of URLs", async () => {
    client.setToken("synthetic-bot-or-human-token");
    const file = new Blob(["image bytes"], { type: "image/png" });
    await media.uploadMediaFile({
      mediaType: MediaType.MESSAGE_ATTACHMENT,
      file,
      filename: "picture.png",
      channelId: 42,
    });
    await new BotEndpoint(client).uploadAvatar(8, 9, file, "avatar & details.png");
    assert.equal(received[0].url.searchParams.get("channelId"), "42");
    assert.equal(received[1].url.pathname, "/api/v1/server/8/bots/9/avatar");
    assert.equal(received[1].url.searchParams.get("filename"), "avatar & details.png");
    for (const request of received) {
      assert.equal(request.body.toString(), "image bytes");
      assert.equal(request.headers["content-type"], "application/octet-stream");
      assert.equal(request.headers.authorization, "Bearer synthetic-bot-or-human-token");
      assert.doesNotMatch(request.url.href, /synthetic-bot-or-human-token/);
    }
  });

  it("sends a picture's crop as whole pixels, and nothing when there is none", async () => {
    await media.uploadMediaFile({
      mediaType: MediaType.USER_ICON,
      file: new Blob(["image"], { type: "image/png" }),
      filename: "avatar.png",
      crop: { x: 10.4, y: 20.6, width: 300, height: 299.5 },
    });
    await media.uploadMediaFile({
      mediaType: MediaType.USER_ICON,
      file: new Blob(["image"], { type: "image/png" }),
      filename: "avatar.png",
    });
    assert.equal(received[0].url.searchParams.get("crop"), "10,21,300,300");
    assert.equal(received[1].url.searchParams.has("crop"), false);
  });

  it("adds a crop's rotation only when the picture is turned, as degrees within one turn", async () => {
    const upload = (rotation: number | undefined) =>
      media.uploadMediaFile({
        mediaType: MediaType.SERVER_BANNER,
        file: new Blob(["image"], { type: "image/png" }),
        filename: "banner.png",
        crop: { x: -12, y: 4, width: 300, height: 100, rotation },
      });
    for (const rotation of [undefined, 0, 360, -90, 12.345, 450]) await upload(rotation);
    assert.deepEqual(
      received.map((request) => request.url.searchParams.get("crop")),
      [
        "-12,4,300,100",
        "-12,4,300,100",
        "-12,4,300,100",
        "-12,4,300,100,270",
        "-12,4,300,100,12.35",
        "-12,4,300,100,90",
      ],
    );
  });

  it("abandons an upload when its signal is aborted, and never resolves it with the server's answer", async () => {
    const controller = new AbortController();
    let answer: (() => void) | undefined;
    respond = (_request, response) => {
      answer = () => sendJson(response, 200, { success: true, media: { id: 7 } });
      controller.abort();
    };
    // the rejection carries no cancellation code of its own: callers read their signal
    await assert.rejects(
      media.uploadMediaFile({
        mediaType: MediaType.SERVER_BANNER,
        file: new Blob(["image"], { type: "image/png" }),
        filename: "banner.png",
        signal: controller.signal,
      }),
    );
    assert.equal(controller.signal.aborted, true);
    answer?.();
  });

  it("measures a crop on a turned picture from the box around it, wherever the picture's corners fall", () => {
    const source = { width: 400, height: 200 };
    assert.deepEqual(rotatedImageSize(source, 0), { width: 400, height: 200 });
    assert.deepEqual(rotatedImageSize(source, 90), { width: 200, height: 400 });
    assert.deepEqual(rotatedImageSize(source, 180), { width: 400, height: 200 });
    assert.deepEqual(rotatedImageSize(source, -90), { width: 200, height: 400 });
    assert.deepEqual(rotatedImageSize(source, 45), { width: 425, height: 425 });
    assert.equal(normalizeImageRotation(-0.004), 0);
    assert.equal(normalizeImageRotation(359.996), 0);
    assert.equal(normalizeImageRotation("90"), 0);

    // a quarter turn clockwise puts the picture's top-left corner at the box's top right
    const corner = rotatedPointToSource({ x: 200, y: 0 }, source, 90);
    assert.ok(Math.abs(corner.x) < 1e-9 && Math.abs(corner.y) < 1e-9);
    for (const rotation of [0, 17, 90, 133.5, 270]) {
      const point = sourcePointToRotated(rotatedPointToSource({ x: 31, y: 77 }, source, rotation), source, rotation);
      assert.ok(Math.abs(point.x - 31) < 1e-9 && Math.abs(point.y - 77) < 1e-9, String(rotation));
    }

    // the middle of a picture turned 45 degrees is picture; the corners of its box are empty
    assert.equal(rotatedCropCoverage({ x: 163, y: 163, width: 100, height: 100, rotation: 45 }, source), "inside");
    assert.equal(rotatedCropCoverage({ x: 0, y: 0, width: 425, height: 425, rotation: 45 }, source), "partial");
    assert.equal(rotatedCropCoverage({ x: 0, y: 0, width: 60, height: 60, rotation: 45 }, source), "outside");
    assert.equal(rotatedCropCoverage({ x: 430, y: 0, width: 60, height: 60, rotation: 45 }, source), "outside");
    // unturned, it is the picture's own bounds, with a pixel of rounding allowed when asked for
    assert.equal(rotatedCropCoverage({ x: 0, y: 0, width: 400, height: 200 }, source), "inside");
    assert.equal(rotatedCropCoverage({ x: -1, y: 0, width: 401, height: 200 }, source), "partial");
    assert.equal(rotatedCropCoverage({ x: -1, y: 0, width: 401, height: 200 }, source, 1), "inside");
    assert.equal(rotatedCropCoverage({ x: -80, y: 0, width: 80, height: 200 }, source), "outside");
  });

  it("applies session rotation and clearing to subsequent file requests", async () => {
    for (const token of ["first-test-session", "second-test-session", null]) {
      if (token) client.setToken(token);
      else client.clearToken();
      await media.uploadMediaFile({
        mediaType: MediaType.USER_ICON,
        file: new Blob(["image"]),
        filename: "avatar.png",
      });
    }
    assert.deepEqual(
      received.map((request) => request.headers.authorization),
      ["Bearer first-test-session", "Bearer second-test-session", undefined],
    );
    assert.equal(received[2].url.searchParams.get("mimeType"), "");
  });

  it("keeps a queued preference save bound to its account when the shared token changes", async () => {
    client.setToken("first-test-session");
    const users = new UserEndpoint(client);
    const pending = users.updateUserPreferences({}, { token: "first-test-session" });
    // Axios runs request interceptors asynchronously, after this replacement.
    client.setToken("second-test-session");
    await pending;
    await users.updateUserPreferences({});
    assert.deepEqual(
      received.map((request) => request.headers.authorization),
      ["Bearer first-test-session", "Bearer second-test-session"],
    );
    assert.equal(received[0].url.pathname, "/api/v1/user/preferences");
    assert.deepEqual(JSON.parse(received[0].body.toString()), { preferences: {} });
  });

  it("cancels a preference save when its account is disposed before dispatch", async () => {
    const controller = new AbortController();
    const pending = new UserEndpoint(client).updateUserPreferences(
      {},
      {
        token: "first-test-session",
        signal: controller.signal,
      },
    );
    controller.abort();
    await assert.rejects(pending);
    assert.equal(received.length, 0);
  });

  it("sends typed ZIP and emoji image Blobs using the binary transport content type", async () => {
    respond = (_request, response) =>
      sendJson(response, 200, {
        success: true,
        imported: ["smile"],
        skippedExisting: [],
        skippedInvalid: [],
        packName: "Imported",
        packs: [],
      });
    const bytes = new Uint8Array([0, 128, 255]);
    await emoji.importArchiveFile(new Blob([bytes], { type: "application/zip" }), { filename: "pack #1.zip" });
    await emoji.importImageFiles([{ filename: "smile.png", file: new Blob([bytes], { type: "image/png" }) }]);
    assert.deepEqual(
      received.map((request) => request.url.searchParams.get("kind")),
      ["archive", "image"],
    );
    assert.equal(received[0].url.searchParams.get("filename"), "pack #1.zip");
    for (const request of received) {
      assert.equal(request.headers["content-type"], "application/octet-stream");
      assert.deepEqual(request.body, Buffer.from(bytes));
    }
  });

  it("preserves actionable JSON errors returned for rejected binary uploads", async () => {
    respond = (_request, response) =>
      sendJson(response, 413, {
        success: false,
        error: { code: "invalid_parameters", message: "This file exceeds the 1 MB limit. Choose a smaller file." },
      });
    await assert.rejects(
      media.uploadMediaFile({ mediaType: MediaType.CUSTOM_EMOJI, file: new Blob(["image"]), filename: "large.png" }),
      (error: any) => {
        assert.deepEqual(error, {
          code: "invalid_parameters",
          message: "This file exceeds the 1 MB limit. Choose a smaller file.",
        });
        return true;
      },
    );
  });

  it("retains completed binary emoji imports after an HTTP rejection without sending later files", async () => {
    respond = (_request, response) => {
      if (received.length === 1) {
        sendJson(response, 200, {
          success: true,
          imported: ["first"],
          skippedExisting: [],
          skippedInvalid: [],
          packName: "Cats & dogs",
          packs: [{ id: 1 }],
        });
      } else {
        sendJson(response, 429, {
          success: false,
          error: { code: "rate_limited", message: "Wait before importing more emoji." },
        });
      }
    };
    await assert.rejects(
      emoji.importImageFiles(
        ["first", "second", "third"].map((name) => ({
          filename: `${name}.png`,
          file: new Blob([name]),
        })),
        { packName: " Cats & dogs " },
      ),
      (error: unknown) => {
        assert.ok(error instanceof EmojiImportError);
        assert.equal(error.code, "rate_limited");
        assert.equal(error.failedFilename, "second.png");
        assert.equal(error.remainingFiles, 2);
        assert.deepEqual(error.partialResult.imported, ["first"]);
        assert.equal(error.partialResult.packName, "Cats & dogs");
        assert.match(error.message, /Wait before importing more emoji/);
        return true;
      },
    );
    assert.equal(received.length, 2);
    assert.deepEqual(
      received.map((request) => request.body.toString()),
      ["first", "second"],
    );
    for (const request of received) {
      assert.equal(request.headers["content-type"], "application/octet-stream");
      assert.equal(request.url.searchParams.get("packName"), "Cats & dogs");
      assert.equal(request.url.searchParams.get("kind"), "image");
    }
  });

  it("does not issue a private download after cancellation or for an untrusted URL", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(media.downloadAttachment("/api/v1/media/message_attachment/media:test", controller.signal));
    await assert.rejects(
      media.downloadAttachment(`${baseUrl}/media/message_attachment/media:test`),
      /Invalid attachment URL/,
    );
    assert.equal(received.length, 0);
  });
});
