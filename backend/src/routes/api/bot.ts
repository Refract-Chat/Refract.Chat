import express from "express";
import { authorizeJwt } from "../../middleware/authorize";
import { ensureRateLimit } from "../../middleware/rateLimit";
import ServerBotController from "../../controllers/serverBot";
import { botManagementRateLimit } from "../../middleware/botRateLimit";
import { managed } from "../../federation/manage";

export const botRouter = express.Router({ mergeParams: true });
botRouter.use(authorizeJwt());
botRouter.use((_request, response, next) => {
  response.setHeader("Cache-Control", "no-store");
  next();
});
// Authorization and membership are re-read inside each lifecycle transaction.
// A server's bots are kept by the instance that owns it. A member from another
// instance manages them from their own, which passes each request on (`managed`):
// the bot limiter is inside what is passed, so the owner counts for everyone.
botRouter.get(
  "/",
  ensureRateLimit({ type: "read" }),
  ...managed("bots.list", botManagementRateLimit("manage-read"), ServerBotController.list),
);
botRouter.post(
  "/",
  ensureRateLimit({ type: "write" }),
  ...managed("bots.create", botManagementRateLimit("manage-create"), ServerBotController.create),
);
botRouter.post(
  "/preview",
  ensureRateLimit({ type: "read" }),
  ...managed("bots.preview", botManagementRateLimit("manage-read"), ServerBotController.preview),
);
botRouter.get(
  "/username",
  ensureRateLimit({ type: "read" }),
  ...managed("bots.username", botManagementRateLimit("manage-read"), ServerBotController.checkUsername),
);
// the one request that is a file itself: for a server elsewhere it is kept here and asked for as a profile change
botRouter.post(
  "/:botId/avatar",
  ensureRateLimit({ type: "write" }),
  ServerBotController.uploadAvatarElsewhere,
  botManagementRateLimit("manage-write"),
  ServerBotController.parseAvatarUpload,
  ServerBotController.uploadAvatar,
);
botRouter.delete(
  "/:botId/avatar",
  ensureRateLimit({ type: "write" }),
  ...managed("bots.avatar.remove", botManagementRateLimit("manage-write"), ServerBotController.removeAvatar),
);
botRouter.patch(
  "/:botId",
  ensureRateLimit({ type: "write" }),
  ...managed("bots.update", botManagementRateLimit("manage-write"), ServerBotController.update),
);
botRouter.patch(
  "/:botId/profile",
  ensureRateLimit({ type: "write" }),
  ...managed("bots.profile", botManagementRateLimit("manage-write"), ServerBotController.updateProfile),
);
botRouter.post(
  "/:botId/rotate-token",
  ensureRateLimit({ type: "write" }),
  ...managed("bots.rotate", botManagementRateLimit("manage-rotate"), ServerBotController.rotate),
);
botRouter.delete(
  "/:botId",
  ensureRateLimit({ type: "write" }),
  ...managed("bots.delete", botManagementRateLimit("manage-write"), ServerBotController.delete),
);
