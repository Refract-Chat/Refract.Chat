// this should be the app router

import express from "express";
import { appLogger } from "../middleware/logging";

import { serverRouter } from "./api/server";
import { channelRouter } from "./api/channel";
import { messageRouter } from "./api/message";
import { userRouter } from "./api/user";

import { userEmailRouter } from "./api/auth/email";
import { oauthRouter } from "./api/auth/oauth";
import { handoffRouter } from "./api/auth/handoff";
import { sessionRouter } from "./api/auth/session";
import { methodsRouter } from "./api/auth/methods";

import { livekitRouter } from "./api/livekit";
import { friendsRouter } from "./api/friends";
import { mediaRouter } from "./api/media";
import { adminRouter } from "./api/admin";
import { liveRouter } from "./api/live";
import { serverRoleRouter } from "./api/role";
import { instanceRouter } from "./api/instance";
import { emojiRouter } from "./api/emoji";
import { readRouter } from "./api/read";
import { peerRouter } from "./api/peer";
import { moderationRouter } from "./api/moderation";
import { notificationRouter } from "./api/notification";
import { gifRouter } from "./api/gif";
import { searchRouter } from "./api/search";
import { badgeRouter } from "./api/badge";
import { soundboardRouter } from "./api/soundboard";
import { activityRouter } from "./api/activity";
import { botRouter } from "./api/bot";
import { vaultRouter } from "./api/vault";
import { calendarRouter } from "./api/calendar";

export const apiRouter = express.Router();

import { sendError } from "../lib/responseHelper";
import { jsonRequestBody } from "../middleware/requestLimits";
import { rejectBannedIp } from "../middleware/ipBan";

// before anything else, including reading the body
apiRouter.use(rejectBannedIp);
apiRouter.use(jsonRequestBody);

// log all requests (at debug level only)
apiRouter.use((req, res, next) => {
  appLogger.debug("API request", { method: req.method, path: req.path });
  next();
});

// instance details (public endpoint)
apiRouter.use("/instance", instanceRouter);

// custom emoji, usable in messages and reactions
apiRouter.use("/emoji", emojiRouter);

// GIF search for the composer's picker
apiRouter.use("/gifs", gifRouter);

apiRouter.use("/auth/email", userEmailRouter);
apiRouter.use("/auth/oauth", oauthRouter);
apiRouter.use("/auth/handoff", handoffRouter);
apiRouter.use("/auth/methods", methodsRouter);
apiRouter.use("/auth", sessionRouter);

apiRouter.use("/user", userRouter);
apiRouter.use("/vault", vaultRouter);

// badges shown on profiles: a server's own, and the instance's
apiRouter.use("/badges", badgeRouter);

// a server's soundboard clips, played into voice calls by the client
apiRouter.use("/soundboard", soundboardRouter);

// web apps a call opens together, and the one open in each call
apiRouter.use("/activity", activityRouter);

// per-user settings: status masking, muting and call volume
apiRouter.use("/peer", peerRouter);

// per-user settings for servers and channels: muting and what notifies
apiRouter.use("/notifications", notificationRouter);
apiRouter.use("/calendar", calendarRouter);

apiRouter.use("/admin", adminRouter);

apiRouter.use("/friends", friendsRouter);

apiRouter.use("/server/:serverId/bots", botRouter);
apiRouter.use("/server", serverRouter);

apiRouter.use("/channel", channelRouter);

apiRouter.use("/message", messageRouter);

// message search across every channel the user can view
apiRouter.use("/search", searchRouter);

apiRouter.use("/livekit", livekitRouter);

apiRouter.use("/live", liveRouter);

apiRouter.use("/media", mediaRouter);

apiRouter.use("/role", serverRoleRouter);

apiRouter.use("/read", readRouter);

// timeouts, voice kicks, bans, and the notices that go with them
apiRouter.use("/moderation", moderationRouter);

// 404 fallback for undefined routes
apiRouter.use((req, res) => {
  sendError(res, "not_found", undefined, 404);
});
