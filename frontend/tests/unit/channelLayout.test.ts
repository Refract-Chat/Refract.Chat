import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { api, arrangeServerChannels, SocketEventType, type IChannel, type IChannelCategory } from "@refract-chat/sdk";
import {
  moveChannel,
  placeWithinCategories,
  sameDropTarget,
  stepChannelTarget,
  type ChannelDropTarget,
} from "../../src/lib/channelLayout.ts";
import { channelStore } from "../../src/lib/stores/channelStore.ts";

const channel = (id: number, categoryId: number | null, position: number) => ({ id, categoryId, position });

// loose: 1, 2 · category 10: 3, 4 · category 20: (empty) · category 30: 5
const sections = arrangeServerChannels(
  [channel(1, null, 0), channel(2, null, 1), channel(3, 10, 0), channel(4, 10, 1), channel(5, 30, 0)],
  [
    { id: 10, position: 0 },
    { id: 20, position: 1 },
    { id: 30, position: 2 },
  ],
);
const order = (channels: { id: number; categoryId?: number | null }[] | null) =>
  channels?.map((each) => `${each.id}@${each.categoryId ?? "-"}`) ?? null;

describe("moving channels about the layout", () => {
  it("drops a channel beside another, taking that channel's category", () => {
    assert.deepEqual(order(moveChannel(sections, 1, { beside: 4, after: false })), [
      "2@-",
      "3@10",
      "1@10",
      "4@10",
      "5@30",
    ]);
    assert.deepEqual(order(moveChannel(sections, 5, { beside: 1, after: false })), [
      "5@-",
      "1@-",
      "2@-",
      "3@10",
      "4@10",
    ]);
  });

  it("drops a channel last in a category, an empty one or none", () => {
    assert.deepEqual(order(moveChannel(sections, 3, { into: 20 })), ["1@-", "2@-", "4@10", "3@20", "5@30"]);
    assert.deepEqual(order(moveChannel(sections, 5, { into: null })), ["1@-", "2@-", "5@-", "3@10", "4@10"]);
  });

  it("changes nothing for a drop where the channel already is, on itself, or somewhere unknown", () => {
    assert.equal(moveChannel(sections, 1, { beside: 2, after: false }), null);
    assert.equal(moveChannel(sections, 4, { into: 10 }), null);
    assert.equal(moveChannel(sections, 3, { beside: 3, after: true }), null);
    assert.equal(moveChannel(sections, 99, { into: null }), null);
    assert.equal(moveChannel(sections, 1, { into: 99 }), null);
  });

  it("steps a channel one row, crossing into the category beside its own at either end", () => {
    const step = (id: number, by: -1 | 1) => stepChannelTarget(sections, id, by);
    assert.deepEqual(step(3, 1), { beside: 4, after: true });
    assert.deepEqual(step(4, -1), { beside: 3, after: false });
    // up out of a category: last in the one above
    assert.deepEqual(step(3, -1), { into: null });
    // down out of one: first in the one below, or into it when it is empty
    assert.deepEqual(step(2, 1), { beside: 3, after: false });
    assert.deepEqual(step(4, 1), { into: 20 });
    assert.deepEqual(step(5, -1), { into: 20 });
    // nowhere further at the ends
    assert.equal(step(1, -1), null);
    assert.equal(step(5, 1), null);
  });

  it("numbers positions within each category", () => {
    const placed = placeWithinCategories([
      channel(2, null, 9),
      channel(3, 10, 4),
      channel(1, null, 7),
      channel(4, 10, 0),
    ]);
    assert.deepEqual(
      placed.map(({ id, categoryId, position }) => [id, categoryId, position]),
      [
        [2, null, 0],
        [3, 10, 0],
        [1, null, 1],
        [4, 10, 1],
      ],
    );
  });

  it("tells drop targets apart", () => {
    const targets: ChannelDropTarget[] = [
      { into: null },
      { into: 10 },
      { beside: 1, after: false },
      { beside: 1, after: true },
    ];
    targets.forEach((a, i) => targets.forEach((b, j) => assert.equal(sameDropTarget(a, b), i === j)));
    assert.equal(sameDropTarget(null, null), true);
    assert.equal(sameDropTarget(null, { into: null }), false);
  });
});

const getServerChannels = api.server.getServerChannels;
const updateLayout = api.channel.updateLayout;
const serverChannel = (id: number, serverId: number, position = 0) =>
  ({ id, serverId, categoryId: null, position, name: `channel${id}`, type: "SERVER_TEXT" }) as unknown as IChannel;
