import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "mocha";
import AdmZip from "adm-zip";
import { MAX_EMOJI_ARCHIVE_BYTES, MAX_EMOJI_IMAGE_BYTES, MediaType } from "@refract-chat/sdk";
import { createTestServer, createTestUser, apiFetch, setTestConfig } from "../helpers";
import UserService from "../../src/services/user";
import EmojiPackImportService from "../../src/services/emojiPackImport";
import MediaService from "../../src/services/media";
import database from "../../models";
import { generateGuid } from "../../src/lib/utils";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
function archive(contents: Buffer = PNG): Buffer {
  const zip = new AdmZip();
  zip.addFile("smiling.png", contents);
  return zip.toBuffer();
}

describe("bounded binary emoji uploads", () => {
  let server: any, admin: any, member: any;
  before(async () => {
    server = await createTestServer();
  });
  after(async () => {
    await new Promise<void>((resolve) => server.io.close(() => resolve()));
  });
  beforeEach(async () => {
    admin = await createTestUser("binary-emoji-admin@test.com");
    member = await createTestUser("binary-emoji-member@test.com");
    await UserService.setInstanceRole(admin.id, "ADMIN");
  });
  async function upload(kind: string, filename: string, body: Buffer, token = admin.token, packName?: string) {
    const query = new URLSearchParams({ kind, filename });
    if (packName !== undefined) query.set("packName", packName);
    const response = await fetch(`${server.baseUrl}/emoji/import?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: new Uint8Array(body),
    });
    return { response, json: (await response.json()) as any };
  }

  function oversizedArchiveHeaders(
    length: number,
    path = "/emoji/import?kind=archive&filename=large.zip",
  ): Promise<{ status: number; json: any }> {
    return new Promise((resolve, reject) => {
      let responded = false;
      const request = http.request(
        `${server.baseUrl}${path}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": length,
            Authorization: `Bearer ${admin.token}`,
          },
        },
        (response) => {
          responded = true;
          const chunks: Buffer[] = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => {
            request.destroy();
            resolve({ status: response.statusCode!, json: JSON.parse(Buffer.concat(chunks).toString()) });
          });
        },
      );
      request.on("error", (error) => {
        if (!responded) reject(error);
      });
      request.setTimeout(3000, () => {
        request.destroy();
        reject(new Error("The server did not reject oversized upload headers promptly."));
      });
      // No file bytes are sent: rejection must happen before buffering them.
      request.flushHeaders();
    });
  }

  it("accepts binary images larger than the JSON cap and keeps loose files in Imported", async () => {
    const contents = Buffer.concat([PNG, randomBytes(120 * 1024)]);
    const { response, json } = await upload("image", "big-smile.png", contents);
    assert.equal(response.status, 200);
    assert.deepEqual(json.imported, ["big-smile"]);
    assert.equal(json.packName, "Imported");
  });

  it("accepts binary ZIPs larger than the JSON cap and derives their pack name", async () => {
    const contents = archive(Buffer.concat([PNG, randomBytes(120 * 1024)]));
    assert.ok(contents.length > 100 * 1024);
    const { response, json } = await upload("archive", "1234-smiles-pack.zip", contents);
    assert.equal(response.status, 200);
    assert.deepEqual(json.imported, ["smiling"]);
    assert.equal(json.packName, "Smiles");
  });

  it("preserves small legacy JSON imports while rejecting larger JSON independently", async () => {
    const first = await apiFetch(server.baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { files: [{ filename: "legacy.png", fileBase64: PNG.toString("base64") }] },
    });
    assert.equal(first.res.status, 200);
    const oversized = await apiFetch(server.baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: "A".repeat(100 * 1024) },
    });
    assert.equal(oversized.res.status, 413);
    assert.match(oversized.json.error.message, /100 KiB/);
  });

  it("checks authentication and moderator role before buffering oversized files", async () => {
    const bytes = Buffer.alloc(MAX_EMOJI_IMAGE_BYTES + 1);
    assert.equal((await upload("image", "large.png", bytes, "")).response.status, 401);
    assert.equal((await upload("image", "large.png", bytes, member.token)).response.status, 403);
    const allowed = await upload("image", "large.png", bytes);
    assert.equal(allowed.response.status, 413);
    assert.match(allowed.json.error.message, /1048576/);
  });

  it("uses the smaller of the instance file cap and the archive-specific cap", async () => {
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    const instanceLimited = await oversizedArchiveHeaders(MAX_EMOJI_IMAGE_BYTES + 1);
    assert.equal(instanceLimited.status, 413);
    assert.match(instanceLimited.json.error.message, /1048576/);
    await setTestConfig({ "uploads.maxFileSizeMb": 100 });
    const archiveLimited = await oversizedArchiveHeaders(MAX_EMOJI_ARCHIVE_BYTES + 1);
    assert.equal(archiveLimited.status, 413);
    assert.match(archiveLimited.json.error.message, /33554432/);
  });

  it("validates binary metadata and honours an explicitly named loose-image pack", async () => {
    assert.equal((await upload("unexpected", "smile.png", PNG)).response.status, 400);
    assert.equal((await upload("image", "", PNG)).response.status, 400);
    assert.equal((await upload("image", "smile.png", PNG, admin.token, "x".repeat(65))).response.status, 400);
    const valid = await upload("image", "smile.png", PNG, admin.token, "Team smiles");
    assert.equal(valid.response.status, 200);
    assert.equal(valid.json.packName, "Team smiles");
  });

  it("enforces the emoji image cap before reading the alternate media upload body", async () => {
    const rejected = await oversizedArchiveHeaders(
      MAX_EMOJI_IMAGE_BYTES + 1,
      "/media/pending?mediaType=custom_emoji&filename=large.png",
    );
    assert.equal(rejected.status, 413);
    assert.match(rejected.json.error.message, /1048576/);
    assert.equal(await database.Media.count(), 0);
    await assert.rejects(
      MediaService.createPendingMedia(
        admin.id,
        MediaType.CUSTOM_EMOJI,
        Buffer.alloc(MAX_EMOJI_IMAGE_BYTES + 1),
        "large.png",
      ),
      (error: any) => error.status === 413 && /1048576/.test(error.message),
    );
    assert.equal(await database.Media.count(), 0);
  });

  it("preserves small legacy upload-and-register requests and accepts the exact emoji cap", async () => {
    const uploaded = await apiFetch(server.baseUrl, "/media/pending", {
      method: "POST",
      token: admin.token,
      body: {
        mediaType: "custom_emoji",
        filename: "legacy-smile.png",
        file: `data:image/png;base64,${PNG.toString("base64")}`,
      },
    });
    assert.equal(uploaded.res.status, 200);
    const registered = await apiFetch(server.baseUrl, "/emoji", {
      method: "POST",
      token: admin.token,
      body: { name: "legacy-smile", mediaId: uploaded.json.media.id },
    });
    assert.equal(registered.res.status, 200);
    const exactResponse = await fetch(`${server.baseUrl}/media/pending?mediaType=custom_emoji&filename=exact.png`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${admin.token}` },
      body: new Uint8Array(Buffer.alloc(MAX_EMOJI_IMAGE_BYTES)),
    });
    assert.equal(exactResponse.status, 200);
    const exact = (await exactResponse.json()) as any;
    const exactRegistered = await apiFetch(server.baseUrl, "/emoji", {
      method: "POST",
      token: admin.token,
      body: { name: "exact-limit", mediaId: exact.media.id },
    });
    assert.equal(exactRegistered.res.status, 200);
  });

  it("does not register an oversized pending emoji uploaded before the cap existed", async () => {
    const media = await database.Media.create({
      guid: generateGuid("media"),
      createdBy: admin.id,
      mediaType: MediaType.CUSTOM_EMOJI,
      mediaSize: MAX_EMOJI_IMAGE_BYTES + 1,
      fileName: "older-large.png",
      extension: "png",
      status: "pending",
    });
    const result = await apiFetch(server.baseUrl, "/emoji", {
      method: "POST",
      token: admin.token,
      body: { name: "older-large", mediaId: media.id },
    });
    assert.equal(result.res.status, 413);
    assert.match(result.json.error.message, /1048576/);
    assert.equal(await database.CustomEmoji.count(), 0);
    assert.equal((await media.reload()).status, "pending");
  });
});

describe("bounded emoji ZIP decompression", () => {
  function changeDeclaredSize(buffer: Buffer, size: number): Buffer {
    const changed = Buffer.from(buffer);
    const central = changed.indexOf(Buffer.from("504b0102", "hex"));
    assert.ok(central >= 0);
    changed.writeUInt32LE(size, central + 24);
    return changed;
  }

  it("rejects an excessive declared aggregate before decompression", () => {
    const bytes = changeDeclaredSize(archive(), MAX_EMOJI_ARCHIVE_BYTES + 1);
    assert.throws(() => EmojiPackImportService.collectFromArchiveBuffer(bytes), /uncompressed.*32 MiB/);
  });

  it("skips an excessive declared image before decoding it", () => {
    const bytes = changeDeclaredSize(archive(), MAX_EMOJI_IMAGE_BYTES + 1);
    const result = EmojiPackImportService.collectFromArchiveBuffer(bytes);
    assert.equal(result.candidates.length, 0);
    assert.match(result.invalid[0].reason, /larger than 1024KB/);
  });

  it("bounds actual DEFLATE output when an entry lies about its declared size", () => {
    const bytes = changeDeclaredSize(archive(Buffer.alloc(MAX_EMOJI_IMAGE_BYTES * 2, 65)), 16);
    const result = EmojiPackImportService.collectFromArchiveBuffer(bytes);
    assert.equal(result.candidates.length, 0);
    assert.match(result.invalid[0].reason, /corrupt or exceeds/);
  });
});
