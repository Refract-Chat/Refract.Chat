import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { CalendarEndpoint } from "../src/endpoints/calendar.js";
import {
  CALENDAR_ATTENDANCE_LABELS,
  CALENDAR_EVENT_TIME_ERRORS,
  CALENDAR_RESPONSE_ACTIONS,
  calendarAllDayLastDate,
  calendarDaysUntil,
  calendarMinutesUntil,
  calendarRemindersApply,
  calendarEventDraftTimes,
  calendarEventCanBeEdited,
  calendarEventHasEnded,
  calendarEventHasStarted,
  calendarEventTimes,
  calendarEventsOn,
  calendarPeriod,
  localDateFromValue,
  orderCalendarEvents,
  getServerCalendarsEnabled,
  resolveCalendarReminderPreferences,
} from "../src/calendar.js";
import { hasServerPermission } from "../src/permissions.js";
import { serverPermissions } from "../src/types/permissions.js";

describe("server calendar settings", () => {
  it("requires an explicit true flag without changing old server configs", () => {
    for (const config of [undefined, null, "", "{}", "{", "null", "[]", '{"calendarsEnabled":"true"}']) {
      assert.equal(getServerCalendarsEnabled(config), false, String(config));
    }
    assert.equal(getServerCalendarsEnabled('{"calendarsEnabled":true,"welcomeChannelId":12}'), true);
    assert.equal(getServerCalendarsEnabled('{"calendarsEnabled":false}'), false);
  });

  it("defaults reminders on fifteen minutes before the start and preserves opt-outs", () => {
    assert.deepEqual(resolveCalendarReminderPreferences(), { enabled: true, minutes: 15 });
    assert.deepEqual(resolveCalendarReminderPreferences(null), { enabled: true, minutes: 15 });
    assert.deepEqual(
      resolveCalendarReminderPreferences({ calendarRemindersEnabled: false, calendarReminderMinutes: 30 }),
      { enabled: false, minutes: 30 },
    );
  });

  it("uses bounded whole-minute lead times with safe defaults for malformed saved values", () => {
    for (const minutes of [0, -1, 1.5, NaN, Infinity, 10081, "30", null]) {
      assert.equal(resolveCalendarReminderPreferences({ calendarReminderMinutes: minutes as number }).minutes, 15);
    }
    for (const minutes of [1, 5, 15, 30, 60, 1440, 10080]) {
      assert.equal(resolveCalendarReminderPreferences({ calendarReminderMinutes: minutes }).minutes, minutes);
    }
  });
});

