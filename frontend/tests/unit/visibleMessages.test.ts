import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { api, SocketEventType, type IMessage } from "@refract-chat/sdk";
import { findLastMessageBefore } from "../../src/lib/visibleMessages.ts";
import { catchUpWithLatestPage } from "../../src/lib/messageCatchUp.ts";
import { MAX_VISIBLE_MESSAGES, registerMessageViewport } from "../../src/lib/messageWindow.ts";
import { messageStore, NO_MESSAGES } from "../../src/lib/stores/messageStore.ts";
import { unreadStore } from "../../src/lib/stores/unreadStore.ts";

const rows = (tops: number[]) => tops.map((top) => ({ getBoundingClientRect: () => ({ top }) }) as HTMLElement);

describe("visible message read boundaries", () => {
  it("does not mark a message read when no row begins inside the viewport", () => {
    assert.equal(findLastMessageBefore([], 100), null);
    assert.equal(findLastMessageBefore(rows([100, 140]), 100), null);
    assert.equal(findLastMessageBefore(rows([100, 140]), 50), null);
  });

  it("selects the last visible row rather than one beginning at the boundary", () => {
    const messages = rows([-40, 12.5, 99.75, 100, 180]);
    assert.equal(findLastMessageBefore(messages, 100), messages[2]);
    assert.equal(findLastMessageBefore(messages, 99.75), messages[1]);
    assert.equal(findLastMessageBefore(messages, 200), messages[4]);
  });

  it("handles coincident row positions and array-like DOM collections", () => {
    const messages = rows([0, 0, 40]);
    const collection = { 0: messages[0], 1: messages[1], 2: messages[2], length: 3 };
    assert.equal(findLastMessageBefore(collection, 1), messages[1]);
  });

  it("keeps layout reads bounded for a long loaded history", () => {
    let layoutReads = 0;
    const messages = Array.from(
      { length: 8192 },
      (_, index) =>
        ({
          getBoundingClientRect: () => {
            layoutReads++;
            return { top: index * 30 };
          },
        }) as HTMLElement,
    );
    assert.equal(findLastMessageBefore(messages, 150000), messages[4999]);
    assert.ok(layoutReads <= 14, `Reading history needed ${layoutReads} layout measurements`);
  });
});

describe("catching up after the socket was down", () => {
  // message n was sent at n seconds; ids below zero are sends still pending
  const message = (id: number, extra: Partial<IMessage> = {}) =>
    ({
      id,
      channelId: 30,
      createdBy: 2,
      content: `message-${id}`,
      createdAt: Math.abs(id) * 1000,
      ...extra,
    }) as IMessage;
  const ids = (list: IMessage[]) => list.map((item) => item.id);

  it("folds in what was said while away, in order", () => {
    const held = [message(1), message(2)];
    // live payloads can carry ISO times
    const page = [message(4, { createdAt: new Date(4000).toISOString() as any }), message(3), message(2), message(1)];
    const catchUp = catchUpWithLatestPage(held, page, 100)!;
    assert.deepEqual(ids(catchUp.fold(held)), [1, 2, 3, 4]);
    assert.equal(catchUp.deletedIds.size, 0);
  });

  it("takes the page's copy of an unchanged message, but not over a live change made while it was requested", () => {
    const held = [message(1), message(2)];
    const now = [held[0], { ...held[1], content: "edited live" }];
    const page = [message(1, { content: "edited while away" }), message(2, { content: "stale copy" })];
    const folded = catchUpWithLatestPage(held, page, 100)!.fold(now);
    assert.deepEqual(
      folded.map((item) => item.content),
      ["edited while away", "edited live"],
    );
  });

  it("drops what was deleted while away, only within the span the page covers", () => {
    // the server now holds 1, 2, 3, 5 and 6; a page of three is 3, 5 and 6
    const held = [message(1), message(2), message(3), message(4), message(5)];
    const catchUp = catchUpWithLatestPage(held, [message(6), message(5), message(3)], 3)!;
    assert.deepEqual([...catchUp.deletedIds], [4]);
    assert.deepEqual(ids(catchUp.fold(held)), [1, 2, 3, 5, 6]);
  });

  it("keeps a message sharing the page's oldest moment, which its limit may have cut off", () => {
    const held = [message(3), message(30, { createdAt: 3000 }), message(4)];
    const catchUp = catchUpWithLatestPage(held, [message(5), message(4), message(3)], 3)!;
    assert.equal(catchUp.deletedIds.size, 0);
    assert.deepEqual(ids(catchUp.fold(held)), [3, 30, 4, 5]);
  });

  it("treats a short page as the whole channel, so anything held it lacks was deleted", () => {
    const held = [message(1), message(2), message(3)];
    const catchUp = catchUpWithLatestPage(held, [message(3), message(1)], 100)!;
    assert.deepEqual([...catchUp.deletedIds], [2]);
    assert.deepEqual(ids(catchUp.fold(held)), [1, 3]);
  });

  it("keeps sends still pending, swapping one the page already holds for its copy", () => {
    const held = [message(1), message(-5, { createdBy: 1, content: "hi", isPending: true })];
    const later = message(-6, { createdBy: 1, content: "unsent", isPending: true });
    const page = [message(5, { createdBy: 1, content: "hi" }), message(1)];
    assert.deepEqual(ids(catchUpWithLatestPage(held, page, 100)!.fold([...held, later])), [1, 5, -6]);
  });

  it("does not bring back a message deleted live while the page was requested", () => {
    const held = [message(1), message(2)];
    assert.deepEqual(ids(catchUpWithLatestPage(held, [message(2), message(1)], 100)!.fold([held[0]])), [1]);
  });

  it("asks for a fresh load when more was missed than one page holds", () => {
    const page = [message(9), message(8)];
    assert.equal(catchUpWithLatestPage([message(1), message(2)], page, 2), null);
    // nothing of the server's held, only a pending send: no telling where the page sits
    assert.equal(catchUpWithLatestPage([message(-1, { isPending: true })], page, 2), null);
    assert.equal(catchUpWithLatestPage([], page, 2), null);
    // a page that reaches back to the newest message held is enough
    assert.deepEqual(
      ids(catchUpWithLatestPage([message(1), message(8)], page, 2)!.fold([message(1), message(8)])),
      [1, 8, 9],
    );
  });
});

