import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";
import { requireInstanceRole, requireServerMembership, serverPermissionsRequired } from "../../middleware/permission";

import BadgeController from "../../controllers/badge";

export const badgeRouter = express.Router();

badgeRouter.use(authorizeJwt());
badgeRouter.param("userGuid", resolveUserGuid);

// instance badges: made and given out by instance admins, shown everywhere
badgeRouter.get(
  "/instance",
  ensureRateLimit({ type: "read" }),
  requireInstanceRole("ADMIN"),
  BadgeController.listInstance,
);
badgeRouter.post(
  "/instance",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN"),
  BadgeController.createInstance,
);

// a server's badges: its members with manage_badges
badgeRouter.get(
  "/server/:serverId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership(),
  serverPermissionsRequired(["manage_badges"]),
  BadgeController.listServer,
);
badgeRouter.post(
  "/server/:serverId",
  ensureRateLimit({ type: "write" }),
  requireServerMembership(),
  serverPermissionsRequired(["manage_badges"]),
  BadgeController.createServer,
);

// either kind, by id; the controller checks the permission the badge's scope needs
badgeRouter.patch("/:badgeId", ensureRateLimit({ type: "write" }), BadgeController.update);
badgeRouter.delete("/:badgeId", ensureRateLimit({ type: "write" }), BadgeController.remove);
badgeRouter.get("/:badgeId/holders", ensureRateLimit({ type: "read" }), BadgeController.listHolders);
badgeRouter.put("/:badgeId/holders/:userGuid", ensureRateLimit({ type: "write" }), BadgeController.assign);
badgeRouter.delete("/:badgeId/holders/:userGuid", ensureRateLimit({ type: "write" }), BadgeController.unassign);
