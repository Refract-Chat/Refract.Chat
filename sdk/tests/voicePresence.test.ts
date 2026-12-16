import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  applyLiveUpdate,
  applyRoomStarted,
  isStreaming,
  serverLiveChannelIds,
  serverVoiceUsers,
  usersInChannels,
  type LiveChannels,
} from "../src/voicePresence";

const user = (id: number, streams: string[] = []) =>
  ({
    id,
    guid: `guid-${id}`,
    username: `user${id}`,
    isMuted: false,
    isDeaf: false,
    streams: streams.map((streamType) => ({ streamType, streamData: {} })),
  }) as any;

describe("voice presence", () => {
  it("keeps newer mute and deafen indicators when an older snapshot arrives late", () => {
    const muted = { ...user(1), isMuted: true, isDeaf: true };
    const current: LiveChannels = { 5: { channelId: 5, lastUpdated: 200, users: [muted] } };
    const delayed = applyLiveUpdate(current, 5, { channelId: 5, lastUpdated: 100, users: [user(1)] });
    assert.equal(delayed, current);
    assert.equal(delayed[5]?.users?.[0].isMuted, true);
    assert.equal(delayed[5]?.users?.[0].isDeaf, true);
    const resumed = applyLiveUpdate(delayed, 5, { channelId: 5, lastUpdated: 300, users: [user(1)] });
    assert.equal(resumed[5]?.users?.[0].isMuted, false);
    assert.equal(resumed[5]?.users?.[0].isDeaf, false);
  });

  it("accepts partial legacy updates and snapshots sharing the same millisecond", () => {
    const current: LiveChannels = { 5: { channelId: 5, lastUpdated: 200, users: [user(1)] } };
    const updatedUser = { ...user(1), isDeaf: true };
    for (const lastUpdated of [200, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      const updated = applyLiveUpdate(current, 5, { users: [updatedUser], lastUpdated });
      assert.equal(updated[5]?.users?.[0].isDeaf, true);
      assert.equal(updated[5]?.channelId, 5);
    }
    const legacy: LiveChannels = { 5: { channelId: 5, users: [user(1)] } };
    assert.equal(applyLiveUpdate(legacy, 5, { lastUpdated: 100, users: [updatedUser] })[5]?.users?.[0].isDeaf, true);
  });

  it("keeps everyone else in the call when the record for a leave is missing", () => {
    const before: LiveChannels = { 5: { channelId: 5, users: [user(1), user(2), user(3), user(4)] } };
    // the server lost the record (it expired under a long call) and reported null
    const after = applyLiveUpdate(before, 5, null, 1);
    assert.deepEqual(
      after[5]?.users?.map((each) => each.id),
      [2, 3, 4],
    );
    // a record that did come through is taken as it is
    const reported = applyLiveUpdate(before, 5, { channelId: 5, users: [user(2)] }, 1);
    assert.deepEqual(
      reported[5]?.users?.map((each) => each.id),
      [2],
    );
    assert.notEqual(after, before);
    assert.equal(before[5]?.users?.length, 4);
  });

  it("does not wipe people reported before the room-started event arrived", () => {
    const joinedFirst: LiveChannels = { 9: { channelId: 9, users: [user(1)] } };
    assert.deepEqual(
      applyRoomStarted(joinedFirst, 9)[9]?.users?.map((each) => each.id),
      [1],
    );
    assert.deepEqual(applyRoomStarted({}, 9)[9]?.users, []);
  });

  it("lists everyone in a server's calls once, from records that name the server or known channels", () => {
    const channels: LiveChannels = {
      1: { channelId: 1, serverId: 10, users: [user(1), user(2)] },
      2: { channelId: 2, serverId: 10, users: [user(2), user(3)] },
      3: { channelId: 3, serverId: 11, users: [user(4)] },
      // an older record without its server, in a channel of the open server
      4: { channelId: 4, users: [user(5)] },
      // a text channel with typing only
      5: { channelId: 5, serverId: 10, users: [] },
    };
    assert.deepEqual(serverLiveChannelIds(channels, 10).sort(), [1, 2]);
    assert.deepEqual(
      serverVoiceUsers(channels, 10).map((each) => each.id),
      [1, 2, 3],
    );
    assert.deepEqual(
      serverVoiceUsers(channels, 10, [4, 5])
        .map((each) => each.id)
        .sort(),
      [1, 2, 3, 5],
    );
    assert.deepEqual(serverVoiceUsers(channels, 12), []);
    assert.deepEqual(
      usersInChannels(channels, [3, 99]).map((each) => each.id),
      [4],
    );
  });

  it("knows when someone is streaming", () => {
    assert.equal(isStreaming(user(1, ["audio", "screen"])), true);
    assert.equal(isStreaming(user(1, ["audio", "webcam"])), false);
  });
});