describe("each channel's messages", () => {
  const sent = (id: number, channelId = 10, fields: Partial<IMessage> = {}): IMessage => ({
    id,
    guid: `message-${id}`,
    channelId,
    createdBy: 2,
    content: `message ${id}`,
    createdAt: 1_000 + id,
    updatedAt: 1_000 + id,
    ...fields,
  });
  const ids = (channelId = 10) => messageStore.get(channelId).items.map((item) => item.id);
  const events = messageStore.events({ userId: 1 });
  const fire = (event: string, payload: unknown) =>
    (events as Record<string, (payload: unknown) => void>)[event](payload);
  const saved = {
    getChannelMessages: api.message.getChannelMessages,
    getReadState: api.read.getReadState,
    getChannelPins: api.message.getChannelPins,
    getChannelLiveData: api.live.getChannelLiveData,
  };
  // holds are the views', and outlive clear(): each test lets go of its own
  const releases: (() => void)[] = [];
  const hold = (channelId = 10) => {
    const release = messageStore.hold(channelId);
    releases.push(release);
    return release;
  };
  let pages: Record<number, IMessage[]> = {};
  let deferred: (() => void) | null = null;
  let defer = false;

  beforeEach(() => {
    pages = { 10: [sent(1), sent(2)] };
    defer = false;
    api.message.getChannelMessages = (async (channelId: number) => {
      if (defer) await new Promise<void>((resolve) => (deferred = resolve));
      return { items: pages[channelId] ?? [] };
    }) as any;
    api.read.getReadState = (async () => ({ channelRead: null })) as any;
    api.message.getChannelPins = (async () => ({ pins: [] })) as any;
    api.live.getChannelLiveData = (async () => ({ channels: [] })) as any;
  });
  afterEach(() => {
    Object.assign(api.message, {
      getChannelMessages: saved.getChannelMessages,
      getChannelPins: saved.getChannelPins,
    });
    api.read.getReadState = saved.getReadState;
    api.live.getChannelLiveData = saved.getChannelLiveData;
    releases.splice(0).forEach((release) => release());
    messageStore.clear();
    unreadStore.clear();
  });

  const shown = async (channelId = 10) => {
    const release = hold(channelId);
    await messageStore.open(channelId);
    return release;
  };

  it("opens only the latest 100 messages, requesting read state and history together", async () => {
    const requested: unknown[] = [];
    let resolveRead!: (value: unknown) => void;
    api.read.getReadState = (() => new Promise((resolve) => (resolveRead = resolve))) as any;
    const latest = Array.from({ length: 100 }, (_, index) => sent(101 + index));
    api.message.getChannelMessages = (async (_channelId: number, params: unknown) => {
      requested.push(params);
      return { items: latest };
    }) as any;
    hold();
    const opening = messageStore.open(10);
    assert.deepEqual(requested, [{ limit: 100 }], "history must start before read state returns");
    resolveRead({ channelRead: { lastReadAt: new Date(1050).toISOString(), unreadCount: 150 } });
    await opening;
    assert.deepEqual(requested, [{ limit: 100 }], "an older unread marker must not fetch older pages");
    assert.deepEqual(
      ids(),
      latest.map((message) => message.id),
    );
    assert.equal(messageStore.get(10).initialScrollTargetMessageId, null);
    assert.equal(messageStore.get(10).contextWindow, false);
    assert.equal(messageStore.get(10).hasMoreOlder, true);
  });

  it("keeps the read marker when it is already in the latest page", async () => {
    api.read.getReadState = (async () => ({
      channelRead: { lastReadAt: new Date(1001).toISOString(), unreadCount: 1 },
    })) as any;
    pages[10] = [sent(2), sent(1)];
    await shown();
    assert.equal(messageStore.get(10).initialScrollTargetMessageId, 1);
  });

  it("lists a new message once, in place of our own still pending, and keeps them in order", async () => {
    await shown();
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(3) });
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(3) });
    assert.deepEqual(ids(), [1, 2, 3]);

    messageStore.changeItems(10, (items) => [...items, sent(-1, 10, { createdBy: 1, content: "hi", isPending: true })]);
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(4, 10, { createdBy: 1, content: "hi" }) });
    assert.deepEqual(ids(), [1, 2, 3, 4]);
  });

  it("holds back new messages while someone reads history, and says there are newer ones", async () => {
    await shown();
    const reader = registerMessageViewport(10, "secondary");
    reader.setFollowing(false);
    // still within the window, so the list may grow without anyone losing their place
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(3) });
    assert.deepEqual(ids(), [1, 2, 3]);
    messageStore.changeItems(10, (items) => [
      ...items,
      ...Array.from({ length: MAX_VISIBLE_MESSAGES }, (_, index) => sent(100 + index)),
    ]);
    const before = ids();
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(9_999) });
    assert.deepEqual(ids(), before);
    assert.equal(messageStore.get(10).hasMoreNewer, true);
    assert.equal(messageStore.get(10).contextWindow, true);
    reader.dispose();
  });

  it("drops a snapshot nobody shows once its channel moves on, and a window of older history on leaving it", async () => {
    const release = await shown();
    release();
    assert.deepEqual(ids(), [1, 2], "kept for going back");
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(3) });
    assert.equal(messageStore.get(10), NO_MESSAGES);

    const again = await shown();
    messageStore.patch(10, { contextWindow: true });
    again();
    assert.equal(messageStore.get(10), NO_MESSAGES);
  });

  it("takes a deleted message out with its pin, and rewrites a banned author's messages in place", async () => {
    await shown();
    messageStore.patch(10, { pinnedIds: [2], pins: [{ messageId: 2 } as any] });
    fire(SocketEventType.CHANNEL_MESSAGE_DELETED, { messageId: 2, channelId: 10 });
    assert.deepEqual(ids(), [1]);
    assert.deepEqual(messageStore.get(10).pinnedIds, []);

    fire(SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED, {
      channelId: 10,
      authorId: 2,
      since: null,
      hiddenReason: "ban",
    });
    assert.equal(messageStore.get(10).items[0].hiddenReason, "ban");
  });

  it("ignores the echo of our own reaction while it settles, and counts anyone else's", async () => {
    await shown();
    const reaction = { channelId: 10, messageId: 1, emojiKey: "👍", emoji: "👍" };
    const pending = { me: true, foreignVersion: 0, done: Promise.resolve() };
    messageStore.reactionMutations.set("10:1:👍", pending);
    fire(SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED, { ...reaction, userId: 1 });
    assert.equal(messageStore.get(10).items[0].reactions, undefined);
    fire(SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED, { ...reaction, userId: 3, user: { username: "carol" } });
    assert.equal(pending.foreignVersion, 1);
    assert.deepEqual(
      messageStore.get(10).items[0].reactions?.map((entry) => [entry.count, entry.me]),
      [[1, false]],
    );
  });

  it("joins a window of older history up with the latest once it is read to the end", async () => {
    await shown();
    messageStore.patch(10, { contextWindow: true, hasMoreNewer: true });
    fire(SocketEventType.CHANNEL_READ_STATE_UPDATED, {
      channelId: 10,
      lastReadAt: "2026-10-10T00:00:00.000Z",
      unreadCount: 2,
    });
    assert.equal(messageStore.get(10).contextWindow, true);
    fire(SocketEventType.CHANNEL_READ_STATE_UPDATED, {
      channelId: 10,
      lastReadAt: "2026-10-10T00:00:01.000Z",
      unreadCount: 0,
    });
    assert.equal(messageStore.get(10).contextWindow, false);
    assert.equal(messageStore.get(10).hasMoreNewer, false);
  });

  it("keeps what changed while its history was on the way", async () => {
    defer = true;
    pages[10] = [sent(1), sent(2), sent(3)];
    hold();
    const opening = messageStore.open(10);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(messageStore.get(10).loading, true);
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(4) });
    fire(SocketEventType.CHANNEL_MESSAGE_UPDATED, { messageId: 2, content: "edited" });
    fire(SocketEventType.CHANNEL_MESSAGE_DELETED, { messageId: 3, channelId: 10 });
    deferred?.();
    await opening;
    assert.deepEqual(ids(), [1, 2, 4]);
    assert.equal(messageStore.get(10).items[1].content, "edited");
    assert.equal(messageStore.get(10).loading, false);
  });

  it("keeps live messages for a window's next page, changed as they change, handed over once", async () => {
    await shown();
    // a window of older history whose next page is out (lib/messageActions' loadNewer)
    messageStore.patch(10, { contextWindow: true, hasMoreNewer: true, loadingNewer: true });
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(7) });
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(8) });
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(9) });
    fire(SocketEventType.CHANNEL_MESSAGE_UPDATED, { messageId: 8, content: "edited while waiting" });
    fire(SocketEventType.CHANNEL_MESSAGE_DELETED, { messageId: 9, channelId: 10 });
    // not shown: the window is detached from the latest
    assert.deepEqual(ids(), [1, 2]);

    const arrived = messageStore.takeArrivedWhileLoadingNewer(10);
    assert.deepEqual(
      arrived.map((message) => message.id),
      [7, 8],
    );
    assert.equal(arrived[1].content, "edited while waiting");
    assert.deepEqual(messageStore.takeArrivedWhileLoadingNewer(10), [], "handed over once");
  });

  it("keeps nothing for a window's next page when none is out, or once the channel is dropped", async () => {
    await shown();
    messageStore.patch(10, { contextWindow: true, hasMoreNewer: true });
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(7) });
    assert.deepEqual(messageStore.takeArrivedWhileLoadingNewer(10), []);

    messageStore.patch(10, { loadingNewer: true });
    fire(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent(8) });
    messageStore.drop(10);
    assert.deepEqual(messageStore.takeArrivedWhileLoadingNewer(10), []);
  });

  it("drops an answer to a request sent before a sign-out", async () => {
    defer = true;
    hold();
    const opening = messageStore.open(10);
    await new Promise((resolve) => setImmediate(resolve));
    messageStore.clear();
    deferred?.();
    await opening;
    assert.equal(messageStore.get(10), NO_MESSAGES);
  });

  it("opens a channel dropped while its load was out afresh, rather than handing back that load", async () => {
    defer = true;
    hold();
    const first = messageStore.open(10);
    await new Promise((resolve) => setImmediate(resolve));
    const answerFirst = deferred;
    messageStore.drop(10);
    defer = false;
    await messageStore.open(10);
    assert.deepEqual(ids(), [1, 2]);
    answerFirst?.();
    await first;
    assert.deepEqual(ids(), [1, 2]);
    assert.equal(messageStore.get(10).loading, false);
  });

  it("moves a channel's epoch on when its history is read afresh or dropped, not when it reopens", async () => {
    await shown();
    const before = messageStore.epoch(10);
    await messageStore.reload(10);
    const reloaded = messageStore.epoch(10);
    assert.notEqual(reloaded, before);
    // a page of older history asked for now still lands
    await messageStore.open(10);
    assert.equal(messageStore.epoch(10), reloaded);
    messageStore.drop(10);
    assert.notEqual(messageStore.epoch(10), reloaded);
  });
});
