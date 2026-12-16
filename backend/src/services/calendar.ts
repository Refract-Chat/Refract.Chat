import { Op, Transaction } from "sequelize";
import {
  calendarRemindersApply,
  CALENDAR_EVENT_LOCKED_MESSAGE,
  getServerCalendarsEnabled,
  resolveCalendarReminderPreferences,
  parseOpenStreetMapLocation,
  MediaType,
  SocketEventType,
  type ICalendarEvent,
  type ICalendarReminder,
  type ICalendarInvitation,
  type CalendarAttendanceStatus,
} from "@refract-chat/sdk";
import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";
import { transformMediaObject } from "../lib/media";
import { withLock } from "../redis/locks";
import { appLogger } from "../middleware/logging";
import PermissionService from "./permission";
import MediaService from "./media";
import SocketService from "./socket";
import CalendarChannelReminderService from "./calendarChannelReminder";
import { calendarAlertsAllowed } from "./calendarAlerts";
import { eligibleCalendarAttendees } from "./calendarAttendees";
import PushService from "./push";

const {
  CalendarEvent,
  CalendarReminder,
  CalendarRead,
  CalendarInvitation,
  Server,
  ServerMember,
  User,
  Channel,
  Media,
} = database;
const MAX_ATTENDEES = 500;
const MAX_RANGE_MS = 367 * 86400_000;
const MAX_REMINDER_MS = 10080 * 60_000;
const invalid = (message: string) => new ApplicationError("invalid_parameters", message);
const notFound = () => new ApplicationError("not_found", "Calendar event not found.", 404);
const LOCKED = CALENDAR_EVENT_LOCKED_MESSAGE;
/**
 * An event under way or over can be deleted but no longer changed. A timed
 * event starts at one instant. An all-day event is a calendar date, which
 * begins at a different instant in every timezone: clients lock it from
 * midnight where they are, and the server from when that date has begun
 * everywhere (UTC-12), so it never refuses an edit a client rightly offered.
 */
const hasStarted = (event: { startsAt: Date | string; allDay?: boolean }, now = Date.now()) =>
  new Date(event.startsAt).getTime() + (event.allDay ? 12 * 3600_000 : 0) <= now;
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
type CalendarIncludes = {
  attendees: Map<number, number[]>;
  banners: Map<number, any>;
  visibleChannels: Set<number>;
  responses: Map<number, Map<number, CalendarAttendanceStatus>>;
};

