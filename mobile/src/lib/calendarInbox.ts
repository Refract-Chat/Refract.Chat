import {
  api,
  calendarEventHasEnded,
  calendarEventStartTime,
  toApiErrorResponse,
  type CalendarAttendanceStatus,
  type ICalendarInvitation,
} from "@refract-chat/sdk";

/**
 * The account's event invitations, as the web keeps them in its inbox: one
 * list for the whole app, so an event's card, the list of invitations and the
 * count beside it always agree. `components/CalendarAlertsBridge` keeps it
 * current from the socket; screens read it with `hooks/useCalendarInbox`.
 */
export interface CalendarInboxState {
  invitations: ICalendarInvitation[];
  unreadCount: number;
  /** false until the list has been read once for this account */
  loaded: boolean;
  error: string | null;
}

const EMPTY: CalendarInboxState = { invitations: [], unreadCount: 0, loaded: false, error: null };
let state = EMPTY;
// answers from before a sign-out, or from an older read, must not land in the list
let account = 0;
let request = 0;
const listeners = new Set<() => void>();

function set(next: CalendarInboxState) {
  state = next;
  listeners.forEach((listener) => listener());
}

const unread = (invitations: ICalendarInvitation[]) => invitations.filter((invitation) => !invitation.readAt).length;

function replace(invitation: ICalendarInvitation) {
  const invitations = state.invitations.map((item) => (item.id === invitation.id ? invitation : item));
  set({ ...state, invitations, unreadCount: unread(invitations) });
}

export const calendarInbox = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: (): CalendarInboxState => state,

  /** Read the invitations again. A failure keeps what was held and says so. */
  async load(): Promise<void> {
    const forAccount = account;
    const current = ++request;
    try {
      const result = await api.calendar.invitations();
      if (forAccount !== account || current !== request) return;
      set({ invitations: result.invitations, unreadCount: result.unreadCount, loaded: true, error: null });
    } catch (cause) {
      if (forAccount !== account || current !== request) return;
      set({ ...state, error: toApiErrorResponse(cause).message || "Couldn't load your event invitations." });
    }
  },

  /** Answer an invitation. Answering also marks it read, as on the web. */
  async respond(invitationId: number, status: Exclude<CalendarAttendanceStatus, "pending">): Promise<void> {
    const forAccount = account;
    const { invitation } = await api.calendar.respondToInvitation(invitationId, status);
    if (forAccount !== account) return;
    // a read already on its way describes the list before this answer
    request++;
    replace(invitation);
  },

  /** An invitation whose event has been opened is no longer new. */
  async markRead(invitationId: number): Promise<void> {
    const held = state.invitations.find((item) => item.id === invitationId);
    if (!held || held.readAt) return;
    const forAccount = account;
    await api.calendar.markInvitationRead(invitationId);
    if (forAccount !== account) return;
    request++;
    const now = state.invitations.find((item) => item.id === invitationId);
    if (now) replace({ ...now, readAt: now.readAt ?? new Date().toISOString() });
  },

  /** Another account, or none: forget what was held for the last one. */
  reset(): void {
    account++;
    request++;
    set(EMPTY);
  },
};

/** The invitation this account holds for an event, when it was invited to it. */
export function invitationFor(inbox: CalendarInboxState, eventId: number): ICalendarInvitation | null {
  return inbox.invitations.find((invitation) => invitation.event.id === eventId) ?? null;
}

/** Invitations to events not yet over, the soonest first: the ones worth listing. */
export function currentInvitations(inbox: CalendarInboxState, now = new Date()): ICalendarInvitation[] {
  return inbox.invitations
    .filter((invitation) => !calendarEventHasEnded(invitation.event, now))
    .sort((a, b) => calendarEventStartTime(a.event) - calendarEventStartTime(b.event) || a.id - b.id);
}

/** How many of those still wait for an answer: the count shown beside the list. */
export function invitationsAwaitingAnswer(inbox: CalendarInboxState, now = new Date()): number {
  return currentInvitations(inbox, now).filter((invitation) => invitation.status === "pending").length;
}
