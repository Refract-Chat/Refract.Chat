import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { channelPermissionsRequired, requireInstanceRole } from "../../middleware/permission";

import ActivityController from "../../controllers/activity";

export const activityRouter = express.Router({ mergeParams: true });

activityRouter.use(authorizeJwt());

// the catalog: everyone can see it, instance admins keep it, installing what is packaged with Refract
activityRouter.get("/", ensureRateLimit({ type: "read" }), ActivityController.list);
activityRouter.get(
  "/packaged",
  ensureRateLimit({ type: "admin" }),
  requireInstanceRole("ADMIN"),
  ActivityController.packaged,
);
activityRouter.post("/", ensureRateLimit({ type: "admin" }), requireInstanceRole("ADMIN"), ActivityController.create);
activityRouter.patch(
  "/:activityId",
  ensureRateLimit({ type: "admin" }),
  requireInstanceRole("ADMIN"),
  ActivityController.update,
);
activityRouter.delete(
  "/:activityId",
  ensureRateLimit({ type: "admin" }),
  requireInstanceRole("ADMIN"),
  ActivityController.remove,
);
// its page changed: every open copy loads it again, past caches
activityRouter.post(
  "/:activityId/refresh",
  ensureRateLimit({ type: "admin" }),
  requireInstanceRole("ADMIN"),
  ActivityController.refresh,
);

// what is open in a call: anyone who can see the channel can know; the
// service checks the rest is done by someone in the call. For a voice channel
// of a server on another instance, that instance keeps it, and is asked.
const elsewhereToo = { allowRemote: true };
activityRouter.get(
  "/channel/:channelId",
  ensureRateLimit({ type: "read" }),
  channelPermissionsRequired(["view_channel"]),
  ActivityController.getSession,
);
activityRouter.post(
  "/channel/:channelId",
  ensureRateLimit({ type: "write" }),
  channelPermissionsRequired(["view_channel", "connect"], "channelId", elsewhereToo),
  ActivityController.start,
);
activityRouter.delete(
  "/channel/:channelId",
  ensureRateLimit({ type: "write" }),
  channelPermissionsRequired(["view_channel"], "channelId", elsewhereToo),
  ActivityController.end,
);
activityRouter.post(
  "/channel/:channelId/join",
  ensureRateLimit({ type: "write" }),
  channelPermissionsRequired(["view_channel", "connect"], "channelId", elsewhereToo),
  ActivityController.join,
);
activityRouter.post(
  "/channel/:channelId/leave",
  ensureRateLimit({ type: "write" }),
  channelPermissionsRequired(["view_channel"], "channelId", elsewhereToo),
  ActivityController.leave,
);
