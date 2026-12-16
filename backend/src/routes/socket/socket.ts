import { Server } from "socket.io";

import { SocketEventType, hasChannelPermission, parseMobilePlatform } from "@refract-chat/sdk";
import PermissionService from "../../services/permission";
import database from "../../../models";

import { AuthenticatedSocket } from "../../middleware/socketAuth";
import { appLogger } from "../../middleware/logging";

import SocketController from "../../controllers/socket";
import SocketService from "../../services/socket";
import AutoBadgeService from "../../services/autoBadge";
import ActivityService from "../../services/activity";
import { clientActivityTimestamp } from "../../lib/clientActivity";
import { forgetActivityTokens, takeActivityToken } from "../../lib/activityRateLimit";
import { bindSocketSession } from "../../services/socketSession";
import { refreshPresenceForViewer, waitForPresenceRefreshes } from "../../federation/presenceRefresh";

const pendingHandlers = new Set<Promise<void>>();
function runHandler(operation: () => Promise<void>) {
  const pending = operation()
    .catch((error) => appLogger.error("socket lifecycle handler failed", error))
    .finally(() => pendingHandlers.delete(pending));
  pendingHandlers.add(pending);
}

/** Let shutdown/tests finish presence updates before closing shared storage. */
export async function waitForSocketHandlers() {
  while (pendingHandlers.size) await Promise.all([...pendingHandlers]);
  await waitForPresenceRefreshes();
}

export function setupSocketHandlers(io: Server) {
  io.on("connection", (socket: AuthenticatedSocket) =>
    runHandler(async () => {
      const userId = socket.user?.id;
      const userGuid = socket.user?.guid;

      if (!userId || !userGuid) {
        appLogger.warn("socket connection without user", socket.id);
        socket.disconnect();
        return;
      }

      appLogger.info("socket connected", `user: ${userId}, socket: ${socket.id}`);

      // inform connected
      SocketService.addUserSocket(userId, socket.id, io);
      runHandler(() => SocketService.recheckServerRooms(userId, socket.id, io));
      // connecting is using it; clients report activity after this with CLIENT_ACTIVE
      socket.data.lastActiveAt = Date.now();

      socket.on("disconnect", () =>
        runHandler(async () => {
          if (SocketService.removeUserSocket(socket.id)?.isLastSocket) forgetActivityTokens(userId);
          try {
            if ((await SocketService.getConnectedUserIds([userId])).length === 0)
              await SocketController.handleDisconnect(userId);
            else await SocketController.refreshMobilePresence(userId);
          } catch (error) {
            appLogger.error("failed to determine cluster presence after disconnect", error);
          }
        }),
      );

      // Capture the first activity report, which clients send as soon as they
      // connect, before the asynchronous session recheck below can yield.
      if (!socket.data.isBot) {
        socket.on(SocketEventType.CLIENT_ACTIVE, (data?: unknown) => {
          const at = clientActivityTimestamp(data);
          if (at === null) return;
          if (data && typeof data === "object" && "foreground" in data && typeof data.foreground === "boolean")
            socket.data.foreground = data.foreground;
          if (socket.data.foreground !== false) socket.data.lastActiveAt = at;
          // Capture input before a following background/disconnect event can
          // hide this socket from presence selection. Connection timestamps stay
          // provisional until a report supplies the client's real idle time.
          const activity =
            socket.data.foreground !== false
              ? { lastActiveAt: at, mobilePlatform: parseMobilePlatform(socket.data.mobilePlatform) }
              : undefined;
          runHandler(() => SocketController.refreshMobilePresence(userId, activity));
        });
      }
      if (!(await bindSocketSession(socket))) return;
      if (!socket.connected) return;
      if (!socket.data.isBot) {
        runHandler(() => refreshPresenceForViewer(userId));
        const refreshTimer = setInterval(() => runHandler(() => refreshPresenceForViewer(userId)), 60_000);
        refreshTimer.unref();
        socket.once("disconnect", () => clearInterval(refreshTimer));
      }

      const typingHandler =
        (handler: (userId: number, channelId: number) => Promise<void>) =>
        async (data: unknown, callback?: unknown) => {
          const respond = typeof callback === "function" ? callback : () => undefined;
          const channelId = data && typeof data === "object" && "channelId" in data ? data.channelId : undefined;
          if (typeof channelId !== "number" || !Number.isSafeInteger(channelId) || channelId <= 0) {
            respond({ error: "A valid channel ID is required." });
            return;
          }
          try {
            if (socket.data.isBot) {
              const channel = await database.Channel.findByPk(channelId, { attributes: ["type", "instanceId"] });
              if (!channel || channel.instanceId || channel.type !== "SERVER_TEXT") {
                respond({ error: "Bots can only type in server text channels." });
                return;
              }
              const mask = await PermissionService.getUserChannelPermissions(channelId, userId, true);
              if (!hasChannelPermission(mask, "view_channel") || !hasChannelPermission(mask, "send_messages")) {
                respond({ error: "Insufficient permissions." });
                return;
              }
            }
            await handler(userId, channelId);
            respond({ success: true });
          } catch (error) {
            appLogger.error("typing update failed", error);
            respond({ error: "The typing update could not be sent. Please try again." });
          }
        };
      socket.on(SocketEventType.TYPING_START, typingHandler(SocketController.handleTypingStart));
      socket.on(SocketEventType.TYPING_STOP, typingHandler(SocketController.handleTypingStop));

      if (socket.data.isBot) {
        // Bots have no account/activity event handlers. All their actions use the scoped API.
        await SocketController.handleConnect(userId);
        return;
      }

      // An activity's messages for the others in it, rate limited per person
      socket.on(SocketEventType.ACTIVITY_SEND, async (data: unknown, callback?: unknown) => {
        const respond = typeof callback === "function" ? callback : () => undefined;
        if (!takeActivityToken(userId)) {
          respond({ error: "The activity is sending too fast." });
          return;
        }
        try {
          const refusal = await ActivityService.relay(userId, data);
          respond(refusal ? { error: refusal } : { success: true });
        } catch (error) {
          appLogger.error("activity message failed", error);
          respond({ error: "The activity message could not be sent." });
        }
      });

      await SocketController.handleConnect(userId);
      // catch up on badges whose rules started to hold while they were away
      AutoBadgeService.connected(userId);
    }),
  );
}
