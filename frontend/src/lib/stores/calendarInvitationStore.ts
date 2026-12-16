import {
  api,
  SocketEventType,
  toApiErrorResponse,
  type CalendarAttendanceStatus,
  type ICalendarInvitation,
} from "@refract-chat/sdk";
import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { calendarStore } from "./calendarStore.ts";
import { fetchScheduler, RESOURCES } from "./fetchScheduler.ts";

export interface CalendarInvitationState {
  invitations: ICalendarInvitation[];
  unreadCount: number;
  loading: boolean;
  loaded: boolean;
  error: string | null;
}
const INITIAL: CalendarInvitationState = {
  invitations: [],
  unreadCount: 0,
  loading: false,
  loaded: false,
  error: null,
};
const entries = createKeyedStore<"all", CalendarInvitationState>();
const get = () => entries.get("all") ?? INITIAL;
let userId: number | null = null;
let revision = 0;
let pending: Promise<void> | null = null;

/** something they list changed: an answer already on its way is out of date, and one read follows a burst */
function scheduleRefresh() {
  revision++;
  fetchScheduler.invalidate(RESOURCES.calendarInvitations);
}

function load(force = false): Promise<void> {
  if (userId === null) return Promise.resolve();
  if (pending && !force) return pending;
  const generation = entries.generation;
  const request = ++revision;
  entries.set("all", { ...get(), loading: true, error: null });
  const promise = api.calendar
    .invitations()
    .then(
      (result) => {
        if (entries.generation !== generation || revision !== request) return;
        entries.set("all", {
          invitations: result.invitations,
          unreadCount: result.unreadCount,
          loading: false,
          loaded: true,
          error: null,
        });
      },
      (error) => {
        if (entries.generation !== generation || revision !== request) return;
        entries.set("all", {
          ...get(),
          loading: false,
          error: toApiErrorResponse(error).message || "Event invitations could not be loaded.",
        });
      },
    )
    .finally(() => {
      if (pending === promise) pending = null;
    });
  pending = promise;
  return promise;
}

async function respond(id: number, status: Exclude<CalendarAttendanceStatus, "pending">) {
  const generation = entries.generation;
  const { invitation } = await api.calendar.respondToInvitation(id, status);
  if (entries.generation !== generation) return;
  calendarStore.invalidate(invitation.event.serverId);
  revision++;
  const held = get();
  const previous = held.invitations.find((item) => item.id === id);
  entries.set("all", {
    ...held,
    loading: false,
    invitations: held.invitations.map((item) => (item.id === id ? invitation : item)),
    unreadCount: Math.max(0, held.unreadCount - (previous && !previous.readAt && invitation.readAt ? 1 : 0)),
  });
  await load(true);
}

async function markRead(id?: number) {
  const generation = entries.generation;
  // Preserve new invitations arriving while a bulk acknowledgement is in flight.
  const ids = new Set(id === undefined ? get().invitations.map((item) => item.id) : [id]);
  if (id === undefined) await api.calendar.markInvitationsRead();
  else await api.calendar.markInvitationRead(id);
  if (entries.generation !== generation) return;
  revision++;
  const held = get();
  const affected = held.invitations.filter((item) => ids.has(item.id) && !item.readAt).length;
  entries.set("all", {
    ...held,
    loading: false,
    invitations: held.invitations.map((item) =>
      ids.has(item.id) ? { ...item, readAt: item.readAt ?? new Date().toISOString() } : item,
    ),
    unreadCount: Math.max(0, held.unreadCount - affected),
  });
  await load(true);
}

// also invalidated by lib/stores/channelStore when this user's access to a server changes
fetchScheduler.register(RESOURCES.calendarInvitations, () => load(true), { delay: 100 });

export const calendarInvitationStore = {
  subscribe: entries.subscribe,
  get,
  load,
  respond,
  markRead,
  events(session: StoreSession) {
    userId = session.userId;
    if (userId !== null) void load();
    return {
      connect: () => {
        void load(true);
      },
      [SocketEventType.CALENDAR_INVITATIONS_UPDATED]: scheduleRefresh,
      [SocketEventType.CALENDAR_UPDATED]: scheduleRefresh,
      [SocketEventType.SERVER_MEMBER_LEFT]: scheduleRefresh,
      // invitations name their server
      [SocketEventType.SERVER_UPDATED]: scheduleRefresh,
      [SocketEventType.SERVER_DELETED]: scheduleRefresh,
    };
  },
  clear() {
    fetchScheduler.cancel(RESOURCES.calendarInvitations);
    userId = null;
    revision++;
    pending = null;
    entries.clear();
  },
};
