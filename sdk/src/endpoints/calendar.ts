import { RESTClient } from "../client.js";
import type {
  IApiResponse,
  ICalendarEventResponse,
  ICalendarEventsResponse,
  ICalendarRange,
  ICalendarRemindersResponse,
  ICalendarUnreadResponse,
  ICreateCalendarEvent,
  IUpdateCalendarEvent,
  CalendarAttendanceStatus,
  ICalendarInvitationsResponse,
  ICalendarInvitationResponse,
} from "../types/index.js";

/** The single calendar belonging to each server, and the current user's reminders. */
export class CalendarEndpoint {
  constructor(private client: RESTClient) {}

  async list(serverId: number, range: ICalendarRange): Promise<ICalendarEventsResponse> {
    const query = new URLSearchParams({ from: range.from, to: range.to });
    return this.client.get<ICalendarEventsResponse>(`/calendar/servers/${serverId}/events?${query}`);
  }

  async get(serverId: number, eventId: number): Promise<ICalendarEventResponse> {
    return this.client.get<ICalendarEventResponse>(`/calendar/servers/${serverId}/events/${eventId}`);
  }

  async create(serverId: number, input: ICreateCalendarEvent): Promise<ICalendarEventResponse> {
    return this.client.post<ICalendarEventResponse>(`/calendar/servers/${serverId}/events`, input);
  }

  async update(serverId: number, eventId: number, input: IUpdateCalendarEvent): Promise<ICalendarEventResponse> {
    return this.client.patch<ICalendarEventResponse>(`/calendar/servers/${serverId}/events/${eventId}`, input);
  }

  async remove(serverId: number, eventId: number): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/calendar/servers/${serverId}/events/${eventId}`);
  }

  async unread(serverId: number): Promise<ICalendarUnreadResponse> {
    return this.client.get<ICalendarUnreadResponse>(`/calendar/servers/${serverId}/unread`);
  }

  async markSeen(serverId: number, eventId: number): Promise<ICalendarUnreadResponse> {
    return this.client.post<ICalendarUnreadResponse>(`/calendar/servers/${serverId}/seen`, { eventId });
  }

  async pendingReminders(): Promise<ICalendarRemindersResponse> {
    return this.client.get<ICalendarRemindersResponse>("/calendar/reminders");
  }

  /** Remind this attendee again five minutes before the event starts. */
  async snoozeReminder(reminderId: number): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(`/calendar/reminders/${reminderId}/snooze`);
  }

  async dismissReminder(reminderId: number): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(`/calendar/reminders/${reminderId}/dismiss`);
  }

  async invitations(): Promise<ICalendarInvitationsResponse> {
    return this.client.get<ICalendarInvitationsResponse>("/calendar/invitations");
  }

  async respondToInvitation(
    invitationId: number,
    status: Exclude<CalendarAttendanceStatus, "pending">,
  ): Promise<ICalendarInvitationResponse> {
    return this.client.post<ICalendarInvitationResponse>(`/calendar/invitations/${invitationId}/respond`, { status });
  }

  async markInvitationRead(invitationId: number): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(`/calendar/invitations/${invitationId}/read`);
  }

  async markInvitationsRead(): Promise<IApiResponse> {
    return this.client.post<IApiResponse>("/calendar/invitations/read");
  }
}