describe("calendar event form times", () => {
  const timed = { allDay: false, startDate: "2026-11-24", startTime: "18:30", endDate: "", endTime: "20:00" };

  it("reads timed events in the device's timezone and ends them on the start day unless told otherwise", () => {
    assert.deepEqual(calendarEventTimes(timed), {
      ok: true,
      startsAt: new Date(2026, 10, 24, 18, 30).toISOString(),
      endsAt: new Date(2026, 10, 24, 20, 0).toISOString(),
    });
    assert.deepEqual(calendarEventTimes({ ...timed, endDate: "2026-11-25", endTime: "01:00" }), {
      ok: true,
      startsAt: new Date(2026, 10, 24, 18, 30).toISOString(),
      endsAt: new Date(2026, 10, 25, 1, 0).toISOString(),
    });
  });

  it("stores all-day events as UTC dates ending the midnight after their last day", () => {
    const allDay = { ...timed, allDay: true, startTime: "", endTime: "" };
    assert.deepEqual(calendarEventTimes(allDay), {
      ok: true,
      startsAt: "2026-11-24T00:00:00.000Z",
      endsAt: "2026-11-25T00:00:00.000Z",
    });
    assert.deepEqual(calendarEventTimes({ ...allDay, endDate: "2026-11-30" }), {
      ok: true,
      startsAt: "2026-11-24T00:00:00.000Z",
      endsAt: "2026-12-01T00:00:00.000Z",
    });
    assert.deepEqual(calendarEventTimes({ ...allDay, endDate: "2026-11-23" }), { ok: false, error: "order" });
  });

  it("refuses missing or impossible dates and times, and ends that are not after the start", () => {
    for (const draft of [
      { ...timed, startDate: "" },
      { ...timed, startDate: "2026-02-31" },
      { ...timed, startDate: "24/11/2026" },
      { ...timed, startTime: "" },
      { ...timed, endTime: "" },
      { ...timed, endTime: "24:00" },
      { ...timed, startTime: "6:30" },
    ]) {
      assert.deepEqual(calendarEventTimes(draft), { ok: false, error: "incomplete" }, JSON.stringify(draft));
    }
    for (const draft of [
      { ...timed, endTime: "18:30" },
      { ...timed, endTime: "09:00" },
      { ...timed, endDate: "2026-11-23" },
      { ...timed, endDate: "2026-11-31" },
    ]) {
      assert.deepEqual(calendarEventTimes(draft), { ok: false, error: "order" }, JSON.stringify(draft));
    }
    assert.ok(CALENDAR_EVENT_TIME_ERRORS.incomplete && CALENDAR_EVENT_TIME_ERRORS.order);
  });

  it("turns a saved event back into the dates and times that produce it", () => {
    for (const draft of [
      { ...timed, endDate: "2026-11-24" },
      { ...timed, endDate: "2026-11-26", endTime: "00:15" },
      { allDay: true, startDate: "2026-11-24", startTime: "", endDate: "2026-11-24", endTime: "" },
      { allDay: true, startDate: "2026-12-30", startTime: "", endDate: "2027-01-02", endTime: "" },
    ]) {
      const times = calendarEventTimes(draft);
      assert.ok(times.ok);
      assert.deepEqual(calendarEventDraftTimes({ ...times, allDay: draft.allDay }), draft);
    }
    assert.equal(calendarAllDayLastDate({ endsAt: "2027-01-01T00:00:00.000Z" }), "2026-12-31");
  });

  it("lists a day's events with all-day ones first and the rest by start, leaving other days out", () => {
    const day = new Date(2026, 10, 24);
    const at = (hour: number, date = 24) => new Date(2026, 10, date, hour).toISOString();
    const events = [
      { id: 1, startsAt: at(15), endsAt: at(16), allDay: false },
      { id: 2, startsAt: "2026-11-24T00:00:00.000Z", endsAt: "2026-11-25T00:00:00.000Z", allDay: true },
      { id: 3, startsAt: at(9), endsAt: at(10), allDay: false },
      { id: 4, startsAt: at(9, 25), endsAt: at(10, 25), allDay: false },
      { id: 5, startsAt: at(22, 23), endsAt: at(1), allDay: false },
    ];
    assert.deepEqual(
      calendarEventsOn(events, day).map((event) => event.id),
      [2, 5, 3, 1],
    );
    assert.deepEqual(calendarPeriod(day, "month").days.length, 42);
  });

  it("orders events as they happen and finds where now falls, for paging to earlier and later ones", () => {
    const now = new Date(2026, 10, 24, 12);
    const at = (date: number, hour: number) => new Date(2026, 10, date, hour).toISOString();
    const allDay = (from: string, until: string) => ({
      startsAt: `${from}T00:00:00.000Z`,
      endsAt: `${until}T00:00:00.000Z`,
    });
    const events = [
      { id: 6, startsAt: at(26, 9), endsAt: at(26, 10), allDay: false },
      { id: 1, startsAt: at(20, 9), endsAt: at(20, 10), allDay: false },
      // under way: started this morning, ends this afternoon
      { id: 4, startsAt: at(24, 9), endsAt: at(24, 15), allDay: false },
      // an all-day event is today's wherever it is read, and sorts at the start of its date here
      { id: 3, ...allDay("2026-11-24", "2026-11-25"), allDay: true },
      { id: 2, ...allDay("2026-11-22", "2026-11-24"), allDay: true },
      // over by a minute
      { id: 5, startsAt: at(24, 10), endsAt: new Date(2026, 10, 24, 11, 59).toISOString(), allDay: false },
    ];
    const ordered = orderCalendarEvents(events, now);
    assert.deepEqual(
      ordered.events.map((event) => event.id),
      [1, 2, 3, 4, 5, 6],
    );
    assert.equal(ordered.next, 2);
    assert.deepEqual(
      ordered.events.map((event) => calendarEventHasEnded(event, now)),
      [true, true, false, false, true, false],
    );
    assert.deepEqual(
      ordered.events.map((event) => calendarEventHasStarted(event, now)),
      [true, true, true, true, true, false],
    );
    // only an event still to come can be changed; one under way or over can only be deleted
    assert.deepEqual(
      ordered.events.map((event) => calendarEventCanBeEdited(event, now)),
      [false, false, false, false, false, true],
    );
    assert.deepEqual(
      ordered.events.map((event) => calendarDaysUntil(event, now)),
      [-4, -2, 0, 0, 0, 2],
    );
    // with nothing left to come it rests on the most recent; with nothing at all, nowhere
    assert.equal(orderCalendarEvents(events.slice(1, 2), now).next, 0);
    assert.equal(orderCalendarEvents(events, new Date(2027, 0, 1)).next, 5);
    assert.deepEqual(orderCalendarEvents([], now), { events: [], next: -1 });
    assert.equal(localDateFromValue("2026-11-24T00:00:00.000Z").getTime(), new Date(2026, 10, 24).getTime());
  });
});

