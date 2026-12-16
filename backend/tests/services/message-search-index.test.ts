import assert from "node:assert/strict";

import database from "../../models";
import searchService from "../../src/lib/search";
import MessageSearchIndexService from "../../src/services/messageSearchIndex";
import MessageService from "../../src/services/message";
import ChannelService from "../../src/services/channel";
import ServerService from "../../src/services/server";
import { createTestUser } from "../helpers";

/** ids the index would return for a query, across the given channel */
const indexed = async (channelId: number, query: string) =>
  (
    await searchService.engine.search({
      query,
      filter: { channels: [{ channelId }] },
      limit: 50,
      offset: 0,
      sort: "newest",
    })
  ).hits.map((hit) => hit.id);

describe("message search index upkeep", () => {
  let channelId: number;
  let userId: number;

  beforeEach(async () => {
    const user = await createTestUser("search-index@test.com");
    const peer = await createTestUser("search-index-peer@test.com");
    userId = user.id;
    channelId = (await ChannelService.createPrivateChannel([user.id, peer.id])).id;
  });

  const post = async (content: string) => (await MessageService.create({ channelId, createdBy: userId, content })).id;

  it("rebuilds a wiped index from the database", async () => {
    const ids = [await post("alpha one"), await post("alpha two")];
    await searchService.idle();
    await searchService.engine.reset();
    assert.deepStrictEqual(await indexed(channelId, "alpha"), []);

    // no watermark and no build marker: reconcile starts over
    await MessageSearchIndexService.reconcile();
    assert.deepStrictEqual((await indexed(channelId, "alpha")).sort(), ids.sort());
  });

  it("picks up edits a live write missed", async () => {
    const id = await post("before edit");
    await MessageSearchIndexService.rebuild();

    // changed straight in the database, as if the index had been down at the time
    await database.Message.update({ content: "after edit" }, { where: { id } });
    await MessageSearchIndexService.reconcile();

    assert.deepStrictEqual(await indexed(channelId, "after"), [id]);
    assert.deepStrictEqual(await indexed(channelId, "before"), []);
  });

  it("prunes messages deleted behind the index's back", async () => {
    const kept = await post("prune keep");
    const gone = await post("prune gone");
    await MessageSearchIndexService.rebuild();
    await database.Message.destroy({ where: { id: gone } });

    await MessageSearchIndexService.reconcile({ prune: true });
    assert.deepStrictEqual(await indexed(channelId, "prune"), [kept]);
  });

  it("drops a deleted channel's messages", async () => {
    await post("channel bound");
    await searchService.idle();
    MessageSearchIndexService.removeChannel(channelId);
    await searchService.idle();
    assert.deepStrictEqual(await indexed(channelId, "channel"), []);
  });

  it("indexes and rebuilds authorless server events without attributing them to a user", async () => {
    const server = await ServerService.create({ name: "Search welcomes", createdBy: userId });
    const welcomeChannelId = server.channels.text.id;
    const event = await MessageService.createServerEvent({
      channelId: welcomeChannelId,
      systemType: "member_joined",
      content: `Welcome <@user:${userId}> to the server!`,
    });
    await searchService.idle();
    assert.deepEqual(await indexed(welcomeChannelId, "Welcome"), [event.id]);
    const byUser = await searchService.engine.search({
      query: "Welcome",
      filter: { channels: [{ channelId: welcomeChannelId }], authorId: userId },
      limit: 50,
      offset: 0,
      sort: "newest",
    });
    assert.deepEqual(byUser.hits, []);
    await MessageSearchIndexService.rebuild();
    assert.deepEqual(await indexed(welcomeChannelId, "Welcome"), [event.id]);
  });
});
