import express from "express";
import { authorizeJwt } from "../../middleware/authorize";
import { requireServerMembership, serverPermissionsRequired } from "../../middleware/permission";
import { ensureRateLimit } from "../../middleware/rateLimit";
import { managed } from "../../federation/manage";
import CalendarController from "../../controllers/calendar";

export const calendarRouter = express.Router();
calendarRouter.use(authorizeJwt());
calendarRouter.get("/invitations", ensureRateLimit({ type: "read" }), CalendarController.invitations);
calendarRouter.post("/invitations/read", ensureRateLimit({ type: "write" }), CalendarController.readInvitations);
calendarRouter.post(
  "/invitations/:invitationId/read",
  ensureRateLimit({ type: "write" }),
  CalendarController.readInvitations,
);
calendarRouter.post(
  "/invitations/:invitationId/respond",
  ensureRateLimit({ type: "write" }),
  CalendarController.respondToInvitation,
);
calendarRouter.get("/reminders", ensureRateLimit({ type: "read" }), CalendarController.reminders);
calendarRouter.post("/reminders/:reminderId/snooze", ensureRateLimit({ type: "write" }), CalendarController.snooze);
calendarRouter.post("/reminders/:reminderId/dismiss", ensureRateLimit({ type: "write" }), CalendarController.dismiss);
// a member of a server on another instance uses its calendar from here: each of these is passed
// to its owner (`managed`), which keeps the events
calendarRouter.use("/servers/:serverId", requireServerMembership("serverId", { allowRemote: true }));
calendarRouter.get(
  "/servers/:serverId/events",
  ensureRateLimit({ type: "read" }),
  ...managed("calendar.list", CalendarController.list),
);
calendarRouter.get(
  "/servers/:serverId/events/:eventId",
  ensureRateLimit({ type: "read" }),
  ...managed("calendar.get", CalendarController.get),
);
calendarRouter.post(
  "/servers/:serverId/events",
  ensureRateLimit({ type: "write" }),
  ...managed("calendar.create", serverPermissionsRequired(["create_events"]), CalendarController.create),
);
calendarRouter.patch(
  "/servers/:serverId/events/:eventId",
  ensureRateLimit({ type: "write" }),
  ...managed("calendar.update", serverPermissionsRequired(["update_events"]), CalendarController.update),
);
calendarRouter.delete(
  "/servers/:serverId/events/:eventId",
  ensureRateLimit({ type: "write" }),
  ...managed("calendar.delete", serverPermissionsRequired(["delete_events"]), CalendarController.remove),
);
calendarRouter.get(
  "/servers/:serverId/unread",
  ensureRateLimit({ type: "read" }),
  ...managed("calendar.unread", CalendarController.unread),
);
calendarRouter.post(
  "/servers/:serverId/seen",
  ensureRateLimit({ type: "write" }),
  ...managed("calendar.seen", CalendarController.seen),
);
