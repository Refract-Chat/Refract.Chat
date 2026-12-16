import { describe, it, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";

import redisStorage from "../../src/redis/redis";
import { createClusterGauges } from "../../src/services/analyticsGauges";

const person = (id: number, streams: string[]) => ({
  id,
  guid: `user-${id}`,
  username: `person${id}`,
  isMuted: false,
  isDeaf: false,
  streams: streams.map((streamType) => ({ streamType: streamType as any, streamData: {} })),
});

describe("analytics cluster gauges", () => {
  beforeEach(() => redisStorage.connect());
  afterEach(async () => {
    for (const channelId of [9101, 9102]) await redisStorage.channelLive.clearChannelLivekitData(channelId);
  });

  it("counts calls, people and what they share, and Redis' own figures", async () => {
    await redisStorage.channelLive.addUserToChannel(9101, "call-a", person(1, ["audio", "webcam"]));
    await redisStorage.channelLive.addUserToChannel(9101, "call-a", person(2, ["audio", "screen"]));
    await redisStorage.channelLive.addUserToChannel(9102, "call-b", person(3, ["audio"]));
    const read = createClusterGauges();
    const first = await read();
    assert.equal(first.callsActive, 2);
    assert.equal(first.callParticipants, 3);
    assert.equal(first.callCameras, 1);
    assert.equal(first.callScreens, 1);
    assert.ok(first.redisMemoryBytes! > 0);
    assert.ok(first.redisClients! >= 1);
    assert.ok(first.redisKeys! >= 2);
    // a rate needs a reading before it
    assert.equal(first.redisHitRatePercent, null);
    await redisStorage.client.get("analytics-gauges:missing");
    const second = await read();
    assert.ok(second.redisHitRatePercent! >= 0 && second.redisHitRatePercent! <= 100);
  });
});
