import type { CalendarAttendanceStatus } from "./types/calendar.js";
import type { IClientPreferences } from "./types/const.js";

export const DEFAULT_CALENDAR_REMINDER_MINUTES = 15;
export const MIN_CALENDAR_REMINDER_MINUTES = 1;
export const MAX_CALENDAR_REMINDER_MINUTES = 7 * 24 * 60;
export const CALENDAR_SNOOZE_MINUTES = 5;

/** Calendars are opt-in per server. Missing or malformed configuration leaves them off. */
export function getServerCalendarsEnabled(config: string | null | undefined): boolean {
  try {
    return JSON.parse(config || "{}")?.calendarsEnabled === true;
  } catch {
    return false;
  }
}

/** The client and reminder worker use the same defaults for old or malformed preferences. */
export function resolveCalendarReminderPreferences(preferences?: Partial<IClientPreferences> | null): {
  enabled: boolean;
  minutes: number;
} {
  const minutes = preferences?.calendarReminderMinutes;
  return {
    enabled: preferences?.calendarRemindersEnabled !== false,
    minutes:
      typeof minutes === "number" &&
      Number.isSafeInteger(minutes) &&
      minutes >= MIN_CALENDAR_REMINDER_MINUTES &&
      minutes <= MAX_CALENDAR_REMINDER_MINUTES
        ? minutes
        : DEFAULT_CALENDAR_REMINDER_MINUTES,
  };
}

/** The answers to an invitation, as their buttons are worded on every client. */
export const CALENDAR_RESPONSE_ACTIONS: Record<Exclude<CalendarAttendanceStatus, "pending">, string> = {
  accepted: "Accept",
  tentative: "Tentative",
  declined: "Decline",
};

/** What an attendee has answered, as it reads beside their name. */
export const CALENDAR_ATTENDANCE_LABELS: Record<CalendarAttendanceStatus, string> = {
  pending: "Not responded",
  accepted: "Accepted",
  tentative: "Tentative",
  declined: "Not attending",
};

/**
 * Whether someone is reminded before an event starts: its creator, who is
 * taken to be going, and invitees who accepted. Nobody is reminded of an
 * event they have not said they will attend.
 */
export function calendarRemindersApply(
  event: { createdBy: number },
  userId: number,
  response: CalendarAttendanceStatus | null | undefined,
): boolean {
  return event.createdBy === userId || response === "accepted";
}

/** Whole minutes until an event starts, never less than one: "starts in 15 minutes". */
export function calendarMinutesUntil(startsAt: string | number | Date, now = Date.now()): number {
  return Math.max(1, Math.ceil((new Date(startsAt).getTime() - now) / 60_000));
}

/** How much of the calendar a view shows at once. */
export type CalendarViewRange = "day" | "week" | "month";

/** Calendar arithmetic uses local dates, so DST changes never shift a day. Weeks start on Monday. */
export function calendarPeriod(date: Date, range: CalendarViewRange) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (range === "month") start.setDate(1);
  if (range !== "day") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start);
  end.setDate(end.getDate() + (range === "day" ? 1 : range === "week" ? 7 : 42));
  const days: Date[] = [];
  for (const day = new Date(start); day < end; day.setDate(day.getDate() + 1)) days.push(new Date(day));
  return { start, end, days };
}

export function moveCalendarDate(date: Date, range: CalendarViewRange, direction: number): Date {
  if (range === "month") return new Date(date.getFullYear(), date.getMonth() + direction, 1);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + direction * (range === "week" ? 7 : 1));
}

