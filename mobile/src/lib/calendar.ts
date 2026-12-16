import {
  CALENDAR_ATTENDANCE_LABELS,
  calendarAllDayLastDate,
  calendarDaysUntil,
  calendarEventHasEnded,
  calendarEventHasStarted,
  getServerCalendarsEnabled,
  localDateFromValue,
  type CalendarAttendanceStatus,
  type ICalendarEvent,
  type IServer,
} from "@refract-chat/sdk";

type EventTimes = Pick<ICalendarEvent, "startsAt" | "endsAt" | "allDay">;

/**
 * Calendars are each server's own choice. A server on another instance says
 * whether it has one, and keeps its events: they are asked of it through ours.
 */
export function serverHasCalendar(server: IServer | null | undefined): server is IServer {
  return !!server && getServerCalendarsEnabled(server.config);
}

/** How far either side of a day the event cards reach; the server lists at most a year at once. */
export const CALENDAR_CARD_REACH_DAYS = 180;

/** The stretch of time the event cards cover around a day. */
export function calendarCardWindow(anchor: Date): { from: Date; to: Date } {
  const from = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - CALENDAR_CARD_REACH_DAYS);
  const to = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + CALENDAR_CARD_REACH_DAYS);
  return { from, to };
}

const clock = (value: Date) => value.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function dayName(date: Date, now: Date): string {
  return date.toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** An event's hours for a list that already says which day it is. */
export function formatEventHours(event: EventTimes): string {
  if (event.allDay) return "All day";
  return `${clock(new Date(event.startsAt))} – ${clock(new Date(event.endsAt))}`;
}

/** When an event is, in full: its day or days, and its hours unless it lasts all day. */
export function formatEventWhen(event: EventTimes, now = new Date()): string {
  if (event.allDay) {
    const first = localDateFromValue(event.startsAt);
    const last = localDateFromValue(calendarAllDayLastDate(event));
    const days =
      first.getTime() === last.getTime() ? dayName(first, now) : `${dayName(first, now)} – ${dayName(last, now)}`;
    return `${days} · All day`;
  }
  const start = new Date(event.startsAt);
  const end = new Date(event.endsAt);
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  return sameDay
    ? `${dayName(start, now)}, ${clock(start)} – ${clock(end)}`
    : `${dayName(start, now)}, ${clock(start)} – ${dayName(end, now)}, ${clock(end)}`;
}

export type EventTiming = { state: "now" | "upcoming" | "past"; label: string };

/** How an event stands against today: under way, how soon, or how long ago. */
export function eventTiming(event: EventTimes, now = new Date()): EventTiming {
  const days = calendarDaysUntil(event, now);
  if (calendarEventHasEnded(event, now)) {
    return {
      state: "past",
      label: days >= 0 ? "Earlier today" : days === -1 ? "Yesterday" : `${-days} days ago`,
    };
  }
  if (calendarEventHasStarted(event, now)) return { state: "now", label: event.allDay ? "Today" : "Happening now" };
  return { state: "upcoming", label: days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days` };
}

/** What an attendee has answered, as every client words it. */
export const ATTENDANCE_LABELS = CALENDAR_ATTENDANCE_LABELS;

/** "2 accepted · 1 tentative": how an event's attendees have answered, leaving out answers nobody gave. */
export function attendanceSummary(event: Pick<ICalendarEvent, "attendeeIds" | "attendeeResponses">): string {
  const counts: Record<CalendarAttendanceStatus, number> = { accepted: 0, tentative: 0, declined: 0, pending: 0 };
  for (const userId of event.attendeeIds) counts[event.attendeeResponses?.[userId] ?? "pending"]++;
  return (Object.keys(counts) as CalendarAttendanceStatus[])
    .filter((status) => counts[status] > 0)
    .map((status) => `${counts[status]} ${ATTENDANCE_LABELS[status].toLowerCase()}`)
    .join(" · ");
}

/** A form's "YYYY-MM-DD" as a date to read: "Tue 24 Nov 2026". */
export function formatDateValue(value: string): string {
  return localDateFromValue(value).toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** A form's "HH:MM" as this phone writes times: "6:30 pm" or "18:30". */
export function formatTimeValue(value: string): string {
  const [hours, minutes] = value.split(":").map(Number);
  return clock(new Date(2000, 0, 1, hours, minutes));
}

/** Hours and minutes as a form's "HH:MM". */
export function timeValue(hours: number, minutes: number): string {
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** The month a calendar shows, as its heading: "November 2026". */
export function formatMonth(date: Date): string {
  return date.toLocaleDateString([], { month: "long", year: "numeric" });
}

/** A day as a calendar's list heading: "Tuesday 24 November". */
export function formatLongDay(date: Date, now = new Date()): string {
  return date.toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}
