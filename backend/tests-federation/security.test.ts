import { before, describe, it } from "mocha";
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  FEDERATION_HEADERS,
  FEDERATION_PROTOCOL_VERSION,
  FEDERATION_WELL_KNOWN_PATH,
  type IFederatedUser,
  type IFederationActivity,
  type IFederationInboxResponse,
  type IRefractWellKnown,
  type IUpdateUserResponse,
} from "@refract-chat/sdk";

interface IInstance {
  domain: string;
  origin: string;
  api: string;
  runPath: string;
}

interface ISession {
  token: string;
  user: { guid: string; username: string };
}

interface IUserResponse {
  success: boolean;
  user: IFederatedUser;
}

interface ISignedRequest {
  path: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

const [A, B]: IInstance[] = JSON.parse(process.env.FEDERATION_INSTANCES || "[]");

// no backend imports: only real http requests exercise discovery, verification and replay storage.
async function request<T>(url: string, options: RequestInit = {}): Promise<{ status: number; json: T }> {
  const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) });
  return { status: response.status, json: (await response.json()) as T };
}

async function register(instance: IInstance): Promise<ISession> {
  const result = await request<ISession>(`${instance.api}/auth/email/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: `signature-${randomUUID().slice(0, 20)}@example.test`,
      password: "federation-security-fixture-password",
    }),
  });
  assert.equal(result.status, 200, "security fixture registration must succeed");
  assert.ok(result.json.token);
  assert.ok(result.json.user.guid.startsWith(`user:${instance.domain}:`));
  // Discovery is part of this suite; fresh users otherwise require a shared server.
  const profile = await request<IUpdateUserResponse>(`${instance.api}/user`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${result.json.token}` },
    body: JSON.stringify({ searchVisibility: "everyone" }),
  });
  assert.equal(profile.status, 200, "security fixture search visibility setup must succeed");
  assert.equal(profile.json.success, true);
  assert.equal(profile.json.user.searchVisibility, "everyone");
  return result.json;
}

// unique queries keep independently signed requests distinct even within the same millisecond.
const uniquePath = (path: string) => `${path}?security=${randomUUID()}`;
const userPath = (user: ISession["user"]) => uniquePath(`/federation/v1/users/${encodeURIComponent(user.guid)}`);
const inboxPath = () => uniquePath("/federation/v1/inbox");
const digestOf = (body: string) => `sha-256=${createHash("sha256").update(body).digest("base64")}`;

function signedRequest(
  sender: IInstance,
  receiver: IInstance,
  key: KeyObject,
  path: string,
  options: { method?: string; body?: string; actor?: string; target?: string; date?: string } = {},
): ISignedRequest {
  const method = (options.method ?? "GET").toUpperCase();
  const target = options.target ?? receiver.domain;
  const date = options.date ?? new Date().toISOString();
  const digest = digestOf(options.body ?? "");
  const actor = options.actor ?? "";
  // independently encode the documented wire contract, including the empty actor's final newline.
  const canonical = [method, path, sender.domain, target, date, digest, actor].join("\n");
  return {
    path,
    method,
    body: options.body,
    headers: {
      "content-type": "application/json",
      [FEDERATION_HEADERS.instance]: sender.domain,
      [FEDERATION_HEADERS.target]: target,
      [FEDERATION_HEADERS.date]: date,
      [FEDERATION_HEADERS.digest]: digest,
      [FEDERATION_HEADERS.signature]: sign(null, Buffer.from(canonical), key).toString("base64"),
      ...(actor ? { [FEDERATION_HEADERS.actor]: actor } : {}),
    },
  };
}

function deliver<T>(receiver: IInstance, signed: ISignedRequest) {
  const { path, ...options } = signed;
  return request<T>(`${receiver.origin}${path}`, options);
}

async function assertDenied(receiver: IInstance, signed: ISignedRequest) {
  const result = await deliver<{ success: boolean; error: { code: string } }>(receiver, signed);
  assert.equal(result.status, 401);
  assert.equal(result.json.success, false);
  assert.equal(result.json.error.code, "federation_signature_invalid");
}

