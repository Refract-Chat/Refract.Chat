import express from "express";

import IpBanService from "../services/ipBan";
import { sendError } from "../lib/responseHelper";

/**
 * Refuse every API request from a banned address, signed in or not, so a ban
 * also stops registering a new account or signing in to another one.
 */
export async function rejectBannedIp(req: express.Request, res: express.Response, next: express.NextFunction) {
  try {
    if (await IpBanService.isBanned(req.clientIp)) return sendError(res, "ip_banned", undefined, 403);
    next();
  } catch (error) {
    next(error);
  }
}
