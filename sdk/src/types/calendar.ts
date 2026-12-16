import type { IMedia } from "./api.base.js";
import type { IApiResponse } from "./api.response.js";

export type CalendarAttendanceStatus = "pending" | "accepted" | "tentative" | "declined";

/** Each server owns one calendar. Events always belong directly to that server. */
export interface ICalendarEvent {
  id: number;
  serverId: number;
  createdBy: number;
  name: string;
  banner: IMedia | null;
  /** Absolute timestamps, displayed in the viewer's local timezone. */
  startsAt: string;
  endsAt: string;
  /** All-day bounds are UTC midnight dates with an exclusive end, not viewer-local instants. */
  allDay: boolean;
  description: string | null;
  /** The OpenStreetMap link produced by the existing location picker. */
  location: string | null;
  /** Hidden from viewers who cannot access the linked channel. */
  channelId: number | null;
  attendeeIds: number[];
  /** An invited attendee is pending until they respond; an attending creator is accepted. */
  attendeeResponses?: Record<number, CalendarAttendanceStatus>;
  createdAt: string;
  updatedAt: string;
}

export interface ICreateCalendarEvent {
  name: string;
  startsAt: string;
  endsAt: string;
  allDay?: boolean;
  banner?: number | null;
  description?: string | null;
  location?: string | null;
  channelId?: number | null;
  attendeeIds?: number[];
}

export type IUpdateCalendarEvent = Partial<ICreateCalendarEvent>;

/** Half-open interval: events overlapping [from, to) are included. */
export interface ICalendarRange {
  from: string;
  to: string;
}

export interface ICalendarEventsResponse extends IApiResponse {
  events: ICalendarEvent[];
}

export interface ICalendarEventResponse extends IApiResponse {
  event: ICalendarEvent;
}

export interface ICalendarUnreadResponse extends IApiResponse {
  count: number;
  /** Newly created events remain unread until their individual detail view is opened. */
  eventIds: number[];
}

/** Private system notice, retained until acknowledged, snoozed or the event starts. */
export interface ICalendarReminder {
  id: number;
  userId: number;
  serverId: number;
  serverName: string;
  event: ICalendarEvent;
  dueAt: string;
  stage: "initial" | "snoozed";
  /** Only initial reminders with more than five minutes left may be snoozed. */
  canSnooze: boolean;
}

export interface ICalendarRemindersResponse extends IApiResponse {
  reminders: ICalendarReminder[];
}

export interface ICalendarUpdatedEvent {
  serverId: number;
  eventId: number;
  change: "created" | "updated" | "deleted";
}

export interface ICalendarReadUpdatedEvent {
  serverId: number;
  count: number;
  eventIds: number[];
}

export interface ICalendarRemindersUpdatedEvent {
  reminderId: number;
}

/** A private invitation created only when a person is newly added to an event. */
export interface ICalendarInvitation {
  id: number;
  event: ICalendarEvent;
  serverName: string;
  invitedBy: number;
  status: CalendarAttendanceStatus;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ICalendarInvitationsResponse extends IApiResponse {
  invitations: ICalendarInvitation[];
  unreadCount: number;
}

export interface ICalendarInvitationResponse extends IApiResponse {
  invitation: ICalendarInvitation;
}

/** Delivered privately to the recipient when their invitation inbox changes. */
export interface ICalendarInvitationsUpdatedEvent {
  invitationId?: number;
  /**
   * Set on a new invitation the recipient may be alerted to: they are not in
   * Do Not Disturb, their settings for the server and the event's channel
   * allow it, and they have not muted whoever sent it. Clients show their
   * notification for it; without this the invitation only joins the inbox.
   */
  notify?: boolean;
}
