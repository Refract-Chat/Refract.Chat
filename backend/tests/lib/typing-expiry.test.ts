import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { publicChannelLive, type StoredChannelLive } from "../../src/redis/channelLive";

describe("typing snapshots", () => {
  it("does not resurrect expired typing when another user or the call refreshes the channel", () => {
    const now = Date.now();
    const live = {
      channelId: 1,
      channelGuid: "channel",
      users: [],
      lastUpdated: now,
      typing: [
        { userId: 1, userGuid: "one", username: "one", expiresAt: now - 1 },
        { userId: 2, userGuid: "two", username: "two", expiresAt: now + 6_000 },
        { userId: 3, userGuid: "legacy", username: "legacy" },
      ],
    } as StoredChannelLive;
    assert.deepEqual(
      publicChannelLive(live).typing.map((user) => user.userId),
      [2],
    );
    assert.equal(live.typing.length, 3, "reading the snapshot must not mutate Redis's stored record");
  });
});
