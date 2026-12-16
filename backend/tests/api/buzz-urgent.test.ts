import { describe, it, before, beforeEach, after, afterEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, befriend } from "../helpers";
import storage from "../../src/redis/redis";
import ConfigLibrary from "../../src/lib/config";

/**
 * Swap the instance's buzz settings for one test.
 *
 * The config is read from a yaml file at boot, so a test that needs different
 * settings replaces the getter rather than rewriting the file underneath a
 * running server.
 */
function stubBuzzConfig(buzz: { enabled: boolean; cooldownSeconds: number }) {
  const original = ConfigLibrary.getBuzzConfig;
  (ConfigLibrary as any).getBuzzConfig = () => buzz;

  return {
    restore() {
      (ConfigLibrary as any).getBuzzConfig = original;
    },
  };
}

let configStub: { restore: () => void } | null = null;

let httpServer: http.Server;
let baseUrl: string;

let alice: { id: number; guid: string; username: string; token: string };
let bob: { id: number; guid: string; username: string; token: string };
let dmChannelId: number;
let serverChannelId: number;

async function buzz(from: { token: string }, channelId: number) {
  return apiFetch(baseUrl, `/message/channel/${channelId}/buzz`, {
    method: "POST",
    token: from.token,
  });
}

async function send(from: { token: string }, channelId: number, body: Record<string, unknown>) {
  return apiFetch(baseUrl, `/message/channel/${channelId}`, {
    method: "POST",
    token: from.token,
    body,
  });
}

describe("buzz and urgent messages", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    alice = await createTestUser(`buzz-alice-${stamp}@test.com`);
    bob = await createTestUser(`buzz-bob-${stamp}@test.com`);

    await befriend(alice.id, bob.id);

    const { json: dmJson } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: alice.token,
      body: { userGuids: [bob.guid] },
    });
    dmChannelId = dmJson.channel.id;

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: alice.token,
      body: { name: `buzz-server-${stamp}` },
    });

    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${serverJson.server.id}`, {
      token: alice.token,
    });
    serverChannelId = channelsJson.channels[0].id;

    // the cooldown is a real redis key, so it outlives the test that set it
    await storage.client.del(`buzz_cooldown:${alice.id}:${dmChannelId}`);
  });

  after(() => {
    httpServer.close();
  });

  describe("buzz", () => {
    it("is accepted in a direct message", async () => {
      const { res, json } = await buzz(alice, dmChannelId);

      assert.strictEqual(res.status, 200);
      assert.ok(json.retryAfterSeconds > 0, "reports how long until the next buzz is allowed");
    });

    it("is refused a second time inside the cooldown", async () => {
      const { res: firstRes } = await buzz(alice, dmChannelId);
      assert.strictEqual(firstRes.status, 200, "precondition: the first buzz lands");

      const { res, json } = await buzz(alice, dmChannelId);

      assert.strictEqual(res.status, 429);
      assert.strictEqual(json.error?.code ?? json.code, "buzz_cooldown");
    });

    it("is per sender, so the other person may still buzz back", async () => {
      await buzz(alice, dmChannelId);

      const { res } = await buzz(bob, dmChannelId);

      assert.strictEqual(res.status, 200, "bob's cooldown is his own, not alice's");
    });

    it("is refused in a server channel", async () => {
      const { res, json } = await buzz(alice, serverChannelId);

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error?.code ?? json.code, "buzz_not_allowed");
    });

    it("reports the instance's configured cooldown, not a hardcoded minute", async () => {
      const { json } = await buzz(alice, dmChannelId);

      assert.strictEqual(json.retryAfterSeconds, ConfigLibrary.getBuzzConfig().cooldownSeconds);
    });
  });

  describe("buzz configuration", () => {
    afterEach(() => {
      configStub?.restore();
      configStub = null;
    });

    it("is refused entirely when the operator disables it", async () => {
      configStub = stubBuzzConfig({ enabled: false, cooldownSeconds: 60 });

      const { res, json } = await buzz(alice, dmChannelId);

      assert.strictEqual(res.status, 400);
      assert.strictEqual(json.error?.code ?? json.code, "buzz_not_allowed");
    });

    it("honours a shorter configured cooldown", async () => {
      configStub = stubBuzzConfig({ enabled: true, cooldownSeconds: 1 });

      const { json } = await buzz(alice, dmChannelId);
      assert.strictEqual(json.retryAfterSeconds, 1, "the claim is taken for the configured window");

      // the key really does expire on the configured schedule rather than the default
      await new Promise((resolve) => setTimeout(resolve, 1300));

      const { res } = await buzz(alice, dmChannelId);
      assert.strictEqual(res.status, 200, "a second buzz is allowed once the short cooldown lapses");
    });
  });

  describe("urgent messages", () => {
    it("marks the message urgent when asked", async () => {
      const { res, json } = await send(alice, dmChannelId, { content: "the server is down", urgent: true });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.message.isUrgent, true);
    });

    it("leaves an ordinary message alone", async () => {
      const { json } = await send(alice, dmChannelId, { content: "morning" });

      assert.strictEqual(json.message.isUrgent, false);
    });

    it("rejects a non-boolean urgent flag", async () => {
      const { res } = await send(alice, dmChannelId, { content: "hi", urgent: "yes" });

      assert.strictEqual(res.status, 400);
    });

    it("lists the recipient's unread urgent messages", async () => {
      await send(alice, dmChannelId, { content: "please read this", urgent: true });

      const { res, json } = await apiFetch(baseUrl, "/message/urgent", { token: bob.token });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.messages.length, 1);
      assert.strictEqual(json.messages[0].content, "please read this");
      assert.strictEqual(json.messages[0].author.id, alice.id);
    });

    it("does not report the sender's own urgent message back to them", async () => {
      await send(alice, dmChannelId, { content: "please read this", urgent: true });

      const { json } = await apiFetch(baseUrl, "/message/urgent", { token: alice.token });

      assert.strictEqual(json.messages.length, 0);
    });

    it("drops it once the recipient has read it", async () => {
      const { json: sendJson } = await send(alice, dmChannelId, { content: "please read this", urgent: true });

      const { res: readRes } = await apiFetch(baseUrl, `/read/${dmChannelId}`, {
        method: "POST",
        token: bob.token,
        body: { lastReadMessageId: sendJson.message.id },
      });
      assert.strictEqual(readRes.status, 200, "precondition: the read position moves");

      const { json } = await apiFetch(baseUrl, "/message/urgent", { token: bob.token });

      assert.strictEqual(json.messages.length, 0);
    });

    it("ignores ordinary messages", async () => {
      await send(alice, dmChannelId, { content: "not urgent" });

      const { json } = await apiFetch(baseUrl, "/message/urgent", { token: bob.token });

      assert.strictEqual(json.messages.length, 0);
    });
  });
});
