import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";

import NotificationSettingController from "../../controllers/notificationSetting";
import PushDeviceController from "../../controllers/pushDevice";

// a user's own settings: membership and channel access are checked in the service
export const notificationRouter = express.Router();

notificationRouter.use(authorizeJwt());

// the account's phones: registering, switching off, testing and signing out; each scoped to the owner
notificationRouter.get("/devices", ensureRateLimit({ type: "read" }), PushDeviceController.list);
notificationRouter.post("/devices", ensureRateLimit({ type: "write" }), PushDeviceController.register);
notificationRouter.patch("/devices/:deviceId", ensureRateLimit({ type: "write" }), PushDeviceController.update);
notificationRouter.delete("/devices/:deviceId", ensureRateLimit({ type: "write" }), PushDeviceController.unregister);
notificationRouter.post("/devices/:deviceId/test", ensureRateLimit({ type: "write" }), PushDeviceController.test);
notificationRouter.post(
  "/devices/:deviceId/sign-out",
  ensureRateLimit({ type: "write" }),
  PushDeviceController.signOut,
);

// every server and channel notification setting the current user has changed
notificationRouter.get("/", ensureRateLimit({ type: "read" }), NotificationSettingController.list);

// mute a server, or change what it notifies about
notificationRouter.patch(
  "/server/:serverId",
  ensureRateLimit({ type: "write" }),
  NotificationSettingController.updateServer,
);

// mute a channel, or change what it notifies about
notificationRouter.patch(
  "/channel/:channelId",
  ensureRateLimit({ type: "write" }),
  NotificationSettingController.updateChannel,
);