function positiveId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function date(value: unknown, label: string): Date {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    throw invalid(`${label} must be a date and time with a timezone.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw invalid(`${label} is not a valid date.`);
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw invalid(`${label} is not a valid date.`);
  }
  return parsed;
}

function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > max) throw invalid(`${label} must be text up to ${max} characters.`);
  return value.trim() || null;
}

export default class CalendarService {
  static async requireCalendar(serverId: number, userId: number, transaction?: Transaction) {
    if (!positiveId(serverId)) throw invalid("Invalid server ID.");
    const [server, membership] = await Promise.all([
      Server.findByPk(serverId, { transaction }),
      ServerMember.findOne({ where: { serverId, userId }, transaction }),
    ]);
    if (!server || !membership) throw new ApplicationError("server_not_found", "Server not found.", 404);
    if (server.instanceId || !getServerCalendarsEnabled(server.config)) {
      throw new ApplicationError("not_found", "This server's calendar is not enabled.", 404);
    }
    return { server, membership };
  }

  private static async serialize(
    row: any,
    userId: number,
    transaction?: Transaction,
    included?: CalendarIncludes,
  ): Promise<ICalendarEvent> {
    const attendeeIds = included
      ? (included.attendees.get(row.id) ?? [])
      : (await CalendarReminder.findAll({ where: { eventId: row.id }, attributes: ["userId"], transaction })).map(
          (item) => item.userId,
        );
    const banner = row.banner
      ? included
        ? included.banners.get(row.banner)
        : await Media.findByPk(row.banner, { transaction })
      : null;
    const responses = included
      ? included.responses.get(row.id)
      : new Map<number, CalendarAttendanceStatus>(
          (
            await CalendarInvitation.findAll({
              where: { eventId: row.id },
              attributes: ["userId", "status"],
              transaction,
            })
          ).map((invitation) => [invitation.userId, invitation.status]),
        );
    // An event is server-wide; a channel association must not reveal a hidden channel.
    const channelId =
      row.channelId &&
      (included
        ? included.visibleChannels.has(row.channelId)
        : await PermissionService.checkUserHasAllChannelPermissions(row.channelId, userId, "view_channel"))
        ? row.channelId
        : null;
    return {
      id: row.id,
      serverId: row.serverId,
      createdBy: row.createdBy,
      name: row.name,
      banner: transformMediaObject(banner),
      startsAt: new Date(row.startsAt).toISOString(),
      endsAt: new Date(row.endsAt).toISOString(),
      allDay: !!row.allDay,
      description: row.description,
      location: row.location,
      channelId,
      attendeeIds,
      attendeeResponses: Object.fromEntries(
        attendeeIds.map((id) => [id, id === row.createdBy ? "accepted" : (responses?.get(id) ?? "pending")]),
      ),
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  static async list(serverId: number, userId: number, fromValue: unknown, toValue: unknown) {
    await this.requireCalendar(serverId, userId);
    const from = date(fromValue, "Range start"),
      to = date(toValue, "Range end");
    if (to <= from || to.getTime() - from.getTime() > MAX_RANGE_MS)
      throw invalid("Choose a calendar range up to one year.");
    const events = await CalendarEvent.findAll({
      where: { serverId, startsAt: { [Op.lt]: to }, endsAt: { [Op.gt]: from } },
      order: [
        ["startsAt", "ASC"],
        ["id", "ASC"],
      ],
      limit: 5001,
    });
    if (events.length > 5000) throw invalid("Too many events in this range. Choose a shorter calendar range.");
    if (!events.length) return [];
    // Range reads load associations once, rather than issuing several queries per calendar cell.
    const bannerIds = [...new Set(events.map((event) => event.banner).filter(positiveId))];
    const channelIds = [...new Set<number>(events.map((event) => event.channelId).filter(positiveId))];
    const [attendees, banners, channels, invitations] = await Promise.all([
      CalendarReminder.findAll({
        where: { eventId: events.map((event) => event.id) },
        attributes: ["eventId", "userId"],
      }),
      bannerIds.length ? Media.findAll({ where: { id: bannerIds } }) : [],
      Promise.all(
        channelIds.map(async (channelId) =>
          (await PermissionService.checkUserHasAllChannelPermissions(channelId, userId, "view_channel"))
            ? channelId
            : null,
        ),
      ),
      CalendarInvitation.findAll({
        where: { eventId: events.map((event) => event.id) },
        attributes: ["eventId", "userId", "status"],
      }),
    ]);
    const included: CalendarIncludes = {
      attendees: new Map(),
      banners: new Map(banners.map((banner) => [banner.id, banner])),
      visibleChannels: new Set(channels.filter(positiveId)),
      responses: new Map(),
    };
    for (const invitation of invitations) {
      const responses = included.responses.get(invitation.eventId) ?? new Map<number, CalendarAttendanceStatus>();
      responses.set(invitation.userId, invitation.status);
      included.responses.set(invitation.eventId, responses);
    }
    for (const attendee of attendees) {
      const ids = included.attendees.get(attendee.eventId) ?? [];
      ids.push(attendee.userId);
      included.attendees.set(attendee.eventId, ids);
    }
    return Promise.all(events.map((row) => this.serialize(row, userId, undefined, included)));
  }

  static async get(serverId: number, userId: number, eventId: number) {
    await this.requireCalendar(serverId, userId);
    if (!positiveId(eventId)) throw invalid("Invalid event ID.");
    const event = await CalendarEvent.findOne({ where: { id: eventId, serverId } });
    if (!event) throw notFound();
    return this.serialize(event, userId);
  }

  private static async validate(serverId: number, userId: number, body: any, existing: any, transaction: Transaction) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("Give the event details.");
    const values: Record<string, any> = {};
    if (!existing || body.name !== undefined) {
      if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 128)
        throw invalid("Name is required, up to 128 characters.");
      values.name = body.name.trim();
    }
    if (!existing || body.startsAt !== undefined) values.startsAt = date(body.startsAt, "Start");
    if (!existing || body.endsAt !== undefined) values.endsAt = date(body.endsAt, "End");
    if (body.allDay !== undefined && typeof body.allDay !== "boolean") throw invalid("All day must be true or false.");
    values.allDay = body.allDay ?? existing?.allDay ?? false;
    const startsAt = values.startsAt ?? existing.startsAt,
      endsAt = values.endsAt ?? existing.endsAt;
    if (new Date(endsAt) <= new Date(startsAt)) throw invalid("End must be after the start.");
    if (values.allDay && [startsAt, endsAt].some((v) => new Date(v).getTime() % 86400_000 !== 0)) {
      throw invalid("All-day events use UTC midnight date boundaries, with an exclusive end date.");
    }
    for (const [key, max] of [
      ["description", 10000],
      ["location", 2048],
    ] as const) {
      if (body[key] !== undefined) values[key] = optionalText(body[key], key, max);
    }
    if (values.location && !parseOpenStreetMapLocation(values.location))
      throw invalid("Choose a valid OpenStreetMap location.");
    if (body.channelId !== undefined) {
      if (body.channelId !== null) {
        if (!positiveId(body.channelId)) throw invalid("Invalid channel ID.");
        const channel = await Channel.findOne({ where: { id: body.channelId, serverId }, transaction });
        if (
          !channel ||
          !(await PermissionService.checkUserHasAllChannelPermissions(channel.id, userId, "view_channel"))
        ) {
          throw invalid("Choose a channel you can view in this server.");
        }
      }
      values.channelId = body.channelId;
    }
    if (body.banner !== undefined) {
      if (body.banner !== null && body.banner !== existing?.banner) {
        if (!positiveId(body.banner)) throw invalid("Invalid banner ID.");
        const media = await MediaService.getOwnedMediaById(body.banner, userId, MediaType.SERVER_BANNER, [
          "pending",
          "linked",
        ]);
        if (!media) throw invalid("Choose a banner you uploaded.");
      }
      values.banner = body.banner;
    }
    let attendees: number[] | undefined;
    const effectiveChannelId = body.channelId !== undefined ? body.channelId : existing?.channelId;
    // Whoever creates an event is going to it: they join its attendees without
    // being chosen, and need no channel for that. Everyone else is picked from
    // a channel's members.
    const creatorId: number = existing?.createdBy ?? userId;
    const creatorAttends = async () =>
      existing
        ? !!(await CalendarReminder.count({ where: { eventId: existing.id, userId: creatorId }, transaction }))
        : !(await User.findByPk(creatorId, { attributes: ["isBot"], transaction }))?.isBot;
    if (!existing || body.attendeeIds !== undefined) {
      const given = body.attendeeIds === undefined ? [] : body.attendeeIds;
      if (!Array.isArray(given) || given.some((id) => !positiveId(id)) || new Set(given).size !== given.length) {
        throw invalid(`Choose up to ${MAX_ATTENDEES} different server members.`);
      }
      const others: number[] = given.filter((id) => id !== creatorId);
      if (others.length > MAX_ATTENDEES) throw invalid(`Choose up to ${MAX_ATTENDEES} different server members.`);
      if (others.length && !effectiveChannelId) throw invalid("Choose a channel before selecting attendees.");
      if (
        given.length &&
        effectiveChannelId &&
        !(await PermissionService.checkUserHasAllChannelPermissions(effectiveChannelId, userId, "view_channel"))
      ) {
        throw invalid("Choose a channel you can view before selecting attendees.");
      }
      // An edit with a channel takes the list as given, so the creator can step
      // out of their own event. Without a channel there is no list to leave.
      const creatorGoing = existing && effectiveChannelId ? given.includes(creatorId) : await creatorAttends();
      const ids = creatorGoing ? [creatorId, ...others] : others;
      if (effectiveChannelId) {
        const eligible = await eligibleCalendarAttendees(serverId, effectiveChannelId, ids, transaction);
        if (eligible.length !== ids.length)
          throw invalid("Attendees must be human server members who can view the selected channel.");
      }
      attendees = ids;
    } else if (body.channelId !== undefined && body.channelId !== existing.channelId) {
      // API callers may change only the channel. Never carry now-ineligible
      // attendees into the new channel; unrelated edits preserve legacy state.
      const previous = await CalendarReminder.findAll({
        where: { eventId: existing.id },
        attributes: ["userId"],
        transaction,
      });
      attendees = effectiveChannelId
        ? await eligibleCalendarAttendees(
            serverId,
            effectiveChannelId,
            previous.map((row) => row.userId),
            transaction,
          )
        : (await creatorAttends())
          ? [creatorId]
          : [];
    }
    return { values, attendees };
  }

  static async save(serverId: number, userId: number, body: unknown, eventId?: number) {
    return withLock(`calendar:${serverId}`, async () => {
      const result = await runTransaction(async (transaction) => {
        await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE });
        await this.requireCalendar(serverId, userId, transaction);
        const existing =
          eventId === undefined ? null : await CalendarEvent.findOne({ where: { id: eventId, serverId }, transaction });
        if (eventId !== undefined && !existing) throw notFound();
        if (existing && hasStarted(existing)) throw new ApplicationError("invalid_parameters", LOCKED, 409);
        const { values, attendees } = await this.validate(serverId, userId, body, existing, transaction);
        const scheduleChanged =
          !!existing &&
          (new Date(values.startsAt ?? existing.startsAt).getTime() !== new Date(existing.startsAt).getTime() ||
            values.allDay !== existing.allDay);
        if (scheduleChanged || (values.channelId !== undefined && values.channelId !== existing?.channelId))
          values.channelReminderSentAt = null;
        const previousBanner = existing?.banner;
        const event = existing
          ? await existing.update(values, { transaction })
          : await CalendarEvent.create({ ...values, serverId, createdBy: userId }, { transaction });
        const invitationChanges: Array<{ userId: number; invitationId: number; created?: boolean }> = [];
        if (attendees) {
          const before = await CalendarReminder.findAll({
            where: { eventId: event.id },
            attributes: ["userId"],
            transaction,
          });
          const beforeIds = new Set(before.map((row) => row.userId));
          const removed = await CalendarInvitation.findAll({
            where: { eventId: event.id, ...(attendees.length ? { userId: { [Op.notIn]: attendees } } : {}) },
            transaction,
          });
          for (const invitation of removed)
            invitationChanges.push({ userId: invitation.userId, invitationId: invitation.id });
          if (removed.length)
            await CalendarInvitation.destroy({ where: { id: removed.map((row) => row.id) }, transaction });
          await CalendarReminder.destroy({
            where: { eventId: event.id, ...(attendees.length ? { userId: { [Op.notIn]: attendees } } : {}) },
            transaction,
          });
          const retained = await CalendarReminder.findAll({
            where: { eventId: event.id },
            attributes: ["userId"],
            transaction,
          });
          const retainedIds = new Set(retained.map((row) => row.userId));
          await CalendarReminder.bulkCreate(
            attendees.filter((id) => !retainedIds.has(id)).map((userId) => ({ eventId: event.id, userId })),
            { transaction },
          );
          // Only actual additions get a fresh invitation. Existing RSVP and read state are untouched.
          for (const attendeeId of attendees.filter((id) => !beforeIds.has(id) && id !== event.createdBy)) {
            const invitation = await CalendarInvitation.create(
              { eventId: event.id, serverId, userId: attendeeId, invitedBy: userId },
              { transaction },
            );
            invitationChanges.push({ userId: attendeeId, invitationId: invitation.id, created: true });
          }
        }
        if (scheduleChanged)
          await CalendarReminder.update(
            { notifiedAt: null, snoozedUntil: null, dismissedAt: null },
            { where: { eventId: event.id }, transaction },
          );
        if (values.banner) await MediaService.markMedia([values.banner], "linked", transaction);
        if (previousBanner && values.banner !== undefined && values.banner !== previousBanner)
          await MediaService.markMedia([previousBanner], "removed", transaction);
        return {
          eventId: event.id,
          channelId: event.channelId as number | null,
          createdBy: event.createdBy,
          invitationChanges,
        };
      });
      for (const change of result.invitationChanges) {
        // A new invitation alerts its recipient only where their own settings
        // let it: clients notify on `notify`, and the same answer gates the push.
        const notify =
          !!change.created &&
          (await calendarAlertsAllowed(change.userId, { serverId, channelId: result.channelId }, [
            userId,
            result.createdBy,
          ]).catch(() => false));
        await SocketService.emitToUser(change.userId, SocketEventType.CALENDAR_INVITATIONS_UPDATED, {
          invitationId: change.invitationId,
          ...(notify ? { notify: true } : {}),
        });
        if (notify) PushService.queueEventInvitation(change.invitationId);
      }
      await SocketService.emitToServer(serverId, SocketEventType.CALENDAR_UPDATED, {
        serverId,
        eventId: result.eventId,
        change: eventId === undefined ? "created" : "updated",
      });
      return this.get(serverId, userId, result.eventId);
    });
  }

  static async remove(serverId: number, userId: number, eventId: number) {
    await withLock(`calendar:${serverId}`, async () => {
      const invitations = await runTransaction(async (transaction) => {
        await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE });
        await this.requireCalendar(serverId, userId, transaction);
        const event = await CalendarEvent.findOne({ where: { id: eventId, serverId }, transaction });
        if (!event) throw notFound();
        const invitations = await CalendarInvitation.findAll({
          where: { eventId },
          attributes: ["id", "userId"],
          transaction,
        });
        await CalendarInvitation.destroy({ where: { eventId }, transaction });
        await CalendarReminder.destroy({ where: { eventId }, transaction });
        await CalendarRead.destroy({ where: { eventId }, transaction });
        await event.destroy({ transaction });
        if (event.banner) await MediaService.markMedia([event.banner], "removed", transaction);
        return invitations;
      });
      for (const invitation of invitations)
        await SocketService.emitToUser(invitation.userId, SocketEventType.CALENDAR_INVITATIONS_UPDATED, {
          invitationId: invitation.id,
        });
      await SocketService.emitToServer(serverId, SocketEventType.CALENDAR_UPDATED, {
        serverId,
        eventId,
        change: "deleted",
      });
    });
  }

  static async unread(serverId: number, userId: number) {
    const { membership } = await this.requireCalendar(serverId, userId);
    const [events, reads] = await Promise.all([
      CalendarEvent.findAll({ where: { serverId, createdAt: { [Op.gte]: membership.createdAt } }, attributes: ["id"] }),
      CalendarRead.findAll({ where: { serverId, userId }, attributes: ["eventId"] }),
    ]);
    const seen = new Set(reads.map((row) => row.eventId));
    const eventIds = events.map((event) => event.id).filter((id) => !seen.has(id));
    return { count: eventIds.length, eventIds };
  }

  static async markSeen(serverId: number, userId: number, eventId: number) {
    return withLock(`calendar:${serverId}`, async () => {
      await runTransaction(async (transaction) => {
        await this.requireCalendar(serverId, userId, transaction);
        const event = await CalendarEvent.findOne({ where: { id: eventId, serverId }, transaction });
        if (!event) throw notFound();
        await CalendarRead.findOrCreate({ where: { serverId, userId, eventId }, transaction });
      });
      const unread = await this.unread(serverId, userId);
      await SocketService.emitToUser(userId, SocketEventType.CALENDAR_READ_UPDATED, { serverId, ...unread });
      return unread;
    });
  }

  private static async invitationContext(userId: number, invitationId: number, transaction?: Transaction) {
    const invitation = await CalendarInvitation.findOne({ where: { id: invitationId, userId }, transaction });
    if (!invitation) return null;
    const event = await CalendarEvent.findOne({
      where: { id: invitation.eventId, serverId: invitation.serverId },
      transaction,
    });
    if (!event || event.createdBy === userId) return null;
    const [server, attendee, eligible] = await Promise.all([
      Server.findByPk(event.serverId, { transaction }),
      CalendarReminder.findOne({ where: { eventId: event.id, userId }, transaction }),
      eligibleCalendarAttendees(event.serverId, event.channelId, [userId], transaction),
    ]);
    if (!server || server.instanceId || !getServerCalendarsEnabled(server.config) || !attendee || !eligible.length)
      return null;
    return { invitation, event, server, attendee };
  }

  private static async serializeInvitation(
    context: NonNullable<Awaited<ReturnType<typeof CalendarService.invitationContext>>>,
    userId: number,
  ): Promise<ICalendarInvitation> {
    const { invitation, event, server } = context;
    return {
      id: invitation.id,
      event: await this.serialize(event, userId),
      serverName: server.name,
      invitedBy: invitation.invitedBy,
      status: invitation.status,
      readAt: invitation.readAt ? new Date(invitation.readAt).toISOString() : null,
      createdAt: new Date(invitation.createdAt).toISOString(),
      updatedAt: new Date(invitation.updatedAt).toISOString(),
    };
  }

  static async invitations(userId: number) {
    const candidates = await CalendarInvitation.findAll({
      where: { userId },
      attributes: ["id", "serverId"],
      order: [["id", "DESC"]],
    });
    const invitations: ICalendarInvitation[] = [];
    const groups = new Map<number, number[]>();
    for (const candidate of candidates)
      groups.set(candidate.serverId, [...(groups.get(candidate.serverId) ?? []), candidate.id]);
    for (const [serverId, ids] of groups) {
      await withLock(`calendar:${serverId}`, async () => {
        for (const id of ids) {
          const context = await this.invitationContext(userId, id);
          if (context) invitations.push(await this.serializeInvitation(context, userId));
        }
      });
    }
    invitations.sort((a, b) => b.id - a.id);
    return { invitations, unreadCount: invitations.filter((invitation) => !invitation.readAt).length };
  }

  static async markInvitationsRead(userId: number, invitationId?: number) {
    // A snapshot protects invitations added while the inbox is being marked read.
    // Hidden/disabled invitations stay unread until the recipient can actually see them.
    const candidates = await CalendarInvitation.findAll({
      where: { userId, ...(invitationId === undefined ? { readAt: null } : { id: invitationId }) },
      attributes: ["id", "serverId"],
    });
    if (invitationId !== undefined && !candidates.length) throw notFound();
    const groups = new Map<number, number[]>();
    for (const candidate of candidates)
      groups.set(candidate.serverId, [...(groups.get(candidate.serverId) ?? []), candidate.id]);
    for (const [serverId, ids] of groups) {
      await withLock(`calendar:${serverId}`, async () => {
        for (const id of ids) {
          const context = await this.invitationContext(userId, id);
          if (!context) {
            if (invitationId !== undefined) throw notFound();
            continue;
          }
          if (!context.invitation.readAt) await context.invitation.update({ readAt: new Date() });
        }
      });
    }
    await SocketService.emitToUser(
      userId,
      SocketEventType.CALENDAR_INVITATIONS_UPDATED,
      invitationId === undefined ? {} : { invitationId },
    );
  }

  static async respondToInvitation(userId: number, invitationId: number, status: unknown) {
    if (status !== "accepted" && status !== "tentative" && status !== "declined")
      throw invalid("Choose accepted, tentative or declined.");
    const candidate = await CalendarInvitation.findOne({
      where: { id: invitationId, userId },
      attributes: ["serverId"],
    });
    if (!candidate) throw notFound();
    return withLock(`calendar:${candidate.serverId}`, async () => {
      const context = await runTransaction(async (transaction) => {
        await Server.findByPk(candidate.serverId, { transaction, lock: transaction.LOCK.UPDATE });
        const context = await this.invitationContext(userId, invitationId, transaction);
        if (!context) throw notFound();
        const wasAccepted = context.invitation.status === "accepted";
        await context.invitation.update({ status, readAt: context.invitation.readAt ?? new Date() }, { transaction });
        // Only people who accept are reminded. Accepting starts from a clean
        // slate, so a reminder already due is delivered at the next sweep.
        if (!wasAccepted && status === "accepted") {
          await context.attendee.update({ notifiedAt: null, snoozedUntil: null, dismissedAt: null }, { transaction });
        }
        return context;
      });
      await SocketService.emitToUser(userId, SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId });
      await SocketService.emitToUser(userId, SocketEventType.CALENDAR_REMINDERS_UPDATED, {
        reminderId: context.attendee.id,
      });
      await SocketService.emitToServer(candidate.serverId, SocketEventType.CALENDAR_UPDATED, {
        serverId: candidate.serverId,
        eventId: context.event.id,
        change: "updated",
      });
      return this.serializeInvitation(context, userId);
    });
  }

  private static async reminder(row: any, now: number): Promise<ICalendarReminder | null> {
    const event = await CalendarEvent.findByPk(row.eventId);
    if (!event || event.allDay || row.dismissedAt || new Date(event.startsAt).getTime() <= now) return null;
    // Whether it is due yet comes first: it is the cheapest question, and the
    // sweep asks it of every reminder in the coming week, most of them not yet due.
    const user = await User.findByPk(row.userId);
    if (!user || user.isBot) return null;
    let preferences = user.preferences;
    if (typeof preferences === "string") {
      try {
        preferences = JSON.parse(preferences);
      } catch {
        preferences = null;
      }
    }
    const prefs = resolveCalendarReminderPreferences(preferences);
    if (!prefs.enabled) return null;
    const start = new Date(event.startsAt).getTime();
    const due = row.snoozedUntil ? new Date(row.snoozedUntil).getTime() : start - prefs.minutes * 60_000;
    if (due > now) return null;
    // Reminders are for people who said they are coming: the creator, and invitees who accepted.
    const invitation = await CalendarInvitation.findOne({
      where: { eventId: event.id, userId: row.userId },
      attributes: ["status", "invitedBy"],
    });
    if (!calendarRemindersApply(event, row.userId, invitation?.status)) return null;
    // Do Not Disturb, the server's notification settings and muted people hold
    // a reminder back for as long as they apply; it is not claimed meanwhile.
    if (!(await calendarAlertsAllowed(row.userId, event, [event.createdBy, invitation?.invitedBy], now))) return null;
    // The creator attends an event that has no channel; leaving the server removes their row.
    const [server, eligible] = await Promise.all([
      Server.findByPk(event.serverId),
      event.channelId
        ? eligibleCalendarAttendees(event.serverId, event.channelId, [row.userId])
        : row.userId === event.createdBy
          ? [row.userId]
          : [],
    ]);
    if (!eligible.length || !server || server.instanceId || !getServerCalendarsEnabled(server.config)) return null;
    return {
      id: row.id,
      userId: row.userId,
      serverId: server.id,
      serverName: server.name,
      event: await this.serialize(event, row.userId),
      dueAt: new Date(due).toISOString(),
      stage: row.snoozedUntil ? "snoozed" : "initial",
      canSnooze: !row.snoozedUntil && start - 300_000 > now,
    };
  }

  private static candidates(userId: number | undefined, now: number, undelivered = false) {
    return CalendarReminder.findAll({
      where: {
        ...(userId === undefined ? {} : { userId }),
        dismissedAt: null,
        ...(undelivered ? { notifiedAt: null } : {}),
      },
      include: [
        {
          model: CalendarEvent,
          as: "event",
          required: true,
          where: { allDay: false, startsAt: { [Op.gt]: new Date(now), [Op.lte]: new Date(now + MAX_REMINDER_MS) } },
        },
      ],
      order: [["id", "ASC"]],
    });
  }

  static async pendingReminders(userId: number, now = Date.now()) {
    const result: ICalendarReminder[] = [];
    for (const candidate of await this.candidates(userId, now)) {
      await withLock(`calendar:${candidate.event.serverId}`, async () => {
        // A candidate may have been removed, snoozed or dismissed while the
        // initial query was in flight. Read its current state under the writer's lock.
        const row = await CalendarReminder.findOne({ where: { id: candidate.id, userId } });
        if (!row) return;
        const reminder = await this.reminder(row, now);
        if (reminder) result.push(reminder);
      });
    }
    return result;
  }

  static async actOnReminder(userId: number, reminderId: number, snooze: boolean, now = Date.now()) {
    const first = await CalendarReminder.findOne({
      where: { id: reminderId, userId },
      include: [{ model: CalendarEvent, as: "event", required: true }],
    });
    if (!first) throw notFound();
    await withLock(`calendar:${first.event.serverId}`, async () => {
      const row = await CalendarReminder.findOne({ where: { id: reminderId, userId } });
      if (!row) throw notFound();
      const reminder = await this.reminder(row, now);
      if (!reminder) throw notFound();
      if (snooze) {
        if (row.snoozedUntil) return;
        if (!reminder.canSnooze) throw invalid("This event starts in less than five minutes.");
        await row.update({
          snoozedUntil: new Date(new Date(reminder.event.startsAt).getTime() - 300_000),
          notifiedAt: null,
        });
      } else await row.update({ dismissedAt: new Date(now) });
      await SocketService.emitToUser(userId, SocketEventType.CALENDAR_REMINDERS_UPDATED, { reminderId });
    });
  }

  static async sweep(now = Date.now()) {
    for (const candidate of await this.candidates(undefined, now, true)) {
      await withLock(`calendar:${candidate.event.serverId}`, async () => {
        const row = await CalendarReminder.findByPk(candidate.id);
        if (!row || row.notifiedAt) return;
        const reminder = await this.reminder(row, now);
        if (!reminder) return;
        // Claim before emission; a crash is recovered through the durable pending endpoint.
        const [claimed] = await CalendarReminder.update(
          { notifiedAt: new Date(now) },
          { where: { id: row.id, notifiedAt: null, dismissedAt: null } },
        );
        if (!claimed) return;
        await SocketService.emitToUser(row.userId, SocketEventType.CALENDAR_REMINDER, reminder);
        // their phones too, when they are away from every other client
        PushService.queueEventReminder(reminder);
      });
    }
    await CalendarChannelReminderService.sweep(now);
  }

  static startSchedule() {
    if (timer) return;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        await this.sweep();
      } catch (error) {
        appLogger.error("[calendar] reminder sweep failed", { error });
      } finally {
        running = false;
      }
    };
    timer = setInterval(() => void run(), 15_000);
    timer.unref?.();
    void run();
  }

  /** Called under the server calendar lock, in the membership-removal transaction. */
  static async forgetMember(serverId: number, userId: number, transaction: Transaction) {
    const reminders = await CalendarReminder.findAll({
      where: { userId },
      attributes: ["id", "eventId"],
      include: [{ model: CalendarEvent, as: "event", attributes: [], required: true, where: { serverId } }],
      transaction,
    });
    const invitations = await CalendarInvitation.findAll({
      where: { serverId, userId },
      attributes: ["eventId"],
      transaction,
    });
    const eventIds = new Set<number>([
      ...reminders.map((reminder) => reminder.eventId),
      ...invitations.map((invitation) => invitation.eventId),
    ]);
    if (reminders.length)
      await CalendarReminder.destroy({ where: { id: reminders.map((reminder) => reminder.id) }, transaction });
    await CalendarInvitation.destroy({ where: { serverId, userId }, transaction });
    const reads = await CalendarRead.destroy({ where: { serverId, userId }, transaction });

    // Publish only committed cleanup. Preserve the event itself and every other attendee.
    transaction.afterCommit(async () => {
      const notifications: Promise<unknown>[] = [];
      if (invitations.length)
        notifications.push(SocketService.emitToUser(userId, SocketEventType.CALENDAR_INVITATIONS_UPDATED, {}));
      if (reminders.length)
        notifications.push(
          SocketService.emitToUser(userId, SocketEventType.CALENDAR_REMINDERS_UPDATED, {
            reminderId: reminders[0].id,
          }),
        );
      if (reads)
        notifications.push(
          SocketService.emitToUser(userId, SocketEventType.CALENDAR_READ_UPDATED, {
            serverId,
            count: 0,
            eventIds: [],
          }),
        );
      for (const eventId of eventIds)
        notifications.push(
          SocketService.emitToServer(serverId, SocketEventType.CALENDAR_UPDATED, {
            serverId,
            eventId,
            change: "updated",
          }),
        );
      if ((await Promise.allSettled(notifications)).some((result) => result.status === "rejected"))
        appLogger.warn("Calendar member cleanup notification unavailable", { serverId, userId });
    });
  }

  static async deleteForServer(serverId: number, transaction: Transaction): Promise<number[]> {
    const events = await CalendarEvent.findAll({ where: { serverId }, attributes: ["id", "banner"], transaction });
    const invitations = await CalendarInvitation.findAll({ where: { serverId }, attributes: ["userId"], transaction });
    await CalendarInvitation.destroy({ where: { serverId }, transaction });
    transaction.afterCommit(async () => {
      for (const userId of new Set<number>(invitations.map((row) => row.userId)))
        await SocketService.emitToUser(userId, SocketEventType.CALENDAR_INVITATIONS_UPDATED, {});
    });
    if (events.length)
      await CalendarReminder.destroy({ where: { eventId: events.map((event) => event.id) }, transaction });
    await CalendarRead.destroy({ where: { serverId }, transaction });
    await CalendarEvent.destroy({ where: { serverId }, transaction });
    return events.map((event) => event.banner).filter(positiveId);
  }
}
