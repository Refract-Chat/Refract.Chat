import express from "express";

import { IAuthResponse, IHandoffPendingResponse, handoffChallenge, isHandoffToken } from "@refract-chat/sdk";

import { ensureRateLimit } from "../../../middleware/rateLimit";
import { appLogger } from "../../../middleware/logging";
import { sendError, sendSuccess } from "../../../lib/responseHelper";

import redisStorage from "../../../redis/redis";
import LoginHandoffStore from "../../../redis/loginHandoff";

import OAuthService from "../../../services/auth/oauth";
import { deviceFromRequest } from "../../../lib/signInDevice";

export const handoffRouter = express.Router();

const loginHandoffStore = new LoginHandoffStore(redisStorage);

/**
 * POST /auth/handoff/poll
 * The waiting client checks for the outcome of a login it started elsewhere.
 * Body: { verifier, persistent? }. Returns 202 { pending: true } until the browser has finished, then
 * the same response a normal sign-in gives, once.
 */
handoffRouter.post("/poll", ensureRateLimit({ type: "authStatus" }), async (req, res, next) => {
  const verifier = req.body?.verifier;

  if (!isHandoffToken(verifier)) {
    return sendError(res, "invalid_parameters", "Invalid handoff verifier", 400);
  }

  try {
    const payload = await loginHandoffStore.take(await handoffChallenge(verifier));
    if (!payload) {
      return sendSuccess<IHandoffPendingResponse>(res, { pending: true }, 202);
    }

    if (payload.kind === "error") {
      return sendError(res, "unauthorized", payload.message, 401);
    }

    // the tokens are issued here, at the moment the app asks for them, so the device is the one asking
    const response = await OAuthService.handleCallback(payload.provider, payload.profile, {
      device: deviceFromRequest(req),
      persistent: req.body?.persistent === true,
    });
    return sendSuccess<IAuthResponse>(res, response);
  } catch (error: any) {
    appLogger.error("Login handoff poll error:", error);
    next(error);
  }
});
