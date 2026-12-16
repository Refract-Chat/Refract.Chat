import { describe, it, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";

import { setupSocketTest, waitForEvent } from "../socket-helpers";
import { apiFetch } from "../helpers";

import { SocketEventType } from "@refract-chat/sdk";

/**
 * Both people have to hear about a block as it happens, or the blocked
 * person's open conversation keeps offering a composer the server will refuse.
 */
describe("socket - block changes", () => {
  let env: any;

  beforeEach(async () => {
    env = await setupSocketTest();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("tells both people when a block is added, naming the other person", async () => {
    const [blocker, blocked] = env.users;

    const blockerHears = waitForEvent(blocker.socket, SocketEventType.USER_BLOCK_CHANGED);
    const blockedHears = waitForEvent(blocked.socket, SocketEventType.USER_BLOCK_CHANGED);

    const { res } = await apiFetch(env.baseUrl, "/friends/block", {
      method: "POST",
      token: blocker.token,
      body: { blockedGuid: blocked.guid },
    });
    assert.strictEqual(res.status, 200);

    const [toBlocker, toBlocked] = await Promise.all([blockerHears, blockedHears]);

    // each is told about the *other* person, which is what a client needs to
    // find the conversation to lock
    assert.deepStrictEqual(toBlocker, { userId: blocked.id, blocked: true });
    assert.deepStrictEqual(toBlocked, { userId: blocker.id, blocked: true });
  });

  it("tells both people when the block is lifted", async () => {
    const [blocker, blocked] = env.users;

    await apiFetch(env.baseUrl, "/friends/block", {
      method: "POST",
      token: blocker.token,
      body: { blockedGuid: blocked.guid },
    });

    const blockerHears = waitForEvent(blocker.socket, SocketEventType.USER_BLOCK_CHANGED);
    const blockedHears = waitForEvent(blocked.socket, SocketEventType.USER_BLOCK_CHANGED);

    const { res } = await apiFetch(env.baseUrl, `/friends/blocked/${blocked.guid}`, {
      method: "DELETE",
      token: blocker.token,
    });
    assert.strictEqual(res.status, 200);

    const [toBlocker, toBlocked] = await Promise.all([blockerHears, blockedHears]);

    assert.deepStrictEqual(toBlocker, { userId: blocked.id, blocked: false });
    assert.deepStrictEqual(toBlocked, { userId: blocker.id, blocked: false });
  });
});
