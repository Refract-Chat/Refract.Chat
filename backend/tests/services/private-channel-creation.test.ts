import assert from "node:assert/strict";
import { describe, it } from "mocha";
import database from "../../models";
import ChannelService from "../../src/services/channel";
import redis from "../../src/redis/redis";
import { createTestUser } from "../helpers";

describe("private channel creation", () => {
  it("matches the complete member set in one query, including later candidates", async () => {
    const users = await Promise.all(
      ["owner", "first", "second", "third"].map((name) => createTestUser(`lookup-${name}@test.com`)),
    );
    const [owner, first, second, third] = users;
    await ChannelService.createPrivateChannel([owner.id, first.id, second.id]);
    await ChannelService.createPrivateChannel([owner.id, third.id]);
    const direct = await ChannelService.createPrivateChannel([owner.id, second.id]);
    const queries: string[] = [];
    const previousLogging = database.sequelize.options.logging;
    database.sequelize.options.logging = (sql: string) => queries.push(sql);
    try {
      const found = await ChannelService.findPrivateChannelByMembers([second.id, owner.id, owner.id]);
      assert.equal(found?.id, direct.id);
      assert.equal(queries.length, 1, "candidate matching must not query each conversation separately");
    } finally {
      database.sequelize.options.logging = previousLogging;
    }
    assert.equal(await ChannelService.findPrivateChannelByMembers([first.id, third.id]), null);
    assert.equal(await ChannelService.findPrivateChannelByMembers([]), null);
  });

  it("reuses remote conversations but excludes them when only local ownership is requested", async () => {
    const owner = await createTestUser("remote-owner@test.com");
    const friend = await createTestUser("remote-friend@test.com");
    const created = await ChannelService.createPrivateChannel([owner.id, friend.id]);
    const remote = await database.Instance.create({ baseUrl: "remote.example.test" });
    await database.Channel.update({ instanceId: remote.id }, { where: { id: created.id } });

    assert.equal((await ChannelService.findPrivateChannelByMembers([owner.id, friend.id]))?.id, created.id);
    assert.equal(await ChannelService.findPrivateChannelByMembers([owner.id, friend.id], { ours: true }), null);
    assert.equal((await ChannelService.createPrivateChannel([friend.id, owner.id])).id, created.id);
  });

  it("commits all members and read states once when simultaneous callers start the same conversation", async () => {
    const owner = await createTestUser("concurrent-owner@test.com");
    const friend = await createTestUser("concurrent-friend@test.com");
    const [first, second] = await Promise.all([
      ChannelService.createPrivateChannel([owner.id, friend.id, owner.id]),
      ChannelService.createPrivateChannel([friend.id, owner.id]),
    ]);
    assert.equal(first.id, second.id);
    assert.equal(await database.Channel.count(), 1);
    const members = await database.ChannelMember.findAll({ where: { channelId: first.id }, order: [["id", "ASC"]] });
    assert.deepEqual(
      members.map((member) => member.userId).sort((a, b) => a - b),
      [owner.id, friend.id].sort((a, b) => a - b),
    );
    assert.deepEqual(members.map((member) => member.role).sort(), ["ADMIN", "MEMBER"]);
    assert.equal(members.find((member) => member.role === "ADMIN")?.userId, first.createdBy);
    assert.equal(second.createdBy, first.createdBy);
    assert.equal(await database.ChannelRead.count({ where: { channelId: first.id } }), 2);
    for (const user of [owner, friend]) {
      assert.ok(await redis.channelRead.getChannelRead(user.id, first.id), "committed members need cached read state");
    }
  });

  it("rolls back the conversation and earlier members if a later member cannot be persisted", async () => {
    const owner = await createTestUser("rollback-owner@test.com");
    const friend = await createTestUser("rollback-friend@test.com");
    const createMember = database.ChannelMember.create;
    let attempts = 0;
    database.ChannelMember.create = async function (...args: any[]) {
      if (++attempts === 2) throw new Error("simulated member insert failure");
      return createMember.apply(this, args);
    };
    try {
      await assert.rejects(
        ChannelService.createPrivateChannel([owner.id, friend.id]),
        /simulated member insert failure/,
      );
    } finally {
      database.ChannelMember.create = createMember;
    }
    assert.equal(attempts, 2, "the failure must follow a successfully inserted member");
    assert.equal(await database.Channel.count(), 0);
    assert.equal(await database.ChannelMember.count(), 0);
    assert.equal(await database.ChannelRead.count(), 0);
    assert.deepEqual(await redis.channelRead.getAllChannelReadsForUser(owner.id), {});
    // The failed creation must release its distributed lock and allow a clean retry.
    const retried = await ChannelService.createPrivateChannel([owner.id, friend.id]);
    assert.equal(retried.members.length, 2);
  });

  it("requires two distinct people before creating records", async () => {
    const owner = await createTestUser("distinct-owner@test.com");
    await assert.rejects(ChannelService.createPrivateChannel([owner.id, owner.id]), /at least 2 users/);
    assert.equal(await database.Channel.count(), 0);
    assert.equal(await database.ChannelMember.count(), 0);
  });
});
