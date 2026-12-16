import { api, SocketEventType, type ICalendarUpdatedEvent, type ICalendarReadUpdatedEvent } from "@refract-chat/sdk";
import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { ALL, fetchScheduler, RESOURCES } from "./fetchScheduler.ts";

export interface CalendarState {
  count: number;
  eventIds: number[];
  loaded: boolean;
  revision: number;
}
export const EMPTY_CALENDAR: CalendarState = { count: 0, eventIds: [], loaded: false, revision: 0 };
const entries = createKeyedStore<number, CalendarState>();
const requests = new Map<number, number>();
const get = (id: number) => entries.get(id) ?? EMPTY_CALENDAR;

async function loadUnread(serverId: number) {
  const generation = entries.generation;
  const version = (requests.get(serverId) ?? 0) + 1;
  requests.set(serverId, version);
  try {
    const result = await api.calendar.unread(serverId);
    if (generation !== entries.generation || requests.get(serverId) !== version) return;
    entries.set(serverId, { ...get(serverId), count: result.count, eventIds: result.eventIds, loaded: true });
  } catch {
    // The calendar view reports loading errors; sidebar failures leave no fabricated badge.
  }
}

async function markSeen(serverId: number, eventId: number) {
  const generation = entries.generation;
  // A calendar visit does not consume badges: only details actually opened do.
  await api.calendar.markSeen(serverId, eventId);
  if (generation === entries.generation) await loadUnread(serverId);
}

function invalidate(serverId: number) {
  const previous = get(serverId);
  entries.set(serverId, { ...previous, revision: previous.revision + 1 });
  void loadUnread(serverId);
}

// lib/stores/channelStore invalidates a server's when this user's access to it
// changes; only a server whose badge is held is read again
fetchScheduler.register(RESOURCES.calendar, async (serverId) => {
  if (serverId !== ALL && entries.has(serverId)) invalidate(serverId);
});

export const calendarStore = {
  subscribe: entries.subscribe,
  get,
  loadUnread,
  markSeen,
  invalidate,
  events({ userId }: StoreSession) {
    return {
      [SocketEventType.CALENDAR_UPDATED]: (event: ICalendarUpdatedEvent) => {
        if (userId !== null && Number.isSafeInteger(event?.serverId)) invalidate(event.serverId);
      },
      [SocketEventType.CALENDAR_READ_UPDATED]: (event: ICalendarReadUpdatedEvent) => {
        if (userId === null || !Number.isSafeInteger(event?.serverId)) return;
        // Read changes may race a creation; ask for current state instead of restoring an old count.
        void loadUnread(event.serverId);
      },
      [SocketEventType.SERVER_MEMBER_LEFT]: (event: { serverId?: number; userId?: number }) => {
        const serverId = event?.serverId;
        if (userId === null || typeof serverId !== "number" || !Number.isSafeInteger(serverId)) return;
        if (event.userId === userId) {
          // A response started before departure must not restore the removed server's badge.
          requests.set(serverId, (requests.get(serverId) ?? 0) + 1);
          entries.delete(serverId);
        } else {
          // Account deletion also removes attendees, and publishes this membership event.
          invalidate(serverId);
        }
      },
      connect: () => entries.keys().forEach(invalidate),
    };
  },
  clear() {
    fetchScheduler.cancel(RESOURCES.calendar);
    entries.clear();
    requests.clear();
  },
};
