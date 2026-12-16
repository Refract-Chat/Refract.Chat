import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { channelPermissionsRequired, localOnly } from "../../middleware/permission";

import { managed } from "../../federation/manage";
import LivekitController from "../../controllers/livekit";

export const livekitRouter = express.Router();
livekitRouter.patch(
  "/state/:channelId",
  ensureRateLimit({ type: "write" }),
  authorizeJwt(),
  LivekitController.setVoiceState,
);
livekitRouter.patch("/afk/:channelId", ensureRateLimit({ type: "write" }), authorizeJwt(), LivekitController.setAfk);

livekitRouter.delete(
  "/access/:channelId",
  ensureRateLimit({ type: "write" }),
  authorizeJwt(),
  LivekitController.releaseTemporaryAccess,
);

livekitRouter.post(
  "/move/:channelId",
  ensureRateLimit({ type: "write" }),
  authorizeJwt(),
  // calls in another instance's channels are moderated there: its owner is asked to
  ...managed("voice.move", localOnly({ channel: "channelId" }), LivekitController.moveMember),
);

// generate livekit token for a channel
livekitRouter.get(
  "/token/:channelId",
  ensureRateLimit({ type: "write" }),
  authorizeJwt(),
  channelPermissionsRequired(["view_channel", "connect"]),
  LivekitController.generateToken,
);
