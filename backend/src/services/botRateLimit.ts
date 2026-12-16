import storage from "../redis/redis";

export const BOT_RATE_LIMITS = {
  read: { max: 120, serverMax: 1200, seconds: 60 },
  write: { max: 60, serverMax: 600, seconds: 60 },
  upload: { max: 10, serverMax: 100, seconds: 60 },
  voice: { max: 30, serverMax: 300, seconds: 60 },
  connect: { max: 30, serverMax: 300, seconds: 60 },
  packet: { max: 120, serverMax: 1200, seconds: 60 },
  "manage-read": { max: 120, serverMax: 1200, seconds: 60 },
  "manage-write": { max: 60, serverMax: 600, seconds: 60 },
  "manage-create": { max: 20, serverMax: 100, seconds: 3600 },
  "manage-rotate": { max: 60, serverMax: 500, seconds: 3600 },
} as const;
export type BotRateBucket = keyof typeof BOT_RATE_LIMITS;

// Both counters are checked and consumed atomically across API workers. Rejected
// requests cannot prolong a window or exhaust the other callers' server budget.
const CONSUME = `
local wait = 0
for i, key in ipairs(KEYS) do
  local count = tonumber(redis.call('GET', key) or '0')
  if count >= tonumber(ARGV[i]) then
    wait = math.max(wait, redis.call('TTL', key), 1)
  end
end
if wait > 0 then return wait end
for _, key in ipairs(KEYS) do
  if redis.call('INCR', key) == 1 then redis.call('EXPIRE', key, ARGV[3]) end
end
return 0
`;

export default class BotRateLimitService {
  /** Stable user IDs keep rotation and reconnections from resetting limits. */
  static async consume(userId: number, serverId: number, bucket: BotRateBucket): Promise<number> {
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(serverId) || serverId <= 0)
      throw new Error("Invalid bot rate limit identity");
    // Do not queue unbounded commands while Redis is disconnected.
    if (!storage.client.isReady) throw new Error("Bot rate limiting unavailable");
    const limit = BOT_RATE_LIMITS[bucket];
    // The hash tag keeps both keys in one slot on Redis Cluster.
    const prefix = `bot-rate:{${serverId}}:${bucket}`;
    const result = await storage.client.eval(CONSUME, {
      keys: [`${prefix}:user:${userId}`, `${prefix}:server`],
      arguments: [String(limit.max), String(limit.serverMax), String(limit.seconds)],
    });
    if (typeof result !== "number" || result < 0) throw new Error("Invalid bot rate limit result");
    return result;
  }
}
