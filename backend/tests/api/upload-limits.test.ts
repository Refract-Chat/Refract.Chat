import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { gzipSync } from "node:zlib";
import { JSON_PAYLOAD_LIMIT_BYTES, DEFAULT_MAX_FILE_SIZE_MB, MediaType } from "@refract-chat/sdk";
import { createTestServer, createTestUser, apiFetch, setTestConfig, withEnvironment } from "../helpers";
import { TINY_PNG } from "../images";
import InstanceSettingsService from "../../src/services/instanceSettings";
import MediaService, { LocalStore } from "../../src/services/media";
import UserService from "../../src/services/user";
import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import ConfigStore from "../../src/lib/configStore";

const MB = 1024 * 1024;

function rawRequest(
  url: string,
  options: {
    token?: string;
    body?: Buffer;
    contentType?: string;
    contentLength?: number;
    encoding?: string;
    chunked?: boolean;
    holdOpen?: boolean;
  },
): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    let responseStarted = false;
    const headers: Record<string, string | number> = {
      "Content-Type": options.contentType ?? "application/octet-stream",
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.encoding) headers["Content-Encoding"] = options.encoding;
    if (options.chunked) headers["Transfer-Encoding"] = "chunked";
    else headers["Content-Length"] = options.contentLength ?? options.body?.length ?? 0;
    const request = http.request(url, { method: "POST", headers }, (response) => {
      responseStarted = true;
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        request.destroy();
        try {
          resolve({ status: response.statusCode!, json: JSON.parse(Buffer.concat(chunks).toString()) });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.setTimeout(5000, () => {
      request.destroy();
      reject(new Error("Upload limit response timed out"));
    });
    request.on("error", (error) => {
      if (!responseStarted) reject(error);
    });
    request.flushHeaders();
    if (options.body) request.write(options.body);
    if (!options.holdOpen) request.end();
  });
}

