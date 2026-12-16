import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { requireServerMembership, channelPermissionsRequired } from "../../middleware/permission";

import LiveController from "../../controllers/live";

export const liveRouter = express.Router();

liveRouter.use(authorizeJwt());

// get live data for the private channels the user is in
liveRouter.get("/private", ensureRateLimit({ type: "read" }), LiveController.getPrivateChannelsLive);

// get live data for a specific channel
liveRouter.get(
  "/channel/:channelId",
  ensureRateLimit({ type: "read" }),
  channelPermissionsRequired(["view_channel"]),
  LiveController.getChannelLive,
);

// get live data for every server the user is in
liveRouter.get("/servers", ensureRateLimit({ type: "read" }), LiveController.getServersLive);

// get live data for all channels in a server
liveRouter.get(
  "/server/:serverId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership(),
  LiveController.getServerChannelsLive,
);
