import { AuthenticatedSocket } from "../middleware/socketAuth";
import TokenService from "./token";
import UserService from "./user";
import { accountAccessError } from "./session";
import SocketService from "./socket";
import BotAccessService from "./botAccess";
import BotRateLimitService from "./botRateLimit";

type SessionCheck = "valid" | "invalid" | "error";

/** Expiry is exact; revocations are pushed, and DB/account rechecks bound missed ones to 30 seconds. */
export async function bindSocketSession(socket: AuthenticatedSocket, checkEveryMs = 30_000): Promise<boolean> {
  const token = socket.handshake.auth.token;
  if (!socket.sessionGuid || !socket.sessionExpiresAt) {
    socket.disconnect(true);
    return false;
  }
  await socket.join(SocketService.sessionRoom(socket.sessionGuid));
  // "error" means the check couldn't run (database or Redis trouble), not that the session ended:
  // signing someone out over a blip would end a call and their sign-in for nothing.
  let pending: Promise<SessionCheck> | undefined;
  const check = (): Promise<SessionCheck> => {
    if (pending) return pending;
    pending = (async (): Promise<SessionCheck> => {
      try {
        const claims = await TokenService.validate(token, false);
        if (!claims) return "invalid";
        if (claims.type === "BOT") return (await BotAccessService.authenticate(claims)) ? "valid" : "invalid";
        if (claims.type !== "SESSION") return "invalid";
        const user = await UserService.getById(claims.userId);
        const valid = !!user && !accountAccessError(user, await UserService.getUserAuthMethods(user.id));
        return valid ? "valid" : "invalid";
      } catch {
        return "error";
      }
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
  const expire = () => {
    socket.emit("session:revoked", { reason: "session_expired_or_revoked" });
    socket.disconnect(true);
  };
  // Node timers overflow beyond ~24.8 days; bot credentials live for 90 days.
  let expiryTimer: ReturnType<typeof setTimeout>;
  const scheduleExpiry = () => {
    const remaining = socket.sessionExpiresAt! - Date.now();
    if (remaining <= 0) return expire();
    expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
    expiryTimer.unref();
  };
  scheduleExpiry();
  const recheckTimer = setInterval(() => {
    void check().then((result) => {
      if (result === "invalid") expire();
    });
  }, checkEveryMs);
  recheckTimer.unref();
  socket.once("disconnect", () => {
    clearTimeout(expiryTimer);
    clearInterval(recheckTimer);
  });
  // Joining the token room before this check closes the handshake/revoke race.
  const initial = check();
  // The connection handler attaches its listeners once this function returns, so packets wait a
  // macrotask past the initial check. After that they rely on the expiry timer, the periodic
  // recheck and pushed revocations (SocketService.disconnectSession/disconnectUser), not a
  // database lookup each.
  const ready = initial.then((result) => new Promise<SessionCheck>((resolve) => setImmediate(resolve, result)));
  socket.use((_packet, next) => {
    void (async () => {
      const result = await ready;
      if (result !== "valid") return result;
      if (!socket.data.isBot) return true;
      try {
        return !(await BotRateLimitService.consume(socket.data.userId, socket.data.botServerId, "packet"));
      } catch {
        return false;
      }
    })().then((allowed) => {
      if (allowed === true) return next();
      next(new Error("unauthorized"));
      if (allowed !== "error") expire();
    });
  });
  const result = await initial;
  if (result !== "valid") {
    // a failed check is not a revocation: drop the connection, and the SDK's socket manager retries
    if (result === "invalid") expire();
    else socket.disconnect(true);
    return false;
  }
  return socket.connected;
}
