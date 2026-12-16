import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { api, ChannelType, type IChannel } from "@refract-chat/sdk";
import { conversationActions } from "../../src/lib/conversationActions.ts";
import { conversationStore } from "../../src/lib/stores/conversationStore.ts";
import { selectionStore } from "../../src/lib/stores/selectionStore.ts";
import { userStore } from "../../src/lib/stores/userStore.ts";

const createPrivateChannel = api.channel.createPrivateChannel;
const person = (id: number) => ({ id, guid: `user-${id}` });
const showPrivateChannel = api.channel.showPrivateChannel;
const dm = (id: number, peerId: number, hiddenAt: string | null = null): IChannel =>
  ({
    id,
    serverId: null,
    type: ChannelType.PRIVATE,
    hiddenAt,
    members: [1, peerId].map((userId) => ({
      userId,
      user: { id: userId, guid: `user-${userId}`, username: "same-name" },
    })),
  }) as IChannel;

beforeEach(() => {
  conversationStore.clear();
  conversationStore.events({ userId: 1 });
  selectionStore.setServer(4);
  selectionStore.setChannel(40);
  api.channel.createPrivateChannel = async () => {
    throw new Error("unexpected conversation creation");
  };
});

afterEach(() => {
  api.channel.createPrivateChannel = createPrivateChannel;
  api.channel.showPrivateChannel = showPrivateChannel;
  conversationStore.clear();
  selectionStore.clear();
  userStore.clear();
});

test("opening a cached local DM leaves the selected server and distinguishes users with the same name", async () => {
  conversationStore.add(dm(20, 2));
  conversationStore.add(dm(30, 3));
  assert.equal(await conversationActions.createPrivateChannel([person(3)]), 30);
  assert.deepEqual(selectionStore.get(), { serverId: null, channelId: 30 });
});

test("opening a friend prefers their visible DM over an older hidden duplicate", async () => {
  conversationStore.add(dm(20, 2, "2026-01-01T00:00:00.000Z"));
  conversationStore.add(dm(21, 2));
  api.channel.showPrivateChannel = async () => {
    throw new Error("should use the visible conversation");
  };
  assert.equal(await conversationActions.createPrivateChannel([person(2)]), 21);
  assert.equal(selectionStore.channelId(), 21);
});

test("a hidden DM opens only after restoring it, and failures preserve the current conversation", async () => {
  const hiddenAt = "2026-01-01T00:00:00.000Z";
  conversationStore.add(dm(20, 2, hiddenAt));
  let rejectShow!: (error: Error) => void;
  api.channel.showPrivateChannel = () =>
    new Promise((_, reject) => {
      rejectShow = reject;
    });
  const opening = conversationActions.createPrivateChannel([person(2)]);
  assert.deepEqual(selectionStore.get(), { serverId: 4, channelId: 40 });
  rejectShow(new Error("restore unavailable"));
  await assert.rejects(opening, /restore unavailable/);
  assert.deepEqual(selectionStore.get(), { serverId: 4, channelId: 40 });
  assert.equal(conversationStore.get(20)?.hiddenAt, hiddenAt);

  api.channel.showPrivateChannel = async () => ({ hiddenAt: null, clearedAt: null });
  assert.equal(await conversationActions.createPrivateChannel([person(2)]), 20);
  assert.deepEqual(selectionStore.get(), { serverId: null, channelId: 20 });
  assert.equal(conversationStore.get(20)?.hiddenAt, null);
});

test("an incomplete cached membership is refreshed by the server's existing DM response", async () => {
  conversationStore.add({ ...dm(20, 2), members: [] });
  const requests: string[][] = [];
  api.channel.createPrivateChannel = async ({ userGuids }) => {
    requests.push(userGuids);
    return { channel: dm(20, 2) };
  };
  assert.equal(await conversationActions.createPrivateChannel([person(2)]), 20);
  assert.deepEqual(requests, [["user-2"]]);
  assert.deepEqual(
    conversationStore.get(20)?.members?.map((member) => member.userId),
    [1, 2],
  );
  assert.deepEqual(selectionStore.get(), { serverId: null, channelId: 20 });
});
