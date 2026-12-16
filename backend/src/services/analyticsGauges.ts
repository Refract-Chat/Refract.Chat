import storage from "../redis/redis";
import type { AnalyticsSampleInput } from "./analytics";

/** `INFO`'s `name:value` lines, as numbers where they are */
function parseInfo(text: string): Record<string, number> {
  const values: Record<string, number> = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) values[line.slice(0, at)] = Number(line.slice(at + 1));
  }
  return values;
}

/**
 * What the instance's shared services look like each minute: the calls the
 * voice server reports (as synced into Redis every few seconds, so this costs
 * the voice server nothing), and the Redis server itself. Every process sees
 * the same figures; the dashboard averages them rather than adding them up.
 */
export function createClusterGauges(): () => Promise<Partial<AnalyticsSampleInput>> {
  // INFO's hit and miss counters run from Redis' start; the rate is over the interval since the last reading
  let previous: { hits: number; misses: number } | null = null;

  return async () => {
    const [calls, info, keys] = await Promise.all([
      storage.channelLive.listOccupiedChannels(),
      storage.client.info(),
      storage.client.dbSize(),
    ]);
    const people = calls.flatMap((call) => call.users ?? []);
    const has = (streamType: string) =>
      people.filter((user) => (user.streams ?? []).some((stream) => stream.streamType === streamType)).length;

    const redis = parseInfo(info);
    const counters = { hits: redis.keyspace_hits, misses: redis.keyspace_misses };
    let hitRate: number | null = null;
    if (previous && Number.isFinite(counters.hits) && Number.isFinite(counters.misses)) {
      const hits = counters.hits - previous.hits;
      const lookups = hits + counters.misses - previous.misses;
      // a restarted Redis counts from zero again: no rate for that interval
      if (hits >= 0 && lookups > 0) hitRate = (hits / lookups) * 100;
    }
    previous = counters;

    const finite = (value: number) => (Number.isFinite(value) ? value : null);
    return {
      callsActive: calls.length,
      callParticipants: people.length,
      callCameras: has("webcam"),
      callScreens: has("screen"),
      redisMemoryBytes: finite(redis.used_memory),
      redisClients: finite(redis.connected_clients),
      redisOpsPerSec: finite(redis.instantaneous_ops_per_sec),
      redisHitRatePercent: hitRate,
      redisKeys: finite(keys),
    };
  };
}
