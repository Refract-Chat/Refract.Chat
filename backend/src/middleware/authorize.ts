import UserService from "../services/user";
import TokenService from "../services/token";
import UserPeerSettingService from "../services/userPeerSetting";
import IpBanService from "../services/ipBan";
import { accountAccessError } from "../services/session";
import BotAccessService from "../services/botAccess";
import { botRequestAllowed } from "./botScope";
import { botRequestBucket, enforceBotRateLimit } from "./botRateLimit";

import { appLogger } from "./logging.js";
import { sendError } from "../lib/responseHelper";

import { JWT_SECRET } from "../lib/const";
// authorize user (just that they have an account and valid token) - for routes that require any authenticated user
// puts the user data in req.user for downstream handlers to use
export function authorizeJwt({ allowLogin = false }: { allowLogin?: boolean } = {}) {
  if (!JWT_SECRET) {
    appLogger.error("JWT_SECRET is not defined in environment variables");
    throw new Error("JWT_SECRET is not defined in environment variables");
  }

  return [
    // centralized token validation: verify JWT, check db, verify not revoked, check expiry
    async (req, res, next) => {
      try {
        // extract token from authorization header
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
          appLogger.warn("unauthorized", "no token provided");
          return sendError(res, "unauthorized", undefined, 401);
        }

        // remove "Bearer " prefix to get the token
        const token = authHeader.substring(7);

        // validate token using centralized service (checks db, expiry, signature, hash)
        const tokenRecord = await TokenService.validate(token, true, req.clientIp || null);

        if (!tokenRecord) {
          appLogger.warn("unauthorized", "invalid or expired token");
          return sendError(res, "unauthorized", undefined, 401);
        }

        if (
          tokenRecord.type !== "SESSION" &&
          tokenRecord.type !== "BOT" &&
          !(allowLogin && tokenRecord.type === "LOGIN")
        ) {
          return sendError(res, "invalid_token_type", undefined, 401);
        }

        // decode JWT to get user info (already verified by validate, but need decoded payload)
        if (!JWT_SECRET) {
          appLogger.error("auth error", "JWT_SECRET not configured");
          return sendError(res, "internal_server_error", undefined, 500);
        }

        const decoded = tokenRecord;

        // get user with id from token
        const user = await UserService.getById(tokenRecord.userId);

        // check user still exists
        if (!user) {
          appLogger.warn("unauthorized", `user not found: ${tokenRecord.userId}`);
          return sendError(res, "unauthorized", undefined, 401);
        }

        if (tokenRecord.type === "BOT") {
          if (
            !(await enforceBotRateLimit(res, tokenRecord.userId, Number(tokenRecord.serverId), botRequestBucket(req)))
          )
            return;
          const bot = await BotAccessService.authenticate(tokenRecord);
          if (!bot || allowLogin) return sendError(res, "unauthorized", undefined, 401);
          if (!(await botRequestAllowed(req, bot))) return sendError(res, "insufficient_permissions", undefined, 403);
        } else if (user.isBot) {
          return sendError(res, "invalid_token_type", undefined, 401);
        }

        // authorization successful
        appLogger.debug("auth success", `user: ${user.id}`);

        let userAuthMethods = await UserService.getUserAuthMethods(user.id);
        const accessError = tokenRecord.type === "BOT" ? null : accountAccessError(user, userAuthMethods, allowLogin);
        if (accessError) return sendError(res, accessError, undefined, 403);

        // STORE details for next functions
        req.methods = userAuthMethods;
        req.user = user;
        req.auth = decoded;

        // kept so an instance admin can ban the addresses an account uses
        await IpBanService.recordUserIp(user.id, req.clientIp);

        appLogger.debug("Authorized user", { userId: user.id });

        next();
      } catch (error: any) {
        appLogger.error("auth error", error.message);
        // Something failed while checking (the database, Redis): the session may be fine, and
        // "unauthorized" would have clients tell people to sign in again, or sign them out.
        return sendError(res, "internal_server_error", "Could not check your session. Please try again.", 503);
      }
    },

    // Load the status masks that apply to this viewer, so `sendSuccess` can
    // apply them without doing any work of its own.
    //
    // This sits in the auth chain rather than on each router because it has to
    // cover every route that can return another user - which is most of them,
    // and would otherwise be a list to keep in step. The lookup is cached and
    // returns an empty map for anyone nobody is hiding from, which is the
    // ordinary case.
    async (req, res, next) => {
      try {
        req.statusMasks = await UserPeerSettingService.getMasksForViewer(req.user.id);
      } catch (error: any) {
        appLogger.error("failed to load status masks", error.message);
        return sendError(res, "internal_server_error", "Could not load your privacy settings. Please try again.", 503);
      }

      next();
    },
  ];
}

// for account-level changes (sign-ins, sign-in methods): a bot's credential or a sign-in
// link token is not the person's own session, so it may not make them
export function requireUserSession() {
  return (req, res, next) => {
    if (req.auth?.type !== "SESSION") return sendError(res, "insufficient_permissions", undefined, 403);
    next();
  };
}
