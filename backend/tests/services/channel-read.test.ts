import { describe, it, beforeEach } from "mocha";
import assert from "node:assert/strict";

import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelReadService from "../../src/services/channelRead";
import MessageService from "../../src/services/message";
import { createTestUser } from "../helpers";
import database from "../../models";

describe("channel read service", () => {
  let user1: { id: number; guid: string; username: string; token: string };
  let user2: { id: number; guid: string; username: string; token: string };
  let serverId: number;
  let channelId: number;

  beforeEach(async () => {
    user1 = await createTestUser(`read-user1-${Date.now()}@test.com`);
    user2 = await createTestUser(`read-user2-${Date.now()}@test.com`);

    const createdServer = await ServerService.create({
      name: `read-service-server-${Date.now()}`,
      description: "channel read service test",
      createdBy: user1.id,
    });

    serverId = createdServer.server.id;
    channelId = createdServer.channels.text.id;

    // a server channel is reached through membership of its server
    await ServerMemberService.addMember(serverId, user2.id);
    await ChannelReadService.initializeChannelRead(user2.id, channelId);
  });

  it("initializeChannelRead returns existing channel read after join", async () => {
    const firstRead = await ChannelReadService.initializeChannelRead(user2.id, channelId);
    const secondRead = await ChannelReadService.initializeChannelRead(user2.id, channelId);

    assert.ok(firstRead);
    assert.strictEqual(firstRead.userId, user2.id);
    assert.strictEqual(firstRead.channelId, channelId);

    assert.ok(secondRead);
    assert.strictEqual(secondRead.id, firstRead.id);
  });

  it("initializeChannelRead falls back to server membership join time", async () => {
    const readState = await ChannelReadService.initializeChannelRead(user1.id, channelId);
    assert.ok(readState);
    assert.strictEqual(readState.userId, user1.id);
    assert.strictEqual(readState.channelId, channelId);
  });

  it("initializeChannelRead throws when user is not a member", async () => {
    const outsider = await createTestUser(`read-outsider-${Date.now()}@test.com`);

    await assert.rejects(
      () => ChannelReadService.initializeChannelRead(outsider.id, channelId),
      /Channel member not found/,
    );
  });

  it("updateReadPosition updates lastReadAt and clears unread count", async () => {
    // message created after join should be unread for user2
    const message = await MessageService.create({
      channelId,
      createdBy: user1.id,
      content: "hello read test",
    });

    const unreadBefore = await ChannelReadService.getUnreadCount(user2.id, channelId);
    assert.strictEqual(unreadBefore, 1);

    const updatedRead = await ChannelReadService.updateReadPosition(user2.id, channelId, message.id);
    assert.strictEqual(updatedRead.userId, user2.id);
    assert.strictEqual(updatedRead.channelId, channelId);

    const unreadAfter = await ChannelReadService.getUnreadCount(user2.id, channelId);
    assert.strictEqual(unreadAfter, 0);

    const readState = await ChannelReadService.getReadState(user2.id, channelId);
    assert.ok(readState);
    assert.strictEqual(readState.unreadCount, 0);
  });

  it("markChannelAllAsRead sets unread count to zero", async () => {
    await MessageService.create({
      channelId,
      createdBy: user1.id,
      content: "a second message",
    });

    const unreadBefore = await ChannelReadService.getUnreadCount(user2.id, channelId);
    assert.strictEqual(unreadBefore, 1);

    await ChannelReadService.markChannelAllAsRead(user2.id, channelId);

    const unreadAfter = await ChannelReadService.getUnreadCount(user2.id, channelId);
    assert.strictEqual(unreadAfter, 0);
  });

  it("updateReadPosition throws when message does not exist", async () => {
    await assert.rejects(() => ChannelReadService.updateReadPosition(user2.id, channelId, 999999), /Message not found/);
  });

  it("getReadState returns null for users who cannot initialize read state", async () => {
    const outsider = await createTestUser(`read-state-outsider-${Date.now()}@test.com`);
    const readState = await ChannelReadService.getReadState(outsider.id, channelId);
    assert.strictEqual(readState, null);
  });

  it("getUnreadCount returns zero when no read state exists", async () => {
    const outsider = await createTestUser(`read-unread-outsider-${Date.now()}@test.com`);
    const unread = await ChannelReadService.getUnreadCount(outsider.id, channelId);
    assert.strictEqual(unread, 0);
  });

  it("getChannelUnreadCounts returns data for all channels and filtered by server", async () => {
    await MessageService.create({
      channelId,
      createdBy: user1.id,
      content: "another message",
    });

    const secondServer = await ServerService.create({
      name: `read-service-server-b-${Date.now()}`,
      description: "second channel read service test server",
      createdBy: user1.id,
    });
    const secondChannelId = secondServer.channels.text.id;
    await ServerMemberService.addMember(secondServer.server.id, user2.id);
    await MessageService.create({
      channelId: secondChannelId,
      createdBy: user1.id,
      content: "message in other server",
    });

    const countsAll = await ChannelReadService.getChannelUnreadCounts(user2.id);
    assert.ok(typeof countsAll[channelId] === "number");
    assert.ok(countsAll[channelId] >= 1);
    assert.ok(typeof countsAll[secondChannelId] === "number");
    assert.ok(countsAll[secondChannelId] >= 1);

    const countsServer = await ChannelReadService.getChannelUnreadCounts(user2.id, serverId);
    assert.ok(typeof countsServer[channelId] === "number");
    assert.strictEqual(countsServer[channelId], countsAll[channelId]);
    assert.strictEqual(Object.hasOwn(countsServer, secondChannelId), false);
  });

  it("getChannelUnreadCounts counts channels the user has never opened", async () => {
    // a brand new member has no ChannelRead row until something reads it, but
    // the sidebar badge still has to show messages that arrived since they
    // joined
    const newcomer = await createTestUser(`read-newcomer-${Date.now()}@test.com`);
    await ServerMemberService.addMember(serverId, newcomer.id);

    await MessageService.create({
      channelId,
      createdBy: user1.id,
      content: "arrived after the newcomer joined",
    });

    const readRow = await database.ChannelRead.findOne({
      where: { userId: newcomer.id, channelId },
    });
    assert.strictEqual(readRow, null, "precondition: no read row exists yet");

    const counts = await ChannelReadService.getChannelUnreadCounts(newcomer.id);
    assert.strictEqual(counts[channelId], 1);
  });

  it("getChannelUnreadCounts ignores the user's own messages", async () => {
    await ChannelReadService.markChannelAllAsRead(user2.id, channelId);

    await MessageService.create({
      channelId,
      createdBy: user2.id,
      content: "talking to myself",
    });

    const counts = await ChannelReadService.getChannelUnreadCounts(user2.id);
    assert.strictEqual(counts[channelId], 0);

    // and the single-channel path has to agree, or the badge and the unread
    // divider would disagree about the same channel
    const single = await ChannelReadService.getUnreadCount(user2.id, channelId);
    assert.strictEqual(single, 0);
  });

  it("getChannelUnreadCounts reports zero for a fully read channel rather than omitting it", async () => {
    await MessageService.create({
      channelId,
      createdBy: user1.id,
      content: "read me",
    });

    await ChannelReadService.markChannelAllAsRead(user2.id, channelId);

    const counts = await ChannelReadService.getChannelUnreadCounts(user2.id);

    // an absent key would leave a client that merges these unable to tell
    // "nothing unread" from "no news", so a stale badge would stick
    assert.strictEqual(Object.hasOwn(counts, channelId), true);
    assert.strictEqual(counts[channelId], 0);
  });
});