describe("federation signatures across the real http boundary", function () {
  let keyA: KeyObject;
  let keyB: KeyObject;
  let alice: ISession;
  let bob: ISession;

  before(async () => {
    assert.ok(A?.runPath && B?.runPath, "FEDERATION_INSTANCES must describe two running harness fixtures with runPath");
    assert.notEqual(A.domain, B.domain);
    // read only the isolated harness keys; never log or include private key material in assertions.
    const readKey = async (instance: IInstance) =>
      createPrivateKey(await readFile(join(instance.runPath, "data", "federation", "instance-ed25519.pem")));
    keyA = await readKey(A);
    keyB = await readKey(B);
    alice = await register(A);
    bob = await register(B);
  });

  it("discovers both network endpoints and their fixture public keys", async () => {
    for (const [instance, key] of [
      [A, keyA],
      [B, keyB],
    ] as const) {
      const result = await request<IRefractWellKnown>(`${instance.origin}${FEDERATION_WELL_KNOWN_PATH}`);
      assert.equal(result.status, 200);
      assert.equal(result.json.version, FEDERATION_PROTOCOL_VERSION);
      assert.equal(result.json.base_url, instance.domain);
      assert.equal(result.json.federation_url, `${instance.origin}/federation/v1`);
      assert.equal(
        result.json.public_key,
        createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64"),
      );
    }
  });

  it("performs real cross-instance user discovery through the client api", async () => {
    const address = `${bob.user.username}@${B.domain}`;
    const result = await request<{ users: { guid: string; instance: string; username: string }[] }>(
      `${A.api}/user/search?q=${encodeURIComponent(address)}`,
      { headers: { authorization: `Bearer ${alice.token}` } },
    );
    assert.equal(result.status, 200);
    const found = result.json.users.find((user) => user.guid === bob.user.guid);
    assert.ok(found, "cross-instance discovery must return the isolated remote user");
    assert.equal(found.instance, B.domain);
    assert.equal(found.username, address);
  });

  it("accepts independently signed lookups in both directions", async () => {
    for (const [sender, receiver, key, user] of [
      [A, B, keyA, bob.user],
      [B, A, keyB, alice.user],
    ] as const) {
      const result = await deliver<IUserResponse>(receiver, signedRequest(sender, receiver, key, userPath(user)));
      assert.equal(result.status, 200);
      assert.equal(result.json.success, true);
      assert.equal(result.json.user.guid, user.guid);
      assert.equal(result.json.user.username, user.username);
    }
  });

  it("accepts a signed actor belonging to the sender", async () => {
    const result = await deliver<IUserResponse>(
      B,
      signedRequest(A, B, keyA, userPath(bob.user), { actor: alice.user.guid }),
    );
    assert.equal(result.status, 200);
    assert.equal(result.json.user.guid, bob.user.guid);
  });

  it("refuses an exact replay after accepting the original request", async () => {
    const signed = signedRequest(A, B, keyA, userPath(bob.user));
    const first = await deliver<IUserResponse>(B, signed);
    assert.equal(first.status, 200);
    assert.equal(first.json.user.guid, bob.user.guid);
    await assertDenied(B, signed);
  });

  it("refuses a correctly signed request outside the five-minute clock window", async () => {
    await assertDenied(
      B,
      signedRequest(A, B, keyA, userPath(bob.user), { date: new Date(Date.now() - 10 * 60_000).toISOString() }),
    );
  });

  it("refuses a correctly signed request intended for another target", async () => {
    await assertDenied(B, signedRequest(A, B, keyA, userPath(bob.user), { target: A.domain }));
  });

  it("refuses rewriting the signed target to the actual receiver", async () => {
    const signed = signedRequest(A, B, keyA, userPath(bob.user), { target: A.domain });
    signed.headers[FEDERATION_HEADERS.target] = B.domain;
    await assertDenied(B, signed);
  });

  it("refuses changing the signed path and query", async () => {
    const signed = signedRequest(A, B, keyA, userPath(bob.user));
    signed.path = uniquePath(`/federation/v1/users/${encodeURIComponent(bob.user.username)}`);
    await assertDenied(B, signed);
  });

  it("refuses body-byte tampering even when the parsed json is identical", async () => {
    const signed = signedRequest(A, B, keyA, inboxPath(), { method: "POST", body: '{"activities":[]}' });
    signed.body = '{ "activities": [] }';
    await assertDenied(B, signed);
  });

  it("refuses body tampering even with a recomputed digest header", async () => {
    const signed = signedRequest(A, B, keyA, inboxPath(), { method: "POST", body: '{"activities":[]}' });
    signed.body = '{ "activities": [] }';
    signed.headers[FEDERATION_HEADERS.digest] = digestOf(signed.body);
    await assertDenied(B, signed);
  });

  it("refuses adding an otherwise valid same-origin actor after signing", async () => {
    const signed = signedRequest(A, B, keyA, userPath(bob.user));
    signed.headers[FEDERATION_HEADERS.actor] = alice.user.guid;
    await assertDenied(B, signed);
  });

  it("refuses a correctly signed actor belonging to the receiver", async () => {
    await assertDenied(B, signedRequest(A, B, keyA, userPath(bob.user), { actor: bob.user.guid }));
  });

  it("refuses unsigned inbox delivery", async () => {
    await assertDenied(B, {
      path: inboxPath(),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activities: [] }),
    });
  });

  it("acknowledges duplicate activities without accepting them again under fresh signatures", async () => {
    const profile = await deliver<IUserResponse>(A, signedRequest(B, A, keyB, userPath(alice.user)));
    assert.equal(profile.status, 200);
    assert.equal(profile.json.user.guid, alice.user.guid);
    // reuse the real unchanged profile; the queue can only touch this suite's isolated user copy.
    const activity: IFederationActivity<"user.updated"> = {
      id: `activity:${A.domain}:${randomUUID()}`,
      origin: A.domain,
      type: "user.updated",
      actor: alice.user.guid,
      createdAt: new Date().toISOString(),
      payload: { user: profile.json.user },
    };
    const body = JSON.stringify({ activities: [activity, activity] });
    // bound the check to three deliveries; each uses a new signature, not a signature replay.
    const ignored = { id: activity.id, status: "ignored", reason: "already received" };
    for (const [accepted, first] of [
      [1, { id: activity.id, status: "queued" }],
      [0, ignored],
      [0, ignored],
    ] as const) {
      const result = await deliver<IFederationInboxResponse & { success: boolean }>(
        B,
        signedRequest(A, B, keyA, inboxPath(), { method: "POST", body }),
      );
      assert.equal(result.status, 202);
      assert.deepEqual(result.json, { success: true, accepted, rejected: 0, results: [first, ignored] });
    }
  });
});
