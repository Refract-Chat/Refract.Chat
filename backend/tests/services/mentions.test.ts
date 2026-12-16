import assert from "node:assert/strict";
import { beforeEach, describe, it } from "mocha";
import database from "../../models";
import MentionService from "../../src/services/mention";
import MessageService from "../../src/services/message";
import ChannelService from "../../src/services/channel";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelReadService from "../../src/services/channelRead";
import UserPeerSettingService from "../../src/services/userPeerSetting";
import { createTestUser } from "../helpers";

describe("message mentions", () => {
  let owner: any, peer: any, other: any, outsider: any, server: any, channelId: number;
  beforeEach(async () => {
    owner = await createTestUser("mention-owner@test.com");
    peer = await createTestUser("mention-peer@test.com");
    other = await createTestUser("mention-other@test.com");
    outsider = await createTestUser("mention-outsider@test.com");
    server = (await ServerService.create({ name: "mentions", createdBy: owner.id })).server;
    await ServerMemberService.addMember(server.id, peer.id);
    await ServerMemberService.addMember(server.id, other.id);
    channelId = (await ChannelService.listByServer(server.id))[0].id;
    await ChannelReadService.initializeChannelRead(peer.id, channelId);
    await ChannelReadService.initializeChannelRead(other.id, channelId);
  });
  it("resolves everyone/channel and ignores user IDs outside the server", async () => {
    const expected = [owner.id, peer.id, other.id];
    assert.deepEqual(await MentionService.resolveRecipients(channelId, "@Everyone"), expected);
    assert.deepEqual(await MentionService.resolveRecipients(channelId, "@channel"), expected);
    assert.deepEqual(await MentionService.resolveRecipients(channelId, `<@user:${peer.id}> <@user:${outsider.id}>`), [
      peer.id,
    ]);
  });
  it("resolves roles in the owning server", async () => {
    const assignment = await database.ServerMemberRole.findOne({ where: { serverId: server.id, userId: peer.id } });
    assert.ok(assignment);
    assert.deepEqual(await MentionService.resolveRecipients(channelId, `<@role:${assignment.roleId}>`), [
      peer.id,
      other.id,
    ]);
    assert.deepEqual(await MentionService.resolveRecipients(channelId, "<@role:999999>"), []);
  });
  it("limits private-channel mentions to participants", async () => {
    const dm = await ChannelService.createPrivateChannel([owner.id, peer.id]);
    assert.deepEqual(await MentionService.resolveRecipients(dm.id, "@Everyone @channel"), [owner.id, peer.id]);
    assert.deepEqual(await MentionService.resolveRecipients(dm.id, `<@user:${other.id}> <@role:1>`), []);
  });
  it("persists targeted audiences and keeps both unread queries consistent with mutes", async () => {
    await MessageService.create({ channelId, createdBy: owner.id, content: `<@user:${peer.id}> hello` });
    assert.equal(await ChannelReadService.getUnreadCount(peer.id, channelId), 1);
    assert.equal(await ChannelReadService.getUnreadCount(other.id, channelId), 0);
    assert.equal((await ChannelReadService.getUnreadSummary(other.id)).channels[channelId], 0);
    await UserPeerSettingService.update(peer.id, owner.id, { isMuted: true });
    assert.equal((await ChannelReadService.getUnreadSummary(peer.id)).channels[channelId], 0);
    const ordinary = await MessageService.create({ channelId, createdBy: owner.id, content: "ordinary message" });
    assert.equal(await ChannelReadService.getUnreadCount(other.id, channelId), 1);
    await MessageService.update(ordinary.id, { content: `<@user:${peer.id}> updated` });
    assert.equal(await ChannelReadService.getUnreadCount(other.id, channelId), 0);
  });
  it("counts mentions as a subset of unread, in both badge queries", async () => {
    await MessageService.create({ channelId, createdBy: owner.id, content: "ordinary message" });
    await MessageService.create({ channelId, createdBy: owner.id, content: `<@user:${peer.id}> hello` });
    await MessageService.create({ channelId, createdBy: owner.id, content: "@everyone" });
    assert.deepEqual(await ChannelReadService.getBadgeCounts(peer.id, channelId), { unreadCount: 3, mentionCount: 2 });
    assert.deepEqual(await ChannelReadService.getBadgeCounts(other.id, channelId), { unreadCount: 2, mentionCount: 1 });
    const summary = await ChannelReadService.getUnreadSummary(peer.id);
    assert.equal(summary.channels[channelId], 3);
    assert.equal(summary.mentions.channels[channelId], 2);
    assert.equal(summary.mentions.servers[server.id], 2);
    assert.equal(summary.mentions.privateTotal, 0);
    await ChannelReadService.markChannelAllAsRead(peer.id, channelId);
    assert.deepEqual(await ChannelReadService.getBadgeCounts(peer.id, channelId), { unreadCount: 0, mentionCount: 0 });
    assert.equal((await ChannelReadService.getUnreadSummary(peer.id)).mentions.channels[channelId], 0);
  });
});
