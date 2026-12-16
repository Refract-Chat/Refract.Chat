import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { MAX_LAST_MESSAGE_PREVIEW } from "@refract-chat/sdk";
import database from "../../models";
import ChannelService from "../../src/services/channel";
import { createTestUser } from "../helpers";

describe("private channel member hydration", () => {
  it("loads all conversation members in one query without leaking unrelated members", async () => {
    const owner = await createTestUser("batch-owner@test.com");
    const first = await createTestUser("batch-first@test.com");
    const second = await createTestUser("batch-second@test.com");
    const direct = await ChannelService.createPrivateChannel([owner.id, first.id]);
    const group = await ChannelService.createPrivateChannel([owner.id, first.id, second.id]);
    await ChannelService.createPrivateChannel([first.id, second.id]);

    const queries: string[] = [];
    const previousLogging = database.sequelize.options.logging;
    database.sequelize.options.logging = (sql: string) => queries.push(sql);
    try {
      const channels = await ChannelService.listPrivateChannelsForUser(owner.id);
      assert.equal(channels.length, 2);
      assert.deepEqual(
        channels
          .find((channel) => channel.id === direct.id)
          ?.members.map((member) => member.userId)
          .sort(),
        [owner.id, first.id].sort(),
      );
      const groupMembers = channels.find((channel) => channel.id === group.id)!.members;
      assert.deepEqual(groupMembers.map((member) => member.userId).sort(), [owner.id, first.id, second.id].sort());
      assert.ok(groupMembers.every((member) => member.user?.username && !("password" in member.user)));
      const memberQueries = queries.filter((sql) => /FROM [`"]ChannelMembers[`"] AS [`"]ChannelMember[`"]/.test(sql));
      assert.equal(memberQueries.length, 1, "member loading should use one query for the entire list");
    } finally {
      database.sequelize.options.logging = previousLogging;
    }
  });

  it("previews each conversation's last message, shortened, ignoring hidden ones", async () => {
    const owner = await createTestUser("preview-owner@test.com");
    const friend = await createTestUser("preview-friend@test.com");
    const other = await createTestUser("preview-other@test.com");
    const chat = await ChannelService.createPrivateChannel([owner.id, friend.id]);
    const files = await ChannelService.createPrivateChannel([owner.id, other.id]);
    const say = (channelId: number, createdBy: number, content: string, hiddenReason: string | null = null) =>
      database.Message.create({ guid: `preview-${Math.random()}`, channelId, createdBy, content, hiddenReason });
    await say(chat.id, owner.id, "first");
    await say(chat.id, friend.id, "x".repeat(MAX_LAST_MESSAGE_PREVIEW + 50));
    await say(chat.id, friend.id, "a banned person's words", "ban");
    const picture = await database.Media.create({
      guid: `media-preview-${Math.random()}`,
      createdBy: owner.id,
      mediaType: "message_attachment",
      mediaSize: 1,
      fileName: "a.png",
      extension: "png",
      storageUrl: "/nowhere",
      status: "linked",
    });
    const withFile = await say(files.id, owner.id, "");
    // created directly: association adds validate before Sequelize fills the join row's timestamps
    await database.MessageMedia.create({ messageId: withFile.id, mediaId: picture.id });

    const channels = await ChannelService.listPrivateChannelsForUser(owner.id);
    const preview = (channelId: number) => channels.find((channel) => channel.id === channelId)?.lastMessage;
    assert.equal(preview(chat.id)?.createdBy, friend.id);
    assert.equal(preview(chat.id)?.content, "x".repeat(MAX_LAST_MESSAGE_PREVIEW));
    assert.equal(preview(chat.id)?.hasMedia, false);
    assert.deepEqual(
      [preview(files.id)?.content, preview(files.id)?.hasMedia, preview(files.id)?.createdBy],
      ["", true, owner.id],
    );
  });

  it("says when each conversation was last talked in, ignoring hidden messages", async () => {
    const owner = await createTestUser("recent-owner@test.com");
    const first = await createTestUser("recent-first@test.com");
    const second = await createTestUser("recent-second@test.com");
    const quiet = await ChannelService.createPrivateChannel([owner.id, first.id]);
    const busy = await ChannelService.createPrivateChannel([owner.id, second.id]);
    const said = (channelId: number, at: string, hiddenReason: string | null = null) =>
      database.Message.create({
        guid: `message-${channelId}-${at}`,
        channelId,
        createdBy: owner.id,
        content: "hello",
        createdAt: new Date(at),
        hiddenReason,
      });
    await said(busy.id, "2026-01-01T10:00:00.000Z");
    await said(busy.id, "2026-01-02T10:00:00.000Z");
    await said(busy.id, "2026-01-03T10:00:00.000Z", "ban");

    const channels = await ChannelService.listPrivateChannelsForUser(owner.id);
    const lastMessageAt = (channelId: number) => channels.find((channel) => channel.id === channelId)?.lastMessageAt;
    assert.equal(lastMessageAt(busy.id), "2026-01-02T10:00:00.000Z");
    assert.equal(lastMessageAt(quiet.id), null);
  });

  it("returns an empty list for a user without conversations", async () => {
    const user = await createTestUser("batch-empty@test.com");
    assert.deepEqual(await ChannelService.listPrivateChannelsForUser(user.id), []);
  });
});
