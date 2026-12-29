import { describe, it, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";

import { setupSocketTest, waitForEvent } from "../socket-helpers";

import { emojiToken, MAX_STATUS_EMOJI_LENGTH, MAX_STATUS_MESSAGE_LENGTH, SocketEventType } from "@refract-chat/sdk";
import { apiFetch, befriend } from "../helpers";
import SocketController from "../../src/controllers/socket";

// ensure we import correct path for friendship service - adjust relative path

// tests around user status/socket payloads

describe("socket - user status broadcasts", () => {
  let env: any;

  beforeEach(async () => {
    env = await setupSocketTest();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("sends activeStatus field when a friend is added", async () => {
    const [user1, user2] = env.users;

    const friendRequest1 = await apiFetch(env.baseUrl, `/friends/request`, {
      method: "POST",
      token: user1.token,
      body: { recipientGuid: user2.guid },
    });
    const friendship = friendRequest1.json.friendship;
    console.error("friendship requested:", friendship);

    const pendingUser2 = await apiFetch(env.baseUrl, "/friends/requests/incoming", {
      token: user2.token,
    });
    const requestFromUser1 = pendingUser2.json.requests.find((f: any) => f.initiatorId === user1.id);
    console.error("requestFromUser1:", requestFromUser1);

    // we expect status events during acceptance, so let's clear them or wait for them
    const acceptPromise1 = waitForEvent(user1.socket, SocketEventType.FRIEND_ACCEPT);
    const initialStatusPromise1 = waitForEvent(user1.socket, SocketEventType.USER_STATUS);

    const acceptPromise2 = waitForEvent(user2.socket, SocketEventType.FRIEND_ACCEPT);
    const initialStatusPromise2 = waitForEvent(user2.socket, SocketEventType.USER_STATUS);

    // ACCEPT THE FRIENDSHIP
    await apiFetch(env.baseUrl, `/friends/${requestFromUser1.id}/accept`, {
      method: "PATCH",
      token: user2.token,
    });

    const acceptEvent = await acceptPromise1;
    console.error("acceptEvent:", acceptEvent.friendshipId, friendship.id);
    assert.strictEqual(acceptEvent.friendshipId, friendship.id);
    assert.strictEqual(acceptEvent.friend.id, user2.id);
    assert.ok(acceptEvent.friend.username, "should contain friend details");
    assert.ok(acceptEvent.friend.activeStatus, "should contain friend details");

    const statusEvent1 = await initialStatusPromise1;
    console.error("statusEvent1:", statusEvent1);
    assert.strictEqual(statusEvent1.userId, user2.id);
    assert.ok(statusEvent1.activeStatus, "should contain friend status");
    assert.strictEqual(statusEvent1.activeStatus, "online");
    assert.ok("statusMessage" in statusEvent1, "status event should include statusMessage");
    assert.ok("statusEmoji" in statusEvent1, "status event should include statusEmoji");

    const statusEvent2 = await initialStatusPromise2;
    console.error("statusEvent2:", statusEvent2);
    assert.strictEqual(statusEvent2.userId, user1.id);
    assert.ok(statusEvent2.activeStatus, "should contain friend status");
    assert.strictEqual(statusEvent2.activeStatus, "online");
    assert.ok("statusMessage" in statusEvent2, "status event should include statusMessage");
    assert.ok("statusEmoji" in statusEvent2, "status event should include statusEmoji");
  });

  it("sends user:status events", async () => {
    const [user1, user2] = env.users;

    // user1 waits for user:status (from user2)
    const statusPromise1 = waitForEvent(user1.socket, SocketEventType.USER_STATUS);
    const statusPromise2 = waitForEvent(user2.socket, SocketEventType.USER_STATUS);

    // update user1's status via the REST endpoint
    await apiFetch(env.baseUrl, "/user/status", {
      method: "PUT",
      token: user1.token,
      body: { activeStatus: "idle" },
    });

    const statusEvent = await statusPromise1;
    console.error("statusEvent:", statusEvent);
    assert.strictEqual(statusEvent.userId, user1.id);
    assert.ok(statusEvent.activeStatus, "should contain friend status");
    assert.strictEqual(statusEvent.activeStatus, "idle");
    assert.ok("statusMessage" in statusEvent, "status event should include statusMessage");
    assert.ok("statusEmoji" in statusEvent, "status event should include statusEmoji");

    const statusEvent2 = await statusPromise2;
    assert.strictEqual(statusEvent2.userId, user1.id);
    assert.ok(statusEvent2.activeStatus, "should contain friend status");
    assert.strictEqual(statusEvent2.activeStatus, "idle");
    assert.ok("statusMessage" in statusEvent2, "status event should include statusMessage");
    assert.ok("statusEmoji" in statusEvent2, "status event should include statusEmoji");
  });

  it("keeps a chosen status through reconnecting, without telling anyone it was chosen", async () => {
    const [user1, user2] = env.users;
    const setStatus = (activeStatus: unknown) =>
      apiFetch(env.baseUrl, "/user/status", { method: "PUT", token: user1.token, body: { activeStatus } });
    // friends see each other's status on a profile
    await befriend(user1.id, user2.id);
    const seenBy = async (viewer: { token: string }) =>
      (await apiFetch(env.baseUrl, `/user/${user1.guid}/profile`, { token: viewer.token })).json.profile.user;

    assert.equal((await setStatus("away")).res.status, 400);
    assert.equal((await setStatus("dnd")).res.status, 200);
    // connecting again, as after a reload, restores do not disturb rather than going online
    await SocketController.handleConnect(user1.id);
    assert.equal((await seenBy(user2)).activeStatus, "dnd");

    // invisible is offline to everyone else, before and after reconnecting
    await setStatus("offline");
    await SocketController.handleConnect(user1.id);
    const seen = await seenBy(user2);
    assert.equal(seen.activeStatus, "offline");
    assert.ok(!JSON.stringify(seen).includes("chosenStatus"));

    // choosing online again is what connecting means
    await setStatus("online");
    await SocketController.handleConnect(user1.id);
    assert.equal((await seenBy(user2)).activeStatus, "online");
  });

  it("refuses a custom status that isn't text or is too long, and clears one with null", async () => {
    const [user1] = env.users;
    const setStatus = (body: Record<string, unknown>) =>
      apiFetch(env.baseUrl, "/user/status", { method: "PUT", token: user1.token, body });

    assert.equal((await setStatus({ statusMessage: "x".repeat(MAX_STATUS_MESSAGE_LENGTH + 1) })).res.status, 400);
    assert.equal((await setStatus({ statusMessage: { text: "hi" } })).res.status, 400);
    assert.equal((await setStatus({ statusEmoji: "🎉".repeat(MAX_STATUS_EMOJI_LENGTH) })).res.status, 400);

    const set = await setStatus({ statusMessage: "x".repeat(MAX_STATUS_MESSAGE_LENGTH), statusEmoji: "🎉" });
    assert.equal(set.res.status, 200);
    assert.equal(set.json.statusEmoji, "🎉");

    const mediaGuid = "media:localhost:11111111-1111-4111-8111-111111111111";
    const custom = emojiToken({ name: "party", mediaGuid, extension: "gif" });
    assert.equal((await setStatus({ statusEmoji: custom })).json.statusEmoji, custom);
    assert.equal((await setStatus({ statusEmoji: `${custom}${custom}` })).res.status, 400);

    const cleared = await setStatus({ statusMessage: null, statusEmoji: null });
    assert.equal(cleared.res.status, 200);
    assert.equal(cleared.json.statusMessage, null);
    assert.equal(cleared.json.statusEmoji, null);
  });

  it("sends friend:request when a friend request is sent", async () => {
    const [user1, user2] = env.users;

    const requestPromise = waitForEvent(user2.socket, SocketEventType.FRIEND_REQUEST);

    await apiFetch(env.baseUrl, "/friends/request", {
      method: "POST",
      token: user1.token,
      body: { recipientGuid: user2.guid },
    });

    const event = await requestPromise;
    assert.ok(event.friendshipId, "should contain friendshipId");
    assert.strictEqual(event.initiator.id, user1.id);
    assert.strictEqual(event.initiator.username, user1.username);
  });

  it("sends friend:remove when a friendship is deleted", async () => {
    const [user1, user2] = env.users;

    // create & accept friendship
    const friendshipRes = await apiFetch(env.baseUrl, "/friends/request", {
      method: "POST",
      token: user1.token,
      body: { recipientGuid: user2.guid },
    });
    const friendship = friendshipRes.json.friendship;
    await apiFetch(env.baseUrl, `/friends/${friendship.id}/accept`, {
      method: "PATCH",
      token: user2.token,
    });

    const removePromise = waitForEvent(user2.socket, SocketEventType.FRIEND_REMOVE);

    await apiFetch(env.baseUrl, `/friends/${friendship.id}`, {
      method: "DELETE",
      token: user1.token,
    });

    const event = await removePromise;
    assert.strictEqual(event.friendshipId, friendship.id);
    assert.strictEqual(event.removerId, user1.id);
  });
});