export function localDateValue(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function localTimeValue(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Overlapping chains share one column count; a free column can be reused at an exact end boundary. */
export function calendarEventLanes(events: readonly { id: number; startsAt: string; endsAt: string }[]) {
  const result = new Map<number, { lane: number; lanes: number }>();
  let group: { id: number; lane: number }[] = [];
  let laneEnds: number[] = [];
  let groupEnd = -Infinity;
  const finish = () => {
    for (const entry of group) result.set(entry.id, { lane: entry.lane, lanes: laneEnds.length });
    group = [];
    laneEnds = [];
  };
  const sorted = [...events].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id - b.id);
  for (const event of sorted) {
    const start = Date.parse(event.startsAt),
      end = Date.parse(event.endsAt);
    if (start >= groupEnd) {
      finish();
      groupEnd = -Infinity;
    }
    let lane = laneEnds.findIndex((previousEnd) => previousEnd <= start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = end;
    groupEnd = Math.max(groupEnd, end);
    group.push({ id: event.id, lane });
  }
  finish();
  return result;
}

export function eventOccursOn(
  event: { startsAt: string; endsAt: string | null; allDay?: boolean },
  date: Date,
): boolean {
  if (event.allDay) {
    const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Date.parse(event.startsAt) <= day && Date.parse(event.endsAt!) > day;
  }
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  const start = Date.parse(event.startsAt);
  const end = event.endsAt ? Date.parse(event.endsAt) : start;
  return start < next.getTime() && (end > date.getTime() || start === date.getTime());
}

/** A day's events in the order a calendar lists them: all-day first, then by start. */
export function calendarEventsOn<T extends { startsAt: string; endsAt: string | null; allDay?: boolean }>(
  events: readonly T[],
  date: Date,
): T[] {
  return events
    .filter((event) => eventOccursOn(event, date))
    .sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

/** The last calendar date an all-day event covers; its stored end is the exclusive midnight after. */
export function calendarAllDayLastDate(event: { endsAt: string }): string {
  return new Date(Date.parse(event.endsAt) - 86400000).toISOString().slice(0, 10);
}

/** A "YYYY-MM-DD" date as that day's midnight here. */
export function localDateFromValue(value: string): Date {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, day);
}

/**
 * When an event starts, for putting it in order beside others. An all-day
 * event is a calendar date wherever it is read, so it starts at that date's
 * midnight here rather than at its stored UTC one.
 */
export function calendarEventStartTime(event: { startsAt: string; allDay?: boolean }): number {
  return event.allDay ? localDateFromValue(event.startsAt).getTime() : Date.parse(event.startsAt);
}

/** Whether an event is under way or over: an all-day one from the start of its first date here. */
export function calendarEventHasStarted(event: { startsAt: string; allDay?: boolean }, now = new Date()): boolean {
  return calendarEventStartTime(event) <= now.getTime();
}

/**
 * Whether an event can still be changed: only until it starts. One under way or
 * over is a record of what happened, and can only be deleted. Clients ask this
 * to offer editing; the server refuses the change itself.
 */
export function calendarEventCanBeEdited(event: { startsAt: string; allDay?: boolean }, now = new Date()): boolean {
  return !calendarEventHasStarted(event, now);
}

/** What someone is told about an event `calendarEventCanBeEdited` refuses. */
export const CALENDAR_EVENT_LOCKED_MESSAGE = "This event has already started, so it can only be deleted, not changed.";

/** Whether an event is over: a timed one at its end, an all-day one once its last date has passed here. */
export function calendarEventHasEnded(event: { endsAt: string; allDay?: boolean }, now = new Date()): boolean {
  if (event.allDay) return calendarAllDayLastDate(event) < localDateValue(now);
  return Date.parse(event.endsAt) <= now.getTime();
}

/** Whole days from today to the day an event starts: 0 today, 1 tomorrow, -1 yesterday. */
export function calendarDaysUntil(event: { startsAt: string; allDay?: boolean }, now = new Date()): number {
  const start = new Date(calendarEventStartTime(event));
  // counted between dates rather than hours, so a clock change never loses a day
  return Math.round(
    (Date.UTC(start.getFullYear(), start.getMonth(), start.getDate()) -
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) /
      86400000,
  );
}

/**
 * Events in the order they happen, and where now falls among them: `next` is
 * the first that has not ended, the last one when all have, and -1 for none.
 * Earlier events are before it and later ones after, for paging through.
 */
export function orderCalendarEvents<T extends { id: number; startsAt: string; endsAt: string; allDay?: boolean }>(
  events: readonly T[],
  now = new Date(),
): { events: T[]; next: number } {
  const ordered = [...events].sort((a, b) => calendarEventStartTime(a) - calendarEventStartTime(b) || a.id - b.id);
  const next = ordered.findIndex((event) => !calendarEventHasEnded(event, now));
  return { events: ordered, next: next === -1 ? ordered.length - 1 : next };
}

/** What an event form holds: dates as "YYYY-MM-DD" and times as "HH:MM", as their inputs give them. */
export interface ICalendarEventDraftTimes {
  allDay: boolean;
  startDate: string;
  startTime: string;
  /** Blank means the event ends on the day it starts. */
  endDate: string;
  endTime: string;
}

/** "incomplete": a date or time is missing or is not one. "order": the end is not after the start. */
export type CalendarEventTimesError = "incomplete" | "order";

export type CalendarEventTimes =
  { ok: true; startsAt: string; endsAt: string } | { ok: false; error: CalendarEventTimesError };

function dateParts(value: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  // 31 February would otherwise roll into March
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? [year, month, day]
    : null;
}

function timeParts(value: string): [number, number] | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value);
  if (!match) return null;
  const [hours, minutes] = match.slice(1).map(Number);
  return hours < 24 && minutes < 60 ? [hours, minutes] : null;
}

