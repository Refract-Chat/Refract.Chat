import express from "express";

import { ensureChatRateLimit } from "../../middleware/chatRateLimit";
import { authorizeJwt } from "../../middleware/authorize";

import { channelPermissionsRequired, requireServerMembership } from "../../middleware/permission";

import ReadController from "../../controllers/read";

export const readRouter = express.Router();

readRouter.use(authorizeJwt());

// mark every channel of a server the caller can see as read
readRouter.post(
  "/server/:serverId/mark-all",
  ensureChatRateLimit("messageActions"),
  // read positions are the caller's own, kept here even for another instance's server
  requireServerMembership("serverId", { allowRemote: true }),
  ReadController.markServerAllAsRead,
);

// update read position for a channel
readRouter.post(
  "/:channelId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"], "channelId", { allowRemote: true }),
  ReadController.updateReadPosition,
);

// get read state for a channel
readRouter.get(
  "/:channelId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  ReadController.getReadState,
);

// mark all messages as read in a channel
readRouter.post(
  "/:channelId/mark-all",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"], "channelId", { allowRemote: true }),
  ReadController.markAllAsRead,
);

// get unread counts for all channels (optionally filtered by server)
readRouter.get("/", ensureChatRateLimit("messageActions"), ReadController.getChannelUnreadCounts);
