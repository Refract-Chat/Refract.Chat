import { Op } from "sequelize";
import {
  ChannelType,
  SocketEventType,
  calendarRemindersApply,
  getServerCalendarsEnabled,
  type CalendarAttendanceStatus,
} from "@refract-chat/sdk";
import database from "../../models";
import { runTransaction } from "../lib/transaction";
import { withLock } from "../redis/locks";
import { appLogger } from "../middleware/logging";
import MessageService from "./message";
import SocketService from "./socket";
import { eligibleCalendarAttendees } from "./calendarAttendees";

const { CalendarEvent, CalendarReminder, CalendarInvitation, Server, Channel } = database;
const LEAD_MS = 15 * 60_000;

/**
 * A shared notice in an event's linked text channel. Personal notifications
 * are delivered separately, at each attendee's chosen time, with snooze.
 */
export default class CalendarChannelReminderService {
  static async sweep(now = Date.now()): Promise<void> {
    let afterId = 0;
    while (true) {
      const candidates = await CalendarEvent.findAll({
        where: {
          id: { [Op.gt]: afterId },
          allDay: false,
          startsAt: { [Op.gt]: new Date(now), [Op.lte]: new Date(now + LEAD_MS) },
          channelId: { [Op.ne]: null },
          channelReminderSentAt: null,
        },
        attributes: ["id", "serverId"],
        order: [["id", "ASC"]],
        limit: 200,
      });
      if (!candidates.length) return;
      for (const candidate of candidates) {
        afterId = candidate.id;
        try {
          await withLock(`calendar:${candidate.serverId}`, async () => {
            const delivery = await runTransaction(async (transaction) => {
              // Match the calendar writer's lock order so rescheduling, disabling
              // and deletion cannot leave a notice for stale event details.
              const server = await Server.findByPk(candidate.serverId, {
                transaction,
                lock: transaction.LOCK.UPDATE,
              });
              if (!server || server.instanceId || !getServerCalendarsEnabled(server.config)) return null;
              const event = await CalendarEvent.findByPk(candidate.id, {
                transaction,
                lock: transaction.LOCK.UPDATE,
              });
              if (
                !event ||
                event.serverId !== server.id ||
                event.allDay ||
                event.channelReminderSentAt ||
                !event.channelId
              )
                return null;
              const startsAt = new Date(event.startsAt).getTime();
              if (!(startsAt > now && startsAt <= now + LEAD_MS)) return null;
              const channel = await Channel.findOne({
                where: {
                  id: event.channelId,
                  serverId: server.id,
                  type: ChannelType.SERVER_TEXT,
                  instanceId: null,
                },
                transaction,
              });
              if (!channel) return null;
              const attendees = await CalendarReminder.findAll({
                where: { eventId: event.id },
                attributes: ["userId"],
                transaction,
              });
              const eligible = await eligibleCalendarAttendees(
                server.id,
                channel.id,
                attendees.map((row: any) => row.userId),
                transaction,
              );
              // The notice names who is coming, as personal reminders go to: the
              // creator and those who accepted, not everyone who was asked.
              const responses = new Map<number, CalendarAttendanceStatus>(
                (
                  await CalendarInvitation.findAll({
                    where: { eventId: event.id },
                    attributes: ["userId", "status"],
                    transaction,
                  })
                ).map((row) => [row.userId, row.status]),
              );
              const mentions = eligible
                .filter((userId) => calendarRemindersApply(event, userId, responses.get(userId)))
                .map((userId) => `<@user:${userId}>`)
                .join(" ");
              // A user-supplied event title must not turn this server-authored
              // notice into an @everyone/role mention with elevated authority.
              const name = event.name.replace(/@/g, "@\u200b");
              const minutes = Math.ceil((startsAt - now) / 60_000);
              const start = new Date(startsAt)
                .toISOString()
                .replace("T", " ")
                .replace(/\.\d{3}Z$/, " UTC");
              const created = await MessageService.createServerEvent(
                {
                  channelId: channel.id,
                  systemType: "calendar_event_reminder",
                  content: `Event reminder: ${name} starts in ${minutes} minute${minutes === 1 ? "" : "s"} (${start}).${mentions ? ` ${mentions}` : ""}`,
                },
                transaction,
              );
              await event.update({ channelReminderSentAt: new Date(now) }, { transaction });
              return { id: created.id, channelId: channel.id };
            });
            if (!delivery) return;
            const message = await MessageService.getByIdWithAuthor(delivery.id);
            if (message)
              await SocketService.emitToChannel(delivery.channelId, SocketEventType.CHANNEL_MESSAGE_ADDED, {
                message,
              });
            // No push queue here: this shared history entry must not bypass an
            // attendee's reminder opt-out, lead time or personal snooze choice.
          });
        } catch (error) {
          appLogger.warn("[calendar] could not post channel reminder", {
            eventId: candidate.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }
}
