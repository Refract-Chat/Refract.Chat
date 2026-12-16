import CalendarService from "../services/calendar";
import { sendSuccess } from "../lib/responseHelper";
import { ApplicationError } from "../lib/applicationError";

const id = (value: unknown) => {
  const result = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(result) || (result as number) <= 0)
    throw new ApplicationError("invalid_parameters", "Invalid ID.");
  return result as number;
};

const handle = (action: (request: any) => Promise<any>) => async (request, response, next) => {
  try {
    return sendSuccess(response, await action(request));
  } catch (error) {
    next(error);
  }
};

export default class CalendarController {
  static list = handle(async (req) => ({
    events: await CalendarService.list(id(req.params.serverId), req.user.id, req.query.from, req.query.to),
  }));
  static get = handle(async (req) => ({
    event: await CalendarService.get(id(req.params.serverId), req.user.id, id(req.params.eventId)),
  }));
  static create = handle(async (req) => ({
    event: await CalendarService.save(id(req.params.serverId), req.user.id, req.body),
  }));
  static update = handle(async (req) => ({
    event: await CalendarService.save(id(req.params.serverId), req.user.id, req.body, id(req.params.eventId)),
  }));
  static remove = handle(async (req) => {
    await CalendarService.remove(id(req.params.serverId), req.user.id, id(req.params.eventId));
    return {};
  });
  static unread = handle(async (req) => CalendarService.unread(id(req.params.serverId), req.user.id));
  static seen = handle(async (req) =>
    CalendarService.markSeen(id(req.params.serverId), req.user.id, id(req.body?.eventId)),
  );
  static reminders = handle(async (req) => ({ reminders: await CalendarService.pendingReminders(req.user.id) }));
  static invitations = handle(async (req) => CalendarService.invitations(req.user.id));
  static readInvitations = handle(async (req) => {
    await CalendarService.markInvitationsRead(
      req.user.id,
      req.params.invitationId === undefined ? undefined : id(req.params.invitationId),
    );
    return {};
  });
  static respondToInvitation = handle(async (req) => ({
    invitation: await CalendarService.respondToInvitation(req.user.id, id(req.params.invitationId), req.body?.status),
  }));
  static snooze = handle(async (req) => {
    await CalendarService.actOnReminder(req.user.id, id(req.params.reminderId), true);
    return {};
  });
  static dismiss = handle(async (req) => {
    await CalendarService.actOnReminder(req.user.id, id(req.params.reminderId), false);
    return {};
  });
}