/**
 * The timestamps an event form's dates and times stand for. Timed events are
 * read in the device's timezone; all-day events are UTC dates whose end is the
 * midnight after their last day. Built from numbers rather than parsed from a
 * string, so every JavaScript engine reads them the same way.
 */
export function calendarEventTimes(draft: ICalendarEventDraftTimes): CalendarEventTimes {
  const startDay = dateParts(draft.startDate);
  if (!startDay) return { ok: false, error: "incomplete" };
  const endDay = draft.endDate ? dateParts(draft.endDate) : startDay;
  if (draft.allDay) {
    if (!endDay) return { ok: false, error: "order" };
    const start = Date.UTC(startDay[0], startDay[1] - 1, startDay[2]);
    const end = Date.UTC(endDay[0], endDay[1] - 1, endDay[2] + 1);
    if (end <= start) return { ok: false, error: "order" };
    return { ok: true, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
  }
  const startTime = timeParts(draft.startTime);
  const endTime = timeParts(draft.endTime);
  if (!startTime || !endTime) return { ok: false, error: "incomplete" };
  if (!endDay) return { ok: false, error: "order" };
  const start = new Date(startDay[0], startDay[1] - 1, startDay[2], startTime[0], startTime[1]);
  const end = new Date(endDay[0], endDay[1] - 1, endDay[2], endTime[0], endTime[1]);
  if (end <= start) return { ok: false, error: "order" };
  return { ok: true, startsAt: start.toISOString(), endsAt: end.toISOString() };
}

/** What to tell someone whose event form `calendarEventTimes` refused. */
export const CALENDAR_EVENT_TIME_ERRORS: Record<CalendarEventTimesError, string> = {
  incomplete: "Enter a name and date, plus start and end times unless this is an all-day event.",
  order: "The end must be after the start. Choose another end date for an overnight event.",
};

/** A saved event as the dates and times its form edits. */
export function calendarEventDraftTimes(event: {
  startsAt: string;
  endsAt: string;
  allDay: boolean;
}): ICalendarEventDraftTimes {
  if (event.allDay) {
    return {
      allDay: true,
      startDate: event.startsAt.slice(0, 10),
      startTime: "",
      endDate: calendarAllDayLastDate(event),
      endTime: "",
    };
  }
  const start = new Date(event.startsAt);
  const end = new Date(event.endsAt);
  return {
    allDay: false,
    startDate: localDateValue(start),
    startTime: localTimeValue(start),
    endDate: localDateValue(end),
    endTime: localTimeValue(end),
  };
}
