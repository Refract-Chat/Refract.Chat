import type { RequestHandler } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import type { IInstanceRateLimitSettings } from "@refract-chat/sdk";

import InstanceSettingsService from "../services/instanceSettings";
import storage from "../redis/redis";
import { ApplicationError } from "../lib/applicationError";
import { sendError } from "../lib/responseHelper";

export type ChatRateBucket = "messages" | "messageActions" | "media";

const SETTINGS: Record<ChatRateBucket, keyof IInstanceRateLimitSettings> = {
  messages: "messagesPerMinute",
  messageActions: "messageActionsPerMinute",
  media: "mediaRequestsPerMinute",
};

// A single Redis operation keeps the allowance shared and atomic across workers.
// Rejections do not extend the window or count against a subsequently raised limit.
const CONSUME = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
local ttl = redis.call('TTL', KEYS[1])
if count >= tonumber(ARGV[1]) then return { count, math.max(ttl, 1), 0 } end
count = redis.call('INCR', KEYS[1])
if count == 1 or ttl < 0 then
  redis.call('EXPIRE', KEYS[1], 60)
  ttl = 60
end
return { count, math.max(ttl, 1), 1 }
`;

/** Only chat traffic uses these administrator-configured budgets. */
export function ensureChatRateLimit(bucket: ChatRateBucket): RequestHandler {
  return async (request, response, next) => {
    // The saved policy applies in local development too. Tests explicitly
    // enable production enforcement when exercising the real mounted routes.
    if (process.env.NODE_ENV === "test") return next();
    try {
      const max = (await InstanceSettingsService.getRateLimits())[SETTINGS[bucket]];
      if (max === 0) return next();

      const userId = request.user?.id;
      if (bucket !== "media" && (!Number.isSafeInteger(userId) || userId! <= 0))
        throw new ApplicationError("unauthorized", "Sign in to use this message action.", 401);
      // Public images have no bearer token. Private downloads use the signed-in
      // account so people sharing an address retain their own allowance.
      const identity =
        bucket === "media" && !userId
          ? `ip:${ipKeyGenerator(request.clientIp || request.ip || "unknown")}`
          : `user:${userId}`;
      if (!storage.client.isReady)
        throw new ApplicationError("internal_server_error", "Request limits are temporarily unavailable.", 503);
      const result = await storage.client.eval(CONSUME, {
        keys: [`chat-rate:${bucket}:${identity}`],
        arguments: [String(max)],
      });
      if (!Array.isArray(result) || result.length !== 3 || result.some((value) => typeof value !== "number"))
        throw new Error("Invalid chat rate limit result");
      const [count, seconds, allowed] = result as number[];
      response.setHeader("RateLimit-Limit", max);
      response.setHeader("RateLimit-Remaining", Math.max(0, max - count));
      response.setHeader("RateLimit-Reset", seconds);
      response.setHeader("RateLimit-Policy", `${max};w=60`);
      if (allowed) return next();
      response.setHeader("Retry-After", seconds);
      sendError(response, "rate_limited", "Too many requests. Wait a moment and try again.", 429);
    } catch (error) {
      next(error);
    }
  };
}
