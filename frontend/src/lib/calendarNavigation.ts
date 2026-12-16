/** Open the server calendar from reminders and other app-wide surfaces. */
export const OPEN_CALENDAR_EVENT = "refract:open-calendar";

export interface CalendarDestination {
  serverId: number;
  eventId?: number;
  /** Each navigation can reopen the same event after its details were closed. */
  requestId?: number;
}

export function requestOpenCalendar(serverId: number, eventId?: number) {
  window.dispatchEvent(new CustomEvent<CalendarDestination>(OPEN_CALENDAR_EVENT, { detail: { serverId, eventId } }));
}