const layout = (channels: IChannel[], categories: IChannelCategory[] = []) => ({ channels, categories });
const ids = (serverId: number) => channelStore.get(serverId).channels.map((item) => item.id);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("channel store", () => {
  const events = channelStore.events();
  afterEach(() => {
    api.server.getServerChannels = getServerChannels;
    api.channel.updateLayout = updateLayout;
    channelStore.clear();
  });

  it("shares one read per server, and finds a channel in whichever server holds it", async () => {
    let asked = 0;
    api.server.getServerChannels = (async (serverId: number) => {
      asked++;
      return layout([serverChannel(serverId * 10, serverId)]);
    }) as any;
    const first = channelStore.load(1);
    assert.equal(channelStore.load(1), first);
    await Promise.all([first, channelStore.load(2)]);
    assert.equal(asked, 2);
    assert.equal(channelStore.get(1).loaded, true);
    assert.equal(channelStore.serverOf(20), 2);
    assert.equal(channelStore.channel(10)?.serverId, 1);
  });

  it("follows layout changes for servers it holds, and adds a created channel once", async () => {
    api.server.getServerChannels = (async () => layout([serverChannel(10, 1)])) as any;
    await channelStore.load(1);

    events[SocketEventType.SERVER_CHANNELS_UPDATED]({ serverId: 2, channels: [serverChannel(20, 2)], categories: [] });
    assert.equal(channelStore.has(2), false);

    events[SocketEventType.CHANNEL_CREATED]({ serverId: 1, channel: serverChannel(11, 1, 1) });
    events[SocketEventType.CHANNEL_CREATED]({ serverId: 1, channel: serverChannel(11, 1, 1) });
    assert.deepEqual(ids(1), [10, 11]);

    events[SocketEventType.SERVER_CHANNELS_UPDATED]({ serverId: 1, channels: [serverChannel(11, 1)], categories: [] });
    assert.deepEqual(ids(1), [11]);
    assert.equal(channelStore.channel(10), undefined);
  });

  it("drops a read answered after a newer layout arrived", async () => {
    let answer: (value: unknown) => void = () => {};
    api.server.getServerChannels = (() => new Promise((resolve) => (answer = resolve))) as any;
    const stale = channelStore.load(1);
    events[SocketEventType.SERVER_CHANNELS_UPDATED]({ serverId: 1, channels: [serverChannel(12, 1)], categories: [] });
    answer(layout([serverChannel(10, 1)]));
    await stale;
    assert.deepEqual(ids(1), [12]);
  });

  it("marks a server whose read failed, and says so", async () => {
    api.server.getServerChannels = (async () => {
      throw new Error("offline");
    }) as any;
    await assert.rejects(channelStore.load(1), /offline/);
    assert.equal(channelStore.get(1).failed, true);
    assert.equal(channelStore.get(1).loaded, false);
  });

  it("shows a drag at once, sends the latest placement once the write in flight is answered, then reads back", async () => {
    api.server.getServerChannels = (async () => layout([serverChannel(10, 1, 0), serverChannel(11, 1, 1)])) as any;
    await channelStore.load(1);

    const writes: number[][] = [];
    const answers: (() => void)[] = [];
    api.channel.updateLayout = ((_serverId: number, body: { channels: { id: number }[] }) => {
      writes.push(body.channels.map((item) => item.id));
      return new Promise<void>((resolve) => answers.push(resolve));
    }) as any;
    const failures: unknown[] = [];
    const swapped = [serverChannel(11, 1, 0), serverChannel(10, 1, 1)];
    const saving = channelStore.saveLayout(1, { channels: swapped }, (error) => failures.push(error));
    assert.deepEqual(ids(1), [11, 10]);
    assert.equal(channelStore.isSaving(1), true);

    // an echo of the write in flight does not undo the drag
    events[SocketEventType.SERVER_CHANNELS_UPDATED]({
      serverId: 1,
      channels: [serverChannel(10, 1, 0), serverChannel(11, 1, 1)],
      categories: [],
    });
    assert.deepEqual(ids(1), [11, 10]);

    // dragged again while the first write is away: one more write, with the latest placement
    const again = channelStore.saveLayout(
      1,
      { channels: [serverChannel(10, 1, 0), serverChannel(11, 1, 1)] },
      () => {},
    );
    assert.equal(again, saving);
    api.server.getServerChannels = (async () => layout([serverChannel(10, 1, 0), serverChannel(11, 1, 1)])) as any;
    answers[0]();
    await settle();
    assert.deepEqual(writes, [
      [11, 10],
      [10, 11],
    ]);
    answers[1]();
    await saving;
    assert.equal(channelStore.isSaving(1), false);
    assert.deepEqual(ids(1), [10, 11]);
    assert.deepEqual(failures, []);
  });
});
