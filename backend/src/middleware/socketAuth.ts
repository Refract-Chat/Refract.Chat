// socket.io authentication middleware
// verifies jwt token from socket handshake auth

import { Socket } from "socket.io";
import { parseMobilePlatform } from "@refract-chat/sdk";

import UserService from "../services/user.js";
import TokenService from "../services/token.js";
import { accountAccessError } from "../services/session";
import BotAccessService from "../services/botAccess";
import BotRateLimitService from "../services/botRateLimit";
import IpBanService from "../services/ipBan";
import { forwardedClientHeader, resolveClientIp } from "./security";

import { appLogger } from "./logging.js";
import { JWT_SECRET } from "../lib/const.js";
import SocketService from "../services/socket";

// extend socket type to include user data
export interface AuthenticatedSocket extends Socket {
  user?: any;
  methods?: any[];
  sessionGuid?: string;
  sessionExpiresAt?: number;
}

export async function socketAuthMiddleware(socket: AuthenticatedSocket, next: (err?: Error) => void) {
  try {
    const clientIp = resolveClientIp(
      socket.conn.remoteAddress || socket.handshake.address,
      forwardedClientHeader((name) => socket.handshake.headers[name]),
    );
    socket.data.clientIp = clientIp;
    if (await IpBanService.isBanned(clientIp)) return next(new Error("ip_banned"));

    // get token from socket handshake auth
    const token = socket.handshake.auth.token;

    if (typeof token !== "string" || !token) {
      appLogger.warn("socket auth failed", "no token provided");
      return next(new Error("unauthorized"));
    }

    if (!JWT_SECRET) {
      appLogger.error("socket auth error", "JWT_SECRET not configured");
      return next(new Error("internal_server_error"));
    }

    // validate token using centralized service (checks db, expiry, signature, hash)
    const tokenRecord = await TokenService.validate(token, true, clientIp || null);

    if (!tokenRecord || (tokenRecord.type !== "SESSION" && tokenRecord.type !== "BOT")) {
      appLogger.warn("socket auth failed", "invalid or expired token");
      return next(new Error("unauthorized"));
    }

    // decode jwt to get user info
    const decoded = tokenRecord;

    if (tokenRecord.type === "BOT") {
      try {
        if (await BotRateLimitService.consume(tokenRecord.userId, Number(tokenRecord.serverId), "connect"))
          return next(new Error("rate_limit_exceeded"));
      } catch {
        return next(new Error("bot_limits_unavailable"));
      }
    }

    if (!decoded || !decoded.userId) {
      appLogger.warn("socket auth failed", "invalid token");
      return next(new Error("unauthorized"));
    }

    // get user from database
    const user = await UserService.getById(tokenRecord.userId);

    if (!user) {
      appLogger.warn("socket auth failed", `user not found: ${tokenRecord.userId}`);
      return next(new Error("user_not_found"));
    }

    // get user auth methods
    const userAuthMethods = await UserService.getUserAuthMethods(user.id);
    const bot = tokenRecord.type === "BOT" ? await BotAccessService.authenticate(tokenRecord) : null;
    if (tokenRecord.type === "BOT" && !bot) return next(new Error("unauthorized"));
    const accessError = bot ? null : accountAccessError(user, userAuthMethods);
    if (accessError) return next(new Error(accessError));

    // attach user data to socket
    socket.user = user;
    socket.methods = userAuthMethods;
    socket.sessionGuid = tokenRecord.guid;
    socket.sessionExpiresAt = (tokenRecord.exp ?? 0) * 1000;
    socket.data.userId = user.id;
    socket.data.isBot = !!bot;
    socket.data.mobilePlatform = bot ? null : parseMobilePlatform(socket.handshake.auth.mobilePlatform);
    socket.data.foreground = true;
    socket.data.botServerId = bot?.serverId;
    // the servers it follows from the moment it connects (SocketService.addUserSocket)
    socket.data.serverIds = bot ? [] : await SocketService.memberServerIds(user.id);
    await IpBanService.recordUserIp(user.id, clientIp);

    appLogger.debug("socket auth success", `user: ${user.id}, socket: ${socket.id}`);

    next();
  } catch (error: any) {
    appLogger.error("socket auth error", error.message);
    // something failed while checking: the token may be fine, so the client should try again
    next(new Error("service_unavailable"));
  }
}