describe("calendar reminders", () => {
  it("reminds the creator and those who accepted, and nobody who has not said they are coming", () => {
    const event = { createdBy: 1 };
    assert.equal(calendarRemindersApply(event, 1, undefined), true);
    assert.equal(calendarRemindersApply(event, 2, "accepted"), true);
    for (const response of ["pending", "tentative", "declined", null, undefined] as const) {
      assert.equal(calendarRemindersApply(event, 2, response), false, String(response));
    }
  });

  it("counts whole minutes to the start, never fewer than one", () => {
    const start = Date.parse("2026-11-24T10:00:00.000Z");
    assert.equal(calendarMinutesUntil(new Date(start), start - 15 * 60_000), 15);
    assert.equal(calendarMinutesUntil(start, start - 14 * 60_000 - 1), 15);
    assert.equal(calendarMinutesUntil("2026-11-24T10:00:00.000Z", start - 20_000), 1);
    assert.equal(calendarMinutesUntil(start, start + 60_000), 1);
  });

  it("words the answers to an invitation the same on every client", () => {
    assert.deepEqual(CALENDAR_RESPONSE_ACTIONS, { accepted: "Accept", tentative: "Tentative", declined: "Decline" });
    assert.deepEqual(Object.keys(CALENDAR_ATTENDANCE_LABELS).sort(), ["accepted", "declined", "pending", "tentative"]);
  });
});

describe("calendar permissions", () => {
  const permissions = ["create_events", "update_events", "delete_events"] as const;

  it("gives administrators access and keeps every event operation independently assignable", () => {
    for (const permission of permissions) {
      assert.ok(hasServerPermission(serverPermissions.server_admin, permission));
      assert.ok(!hasServerPermission(0n, permission));
      assert.ok(!hasServerPermission(serverPermissions.manage_channels | serverPermissions.manage_server, permission));
      for (const granted of permissions) {
        assert.equal(hasServerPermission(serverPermissions[granted], permission), granted === permission);
      }
    }
  });

  it("appends bits after existing bot permissions without changing persisted masks", () => {
    assert.equal(serverPermissions.create_bots, 1n << 21n);
    assert.equal(serverPermissions.create_events, 1n << 22n);
    assert.equal(serverPermissions.update_events, 1n << 23n);
    assert.equal(serverPermissions.delete_events, 1n << 24n);
  });
});

describe("calendar event acknowledgements", () => {
  it("acknowledges only the event opened, leaving other new events unread", async () => {
    const calls: unknown[][] = [];
    const endpoint = new CalendarEndpoint({
      get: async () => ({ success: true, count: 2, eventIds: [27, 28] }),
      post: async (...args: unknown[]) => {
        calls.push(args);
        return { success: true, count: 1, eventIds: [28] };
      },
    } as any);
    const snapshot = await endpoint.unread(4);
    const result = await endpoint.markSeen(4, snapshot.eventIds[0]);
    assert.deepEqual(calls, [["/calendar/servers/4/seen", { eventId: 27 }]]);
    assert.equal(result.count, 1);
    assert.deepEqual(result.eventIds, [28]);
  });

  it("preserves explicit timezone offsets in requested calendar intervals", async () => {
    let url = "";
    const endpoint = new CalendarEndpoint({
      get: async (value: string) => {
        url = value;
        return { success: true, events: [] };
      },
    } as any);
    const range = { from: "2026-11-05T00:00:00+08:00", to: "2026-11-06T00:00:00+08:00" };
    await endpoint.list(9, range);
    const parsed = new URL(url, "https://example.test");
    assert.equal(parsed.pathname, "/calendar/servers/9/events");
    assert.equal(parsed.searchParams.get("from"), range.from);
    assert.equal(parsed.searchParams.get("to"), range.to);
  });
});
