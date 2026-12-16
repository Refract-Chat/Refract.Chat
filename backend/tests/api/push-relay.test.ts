import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign } from "jsonwebtoken";
import {
  PUSH_RELAY_HEADERS,
  PUSH_RELAY_WELL_KNOWN_PATH,
  pushRelayRegistrationSigningString,
  type IPushRelayCredential,
  type IPushRelayRegistration,
} from "@refract-chat/sdk";
import { createTestServer, createTestUser, apiFetch } from "../helpers";
import ConfigLibrary from "../../src/lib/config";
import FederationKeys from "../../src/federation/keys";
import UserService from "../../src/services/user";
import PushRelayService from "../../src/services/pushRelay";

describe("instance push relay administration", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let admin: Awaited<ReturnType<typeof createTestUser>>;
  let directory: string;
  let file: string;
  let registration: IPushRelayRegistration | null;
  let credential: IPushRelayCredential;
  let calls: string[];
  let failClaim: boolean;
  let failAck: boolean;
  let tamperCredential: boolean;
  let missing: boolean;
  let previousUrl: string | undefined;
  const originalFetch = globalThis.fetch;
  const relayUrl = "https://push.example.test";
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "refract-push-relay-"));
    file = join(directory, "private", "push-relay.json");
    previousUrl = process.env.PUSH_RELAY_URL;
    process.env.PUSH_RELAY_URL = relayUrl;
    ConfigLibrary.setFederationConfigForTests({
      enabled: false,
      privateKeyPath: join(directory, "private", "identity.pem"),
    });
    FederationKeys.resetForTests();
    admin = await createTestUser("relay-admin@example.test");
    await UserService.setInstanceRole(admin.id, "ADMIN");
    registration = null;
    calls = [];
    failClaim = false;
    failAck = false;
    tamperCredential = false;
    missing = false;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== relayUrl) return originalFetch(input, init);
      const endpoint = url.pathname;
      calls.push(`${init?.method} ${endpoint}`);
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : "";
      const proof = pushRelayRegistrationSigningString({
        method: init?.method ?? "GET",
        path: endpoint,
        instance: headers.get(PUSH_RELAY_HEADERS.instance)!,
        audience: relayUrl,
        timestamp: headers.get(PUSH_RELAY_HEADERS.timestamp)!,
        nonce: headers.get(PUSH_RELAY_HEADERS.nonce)!,
        bodyHash: createHash("sha256").update(body).digest("hex"),
      });
      const key = createPublicKey({
        key: Buffer.from(FederationKeys.publicKey(), "base64"),
        type: "spki",
        format: "der",
      });
      assert.ok(
        verify(null, Buffer.from(proof), key, Buffer.from(headers.get(PUSH_RELAY_HEADERS.signature)!, "base64")),
      );
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      if (missing && endpoint !== "/api/v1/registrations")
        return Response.json({ success: false, error: { code: "registration_not_found" } }, { status: 404 });
      if (endpoint === "/api/v1/registrations") {
        const submitted = JSON.parse(body);
        assert.equal(submitted.publicKey, FederationKeys.publicKey());
        registration ??= {
          id: submitted.id,
          instance: submitted.instance,
          keyFingerprint: createHash("sha256").update(submitted.publicKey).digest("hex"),
          status: "pending",
          createdAt: new Date().toISOString(),
          decidedAt: null,
          reason: null,
          tokenId: null,
          expiresAt: null,
          requestsPerMinute: null,
          devicesPerMinute: null,
        };
      }
      if (endpoint.endsWith("/claim")) {
        assert.equal(registration!.status, "approved");
        if (failClaim) {
          failClaim = false;
          throw new Error("synthetic lost claim response");
        }
        return Response.json({
          success: true,
          registration,
          credential: tamperCredential ? { ...credential, tokenId: randomUUID() } : credential,
        });
      }
      if (endpoint.endsWith("/ack")) {
        // Assert the real durable file exists before the backend acknowledges the token.
        const saved = JSON.parse(await readFile(file, "utf8"));
        assert.equal(saved.credential.token, credential.token);
        assert.equal(JSON.parse(body).tokenId, credential.tokenId);
        if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
        registration!.status = "active";
        if (failAck) {
          failAck = false;
          throw new Error("synthetic lost ack response");
        }
      }
      return Response.json({ success: true, registration });
    };
  });
  afterEach(async () => {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) delete process.env.PUSH_RELAY_URL;
    else process.env.PUSH_RELAY_URL = previousUrl;
    FederationKeys.resetForTests();
    await rm(directory, { recursive: true, force: true });
  });
  const approve = () => {
    const issuedAt = Math.floor(Date.now() / 1000);
    const tokenId = randomUUID();
    const expiresAt = new Date((issuedAt + 180 * 86400) * 1000).toISOString();
    Object.assign(registration!, {
      status: "approved",
      decidedAt: new Date().toISOString(),
      tokenId,
      expiresAt,
      requestsPerMinute: 30,
      devicesPerMinute: 100,
    });
    credential = {
      token: sign(
        {
          sub: registration!.instance,
          iss: relayUrl,
          aud: relayUrl,
          jti: tokenId,
          iat: issuedAt,
          exp: issuedAt + 180 * 86400,
          keyHash: registration!.keyFingerprint,
        },
        "synthetic-relay-signing-secret",
        { algorithm: "HS256" },
      ),
      tokenId,
      instance: registration!.instance,
      issuer: relayUrl,
      expiresAt,
      requestsPerMinute: 30,
      devicesPerMinute: 100,
    };
  };

  it("permits only instance administrators to register, check or read relay settings", async () => {
    for (const role of ["USER", "MOD"] as const) {
      await UserService.setInstanceRole(admin.id, role);
      for (const [endpoint, method] of [
        ["/admin/push-relay", "GET"],
        ["/admin/push-relay/register", "POST"],
        ["/admin/push-relay/check", "POST"],
      ]) {
        assert.equal((await apiFetch(env.baseUrl, endpoint, { token: admin.token, method })).res.status, 403);
      }
    }
    assert.equal(calls.length, 0);
  });

  it("publishes the public identity key even while federation is disabled", async () => {
    const response = await originalFetch(env.socketUrl + PUSH_RELAY_WELL_KNOWN_PATH);
    const result = (await response.json()) as { base_url: string; public_key: string };
    assert.equal(response.status, 200);
    assert.equal(result.public_key, FederationKeys.publicKey());
    assert.equal(result.base_url, "test.example.test");
    assert.deepEqual(Object.keys(result).sort(), ["base_url", "public_key"]);
  });

  it("persists an approved credential privately and returns only metadata to administrators", async () => {
    const before = await apiFetch(env.baseUrl, "/admin/push-relay", { token: admin.token });
    assert.equal(before.json.registration, null);
    const submitted = await apiFetch(env.baseUrl, "/admin/push-relay/register", { token: admin.token, method: "POST" });
    assert.equal(submitted.res.status, 200);
    assert.equal(submitted.json.registration.status, "pending");
    approve();
    const checked = await apiFetch(env.baseUrl, "/admin/push-relay/check", { token: admin.token, method: "POST" });
    assert.equal(checked.res.status, 200);
    assert.equal(checked.json.registration.status, "active");
    assert.equal(checked.json.credentialConfigured, true);
    assert.equal(checked.res.headers.get("cache-control"), "no-store");
    assert.ok(!JSON.stringify(checked.json).includes(credential.token));
    assert.equal((await PushRelayService.getCredential())?.token, credential.token);
    if (process.platform !== "win32") {
      assert.equal((await stat(file)).mode & 0o777, 0o600);
      assert.equal((await stat(join(directory, "private"))).mode & 0o777, 0o700);
    }
    await PushRelayService.check();
    assert.equal(calls.filter((call) => call.endsWith("/claim")).length, 1);
  });

  it("recovers a lost claim response without issuing a new request", async () => {
    await PushRelayService.register();
    approve();
    failClaim = true;
    const id = registration!.id;
    await assert.rejects(PushRelayService.check(), /Could not reach/);
    assert.equal((await PushRelayService.getStatus()).credentialConfigured, false);
    assert.equal((await PushRelayService.check()).registration?.status, "active");
    assert.equal(registration!.id, id);
    assert.equal(calls.filter((call) => call.endsWith("/claim")).length, 2);
  });

  it("allows new registration when the relay no longer has an old pending request", async () => {
    await PushRelayService.register();
    const oldId = registration!.id;
    missing = true;
    const result = await PushRelayService.check();
    assert.equal(result.registration?.status, "expired");
    missing = false;
    registration = null;
    const renewed = await PushRelayService.register();
    assert.equal(renewed.registration?.status, "pending");
    assert.notEqual(renewed.registration?.id, oldId);
  });

  it("recovers a lost acknowledgement after saving without requesting the token again", async () => {
    await PushRelayService.register();
    approve();
    failAck = true;
    await assert.rejects(PushRelayService.check(), /Could not reach/);
    assert.equal(JSON.parse(await readFile(file, "utf8")).credential.token, credential.token);
    assert.equal((await PushRelayService.check()).registration?.status, "active");
    assert.equal(calls.filter((call) => call.endsWith("/claim")).length, 1);
  });

  it("refuses mismatched credentials and does not acknowledge or save them", async () => {
    await PushRelayService.register();
    approve();
    tamperCredential = true;
    await assert.rejects(PushRelayService.check(), /does not match/);
    assert.equal(JSON.parse(await readFile(file, "utf8")).credential, null);
    assert.equal(calls.filter((call) => call.endsWith("/ack")).length, 0);
  });

  it("records denial and disables a credential when its grant is revoked", async () => {
    await PushRelayService.register();
    registration!.status = "denied";
    registration!.reason = "Contact the relay operator.";
    assert.equal((await PushRelayService.check()).registration?.reason, registration!.reason);
    assert.equal(calls.filter((call) => call.endsWith("/claim")).length, 0);
    registration = null;
    await PushRelayService.register();
    approve();
    await PushRelayService.check();
    registration!.status = "revoked";
    assert.equal((await PushRelayService.check()).credentialConfigured, false);
    assert.equal(await PushRelayService.getCredential(), null);
  });
});
