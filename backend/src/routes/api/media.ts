import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { ensureChatRateLimit } from "../../middleware/chatRateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { preventMediaHotlinking } from "../../middleware/security";

import MediaController from "../../controllers/media";
import MediaService from "../../services/media";
import { parseFileUpload } from "../../middleware/requestLimits";

export const mediaRouter = express.Router();

mediaRouter.use((_request, response, next) => {
  // Includes denial/error responses, so intermediaries cannot cache permission results.
  response.setHeader("Cache-Control", "private, no-store");
  response.vary("Authorization");
  next();
});

mediaRouter.post(
  "/pending",
  authorizeJwt(),
  // Message attachments use the chat action budget. Profile and server image
  // uploads keep the unrelated upload protection.
  (() => {
    const attachmentLimit = ensureChatRateLimit("messageActions");
    const otherUploadLimit = ensureRateLimit({ type: "upload" });
    return (request, response, next) => {
      const mediaType = request.is("application/octet-stream") ? request.query.mediaType : request.body?.mediaType;
      return (mediaType === "message_attachment" ? attachmentLimit : otherUploadLimit)(request, response, next);
    };
  })(),
  // profile picture caps come from instance settings, so they are looked up per request
  async (request, response, next) => {
    try {
      parseFileUpload(await MediaService.getUploadCap(request.query.mediaType))(request, response, next);
    } catch (error) {
      next(error);
    }
  },
  MediaController.uploadPending,
);

// Private attachments need session authorization before any bytes are fetched.
mediaRouter.get(
  "/message_attachment/:guid",
  authorizeJwt(),
  ensureChatRateLimit("media"),
  (request, _response, next) => {
    request.params.type = "message_attachment";
    next();
  },
  MediaController.getMedia,
);
// Other media (avatars, server icons and emoji) remains publicly visible.
mediaRouter.get(
  "/message_attachment/:guid/playback",
  authorizeJwt(),
  ensureChatRateLimit("media"),
  (request, _response, next) => {
    request.params.type = "message_attachment";
    request.params.variant = "playback";
    next();
  },
  MediaController.getMedia,
);
// Original files, posters and attachments share the configured media budget;
// its default is unlimited so a large emoji picker cannot break other images.
const mediaLimit = ensureChatRateLimit("media");
mediaRouter.get("/:type/:guid", mediaLimit, preventMediaHotlinking, MediaController.getMedia);
// the still frame of a video profile picture or banner
mediaRouter.get(
  "/:type/:guid/poster",
  mediaLimit,
  preventMediaHotlinking,
  (request, _response, next) => {
    request.params.variant = "poster";
    next();
  },
  MediaController.getMedia,
);
