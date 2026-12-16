import { describe, it, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";

import { setupSocketTest, waitForEvent, emitWithCallback, waitForEventWithPredicate } from "../socket-helpers";

import { SocketEventType } from "@refract-chat/sdk";

describe("socket - typing indicators", () => {
  let env: any;

  beforeEach(async () => {
    env = await setupSocketTest(3);
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("rejects malformed payloads without dropping the session or crashing the handler", async () => {
    const socket = env.users[0].socket;
    for (const data of [null, "channel", {}, { channelId: -1 }, { channelId: "1" }]) {
      const reply = await emitWithCallback(socket, SocketEventType.TYPING_START, data);
      assert.equal(reply.error, "A valid channel ID is required.");
    }
    socket.emit(SocketEventType.TYPING_STOP, { channelId: 1 }, "not-an-acknowledgement");
    const reply = await emitWithCallback(socket, SocketEventType.TYPING_STOP, { channelId: 1 });
    assert.equal(reply.success, true);
    assert.equal(socket.connected, true);
  });

  it("user1 typing visible to user2", async () => {
    const [user1, user2] = env.users;

    const typingPromise = waitForEvent(user2.socket, SocketEventType.CHANNEL_TYPING);

    await emitWithCallback(user1.socket, SocketEventType.TYPING_START, { channelId: 1 });

    const event = await typingPromise;

    console.log("received typing event", { event });

    assert.strictEqual(event.channelId, env.createdServer.channels.text.id);
    assert.strictEqual(event.typing.length, 1);
    assert.strictEqual(event.typing[0].userId, user1.id);
  });

  it("user1 stop typing visible to user2", async () => {
    const [user1, user2] = env.users;

    const stopPromise = waitForEvent(user2.socket, SocketEventType.CHANNEL_TYPING);

    await emitWithCallback(user1.socket, SocketEventType.TYPING_STOP, { channelId: 1 });

    const event = await stopPromise;

    console.log("received typing stop event", { event });

    assert.strictEqual(event.channelId, env.createdServer.channels.text.id);
    assert.strictEqual(event.typing.length, 0);
  });

  it("multiple users typing simultaneously", async () => {
    const [u1, u2, u3] = env.users;

    const createdChannelId = env.createdServer.channels.text.id;

    // wait for each user to receive a typing event with all 3 users
    const p1 = waitForEventWithPredicate(
      u1.socket,
      SocketEventType.CHANNEL_TYPING,
      (e) => e.typing && e.typing.length === 3,
    );
    const p2 = waitForEventWithPredicate(
      u2.socket,
      SocketEventType.CHANNEL_TYPING,
      (e) => e.typing && e.typing.length === 3,
    );
    const p3 = waitForEventWithPredicate(
      u3.socket,
      SocketEventType.CHANNEL_TYPING,
      (e) => e.typing && e.typing.length === 3,
    );

    // all 3 users start typing
    await emitWithCallback(u1.socket, SocketEventType.TYPING_START, { channelId: createdChannelId });
    await emitWithCallback(u2.socket, SocketEventType.TYPING_START, { channelId: createdChannelId });
    await emitWithCallback(u3.socket, SocketEventType.TYPING_START, { channelId: createdChannelId });

    // wait for all three users to receive the complete typing event
    const [eventU1, eventU2, eventU3] = await Promise.all([p1, p2, p3]);

    console.log("received typing events for multiple users", { eventU1, eventU2, eventU3 });

    // verify each event has all 3 users typing
    assert.strictEqual(eventU1.typing.length, 3);
    assert.strictEqual(eventU2.typing.length, 3);
    assert.strictEqual(eventU3.typing.length, 3);

    // verify all user ids are present in each event
    const userIds1 = eventU1.typing.map((t: any) => t.userId);
    const userIds2 = eventU2.typing.map((t: any) => t.userId);
    const userIds3 = eventU3.typing.map((t: any) => t.userId);

    [userIds1, userIds2, userIds3].forEach((userIds) => {
      assert.ok(userIds.includes(u1.id));
      assert.ok(userIds.includes(u2.id));
      assert.ok(userIds.includes(u3.id));
    });
  });
});