describe("JSON and file upload limits", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });

  const uploadUrl = () => `${env.baseUrl}/media/pending?mediaType=message_attachment&filename=boundary.txt`;

  it("keeps the saved file limit when another instance setting is saved", async () => {
    await setTestConfig({ "uploads.maxFileSizeMb": 75 });
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), 75 * MB);
    await setTestConfig({ "profiles.videoImages": true });
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), 75 * MB);
  });

  it("enforces operator file and JSON limits and advertises them to clients", async () => {
    const user = await createTestUser("upload-operator@example.test");
    // the operator's ceiling holds even over a larger saved limit
    await setTestConfig({ "uploads.maxFileSizeMb": 2 });
    await withEnvironment({ MEDIA_MAX_FILE_SIZE_MB: "1", JSON_BODY_LIMIT_BYTES: "1024" }, async () => {
      assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), MB);
      const details = await apiFetch(env.baseUrl, "/instance");
      assert.equal(details.json.instanceDetails.uploads.maxFileSizeBytes, MB);
      const settings = (await InstanceSettingsService.getEffective()).settings.uploads;
      assert.equal(settings.jsonBodyLimitBytes, 1024);
      assert.equal(settings.managedByConfig, false);
      const file = await rawRequest(uploadUrl(), { token: user.token, body: Buffer.alloc(MB + 1, 65) });
      assert.equal(file.status, 413);
      const json = await rawRequest(uploadUrl(), {
        token: user.token,
        contentType: "application/json",
        body: Buffer.from(JSON.stringify({ data: "x".repeat(1024) })),
      });
      assert.equal(json.status, 413);
      assert.match(json.json.error.message, /1024 bytes/);
    });
  });

  it("defaults to 100MB, permits only admins to change it, and publishes the persisted cap", async () => {
    const user = await createTestUser("upload-settings@example.test");
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), DEFAULT_MAX_FILE_SIZE_MB * MB);
    for (const role of ["USER", "MOD"] as const) {
      await UserService.setInstanceRole(user.id, role);
      assert.equal(
        (
          await apiFetch(env.baseUrl, "/admin/config", {
            token: user.token,
            method: "PATCH",
            body: { values: { "uploads.maxFileSizeMb": 2 } },
          })
        ).res.status,
        role === "MOD" ? 400 : 403,
      );
    }
    await UserService.setInstanceRole(user.id, "ADMIN");
    const { res, json } = await apiFetch(env.baseUrl, "/admin/config", {
      token: user.token,
      method: "PATCH",
      body: { values: { "uploads.maxFileSizeMb": 2 } },
    });
    assert.equal(res.status, 200);
    assert.equal(json.values["uploads.maxFileSizeMb"].value, 2);
    assert.equal(json.uploadCeilingMb, ConfigLibrary.getUploadCeilingMb());
    assert.equal(ConfigLibrary.getUploadConfig().jsonBodyLimitBytes, JSON_PAYLOAD_LIMIT_BYTES);
    assert.equal((await database.ConfigValue.findByPk("uploads.maxFileSizeMb")).value, "2");
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), 2 * MB);
    const details = await apiFetch(env.baseUrl, "/instance");
    assert.equal(details.res.status, 200);
    assert.equal(details.json.instanceDetails.uploads.maxFileSizeBytes, 2 * MB);
    // another process's save reaches this one as a reload
    await database.ConfigValue.update({ value: "3" }, { where: { key: "uploads.maxFileSizeMb" } });
    await ConfigStore.load();
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), 3 * MB);
  });

  it("rejects invalid limits without partial settings writes", async () => {
    const user = await createTestUser("upload-settings-invalid@example.test");
    await UserService.setInstanceRole(user.id, "ADMIN");
    for (const maxFileSizeMb of [null, [], 0, 1.5, "100", ConfigLibrary.getUploadCeilingMb() + 1]) {
      // null is a reset to the default, so it is valid: pair it with something that is not
      const values =
        maxFileSizeMb === null
          ? { "profiles.videoImages": true, "uploads.jsonBodyLimitBytes": 5_000_000 }
          : { "profiles.videoImages": true, "uploads.maxFileSizeMb": maxFileSizeMb };
      const { res } = await apiFetch(env.baseUrl, "/admin/config", {
        token: user.token,
        method: "PATCH",
        body: { values },
      });
      assert.equal(res.status, 400);
      assert.equal(ConfigStore.get("profiles.videoImages"), false);
      assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), DEFAULT_MAX_FILE_SIZE_MB * MB);
    }
    const ceiling = ConfigLibrary.getUploadCeilingMb();
    await setTestConfig({ "uploads.maxFileSizeMb": ceiling });
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), ceiling * MB);
  });

  it("accepts a binary file exactly at the configured cap and rejects one extra byte before storage", async () => {
    const user = await createTestUser("upload-boundary@example.test");
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    const accepted = await rawRequest(uploadUrl(), { token: user.token, body: Buffer.alloc(MB, 65) });
    assert.equal(accepted.status, 200);
    assert.equal((await MediaService.getById(accepted.json.media.id)).mediaSize, MB);
    const rejected = await rawRequest(uploadUrl(), { token: user.token, body: Buffer.alloc(MB + 1, 65) });
    assert.equal(rejected.status, 413);
    assert.match(rejected.json.error.message, /1 MB/);
    assert.equal(await database.Media.count(), 1);
  });

  it("rejects an oversized declared file before the body is sent, after authenticating the uploader", async () => {
    const user = await createTestUser("upload-header@example.test");
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    const rejected = await rawRequest(uploadUrl(), { token: user.token, contentLength: MB + 1, holdOpen: true });
    assert.equal(rejected.status, 413);
    const unauthorized = await rawRequest(uploadUrl(), { contentLength: MB + 1, holdOpen: true });
    assert.equal(unauthorized.status, 401);
    assert.equal(await database.Media.count(), 0);
  });

  it("bounds chunked binary uploads and rejects excess while the request is still open", async () => {
    const user = await createTestUser("upload-chunked@example.test");
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    assert.equal(
      (await rawRequest(uploadUrl(), { token: user.token, body: Buffer.alloc(MB), chunked: true })).status,
      200,
    );
    const oversized = await rawRequest(uploadUrl(), {
      token: user.token,
      body: Buffer.alloc(MB + 1),
      chunked: true,
      holdOpen: true,
    });
    assert.equal(oversized.status, 413);
    assert.equal(await database.Media.count(), 1);
  });

  it("applies a lower limit saved while a file upload is in flight", async () => {
    const user = await createTestUser("upload-limit-change@example.test");
    await setTestConfig({ "uploads.maxFileSizeMb": 2 });
    const originalLimit = InstanceSettingsService.getMaxFileSizeBytes;
    let startedReading: () => void;
    const transportReady = new Promise<void>((resolve) => {
      startedReading = resolve;
    });
    InstanceSettingsService.getMaxFileSizeBytes = async () => {
      const limit = await originalLimit.call(InstanceSettingsService);
      // Advance one event-loop turn after the real limit read so the transport
      // starts with the old cap before the administrator lowers it.
      if (limit === 2 * MB) setImmediate(startedReading!);
      return limit;
    };
    let uploadRequest: http.ClientRequest;
    const response = new Promise<{ status: number; json: any }>((resolve, reject) => {
      uploadRequest = http.request(
        uploadUrl(),
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${user.token}`,
            "Content-Type": "application/octet-stream",
            "Transfer-Encoding": "chunked",
          },
        },
        (received) => {
          const chunks: Buffer[] = [];
          received.on("data", (chunk) => chunks.push(chunk));
          received.on("end", () =>
            resolve({ status: received.statusCode!, json: JSON.parse(Buffer.concat(chunks).toString()) }),
          );
        },
      );
      uploadRequest.on("error", reject);
      uploadRequest.setTimeout(5000, () => uploadRequest.destroy(new Error("Upload did not finish")));
      uploadRequest.write(Buffer.alloc(MB / 2));
    });
    try {
      await transportReady;
      await setTestConfig({ "uploads.maxFileSizeMb": 1 });
      uploadRequest!.end(Buffer.alloc(MB));
      const rejected = await response;
      assert.equal(rejected.status, 413);
      assert.match(rejected.json.error.message, /1 MB/);
      assert.equal(await database.Media.count(), 0);
    } finally {
      InstanceSettingsService.getMaxFileSizeBytes = originalLimit;
      uploadRequest!.destroy();
    }
  });

  it("discards interrupted uploads and keeps the API available for the next request", async () => {
    const user = await createTestUser("upload-interrupted@example.test");
    const aborted = new Promise<void>((resolve) => {
      env.httpServer.once("request", (request) => request.once("aborted", () => resolve()));
    });
    const request = http.request(uploadUrl(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${user.token}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": MB,
      },
    });
    // The interrupted client has no response to consume. The server must not
    // turn the stream error into an unhandled exception or a partial media row.
    request.on("error", () => undefined);
    await new Promise<void>((resolve, reject) => {
      request.write(Buffer.alloc(4096), (error) => (error ? reject(error) : resolve()));
    });
    request.destroy();
    await aborted;
    const retry = await rawRequest(uploadUrl(), { token: user.token, body: Buffer.from("complete file") });
    assert.equal(retry.status, 200);
    assert.equal(await database.Media.count(), 1);
    assert.equal((await MediaService.getById(retry.json.media.id)).mediaSize, Buffer.byteLength("complete file"));
  });

  it("ignores an invalid stored limit, using the default until an admin saves one", async () => {
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    await database.ConfigValue.update({ value: "-1" }, { where: { key: "uploads.maxFileSizeMb" } });
    await ConfigStore.load();
    assert.equal(await InstanceSettingsService.getMaxFileSizeBytes(), DEFAULT_MAX_FILE_SIZE_MB * MB);
  });

  it("enforces the cap again at the storage service boundary", async () => {
    const user = await createTestUser("upload-service@example.test");
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    const original = LocalStore.save;
    let attemptedStorage = false;
    LocalStore.save = async () => {
      attemptedStorage = true;
      return true;
    };
    try {
      await assert.rejects(
        () =>
          MediaService.createPendingMedia(user.id, MediaType.MESSAGE_ATTACHMENT, Buffer.alloc(MB + 1), "boundary.txt"),
        (error: any) => error.status === 413 && /1 MB/.test(error.message),
      );
      assert.equal(attemptedStorage, false);
    } finally {
      LocalStore.save = original;
    }
  });

  it("applies a byte-based100KiBJSON boundary independently of the admin file limit", async () => {
    await setTestConfig({ "uploads.maxFileSizeMb": ConfigLibrary.getUploadCeilingMb() });
    const emptySize = Buffer.byteLength(JSON.stringify({ text: "" }));
    const exact = Buffer.from(JSON.stringify({ text: "a".repeat(JSON_PAYLOAD_LIMIT_BYTES - emptySize) }));
    assert.equal(exact.length, JSON_PAYLOAD_LIMIT_BYTES);
    const allowed = await rawRequest(`${env.baseUrl}/not-a-route`, { body: exact, contentType: "application/json" });
    assert.equal(allowed.status, 404, "valid boundary JSON must reach routing");
    const tooLarge = Buffer.from(JSON.stringify({ text: "a".repeat(JSON_PAYLOAD_LIMIT_BYTES - emptySize + 1) }));
    assert.equal(
      (await rawRequest(`${env.baseUrl}/not-a-route`, { body: tooLarge, contentType: "application/json" })).status,
      413,
    );
    const unicode = Buffer.from(JSON.stringify({ text: "é".repeat(Math.floor(JSON_PAYLOAD_LIMIT_BYTES / 2)) }));
    assert.ok(unicode.length > JSON_PAYLOAD_LIMIT_BYTES);
    assert.equal(
      (
        await rawRequest(`${env.baseUrl}/not-a-route`, {
          body: unicode,
          contentType: "application/problem+json",
          chunked: true,
        })
      ).status,
      413,
    );
  });

  it("rejects compressed JSON and binary uploads without inflating them", async () => {
    const user = await createTestUser("upload-compressed@example.test");
    const compressed = gzipSync(Buffer.from(JSON.stringify({ text: "a".repeat(JSON_PAYLOAD_LIMIT_BYTES + 1) })));
    assert.equal(
      (
        await rawRequest(`${env.baseUrl}/not-a-route`, {
          body: compressed,
          contentType: "application/json",
          encoding: "gzip",
        })
      ).status,
      415,
    );
    const upload = await rawRequest(uploadUrl(), { token: user.token, body: compressed, encoding: "gzip" });
    assert.equal(upload.status, 415);
    assert.match(upload.json.error.message, /without HTTP compression/);
  });

  it("rejects unsupported body types clearly before normal API controllers", async () => {
    for (const contentType of ["text/plain", "application/octet-stream", "application/x-www-form-urlencoded"]) {
      const result = await rawRequest(`${env.baseUrl}/auth/email/register`, {
        body: Buffer.from("not json"),
        contentType,
      });
      assert.equal(result.status, 415);
      assert.match(result.json.error.message, /application\/json/);
    }
  });

  it("treats empty JSON bodies as missing input rather than an internal server error", async () => {
    const user = await createTestUser("empty-json@example.test");
    for (const chunked of [false, true]) {
      const result = await rawRequest(`${env.baseUrl}/server`, {
        token: user.token,
        contentType: "application/json",
        body: Buffer.alloc(0),
        chunked,
      });
      assert.equal(result.status, 400);
      assert.equal(result.json.error.code, "name_required");
      assert.match(result.json.error.message, /name/i);
    }
    assert.equal(await database.Server.count(), 0);
  });

  it("delivers a readable413 even when a large client upload is already being written", async () => {
    const user = await createTestUser("upload-early-response@example.test");
    await setTestConfig({ "uploads.maxFileSizeMb": 1 });
    const response = await fetch(uploadUrl(), {
      method: "POST",
      headers: { Authorization: `Bearer ${user.token}`, "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(33 * MB),
    });
    assert.equal(response.status, 413);
    assert.match(((await response.json()) as any).error.message, /1 MB/);
    assert.equal(await database.Media.count(), 0);
  });

  it("retains small JSON uploads and accepts binary images when browsers omit MIME metadata", async () => {
    const user = await createTestUser("upload-compatibility@example.test");
    const old = await apiFetch(env.baseUrl, "/media/pending", {
      token: user.token,
      method: "POST",
      body: { mediaType: "message_attachment", filename: "small.txt", file: "SGVsbG8=" },
    });
    assert.equal(old.res.status, 200);
    const image = await rawRequest(`${env.baseUrl}/media/pending?mediaType=user_icon&filename=icon.png&mimeType=`, {
      token: user.token,
      body: TINY_PNG,
    });
    assert.equal(image.status, 200);
  });
});
