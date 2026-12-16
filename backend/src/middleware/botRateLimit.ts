import type { Request, Response, NextFunction } from "express";
import BotRateLimitService, { type BotRateBucket } from "../services/botRateLimit";
import { sendError } from "../lib/responseHelper";
import ServerBotService from "../services/serverBot";

export function botRequestBucket(req: Request): BotRateBucket {
  const path = req.originalUrl.split("?")[0];
  if (req.method === "POST" && /\/media\/pending\/?$/.test(path)) return "upload";
  if (/\/livekit\/token\//.test(path)) return "voice";
  return ["GET", "HEAD"].includes(req.method) ? "read" : "write";
}

export async function enforceBotRateLimit(
  res: Response,
  userId: number,
  serverId: number,
  bucket: BotRateBucket,
): Promise<boolean> {
  try {
    const retryAfter = await BotRateLimitService.consume(userId, serverId, bucket);
    if (!retryAfter) return true;
    res.setHeader("Retry-After", retryAfter);
    sendError(res, "rate_limited", "Too many bot requests. Try again shortly.", 429);
  } catch {
    sendError(res, "internal_server_error", "Bot request limits are temporarily unavailable. Try again shortly.", 503);
  }
  return false;
}

/**
 * Runs after human authentication, as the first of a bot-management route's
 * own handlers, which are also what the owner of a server runs for a member
 * from another instance (federation/manage.ts). So whoever asks spends this
 * server's budget here, on the instance that keeps its bots, and no instance
 * has to be trusted to have counted for it.
 */
export function botManagementRateLimit(
  bucket: Extract<BotRateBucket, `manage-${string}`>,
): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  return async (req, res, next) => {
    const serverId = Number(req.params.serverId);
    const userId = (req as any).user?.id;
    if (!Number.isSafeInteger(serverId) || serverId <= 0) {
      sendError(res, "invalid_parameters", undefined, 400);
      return;
    }
    // An authenticated outsider must not be able to consume this server's quota.
    // The lifecycle transaction repeats authorization when it mutates records.
    try {
      await ServerBotService.checkManagementAuthority(serverId, userId);
    } catch (error) {
      return next(error);
    }
    if (await enforceBotRateLimit(res, userId, serverId, bucket)) next();
  };
}
