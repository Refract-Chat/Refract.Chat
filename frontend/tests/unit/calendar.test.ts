import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calendarEventLanes,
  calendarPeriod,
  eventOccursOn,
  localDateValue,
  moveCalendarDate,
} from "../../src/lib/calendar.ts";

test("overlap chains share consistent columns and reuse columns at exclusive end boundaries", () => {
  const events = [
    { id: 1, startsAt: "2026-11-05T09:00:00Z", endsAt: "2026-11-05T10:00:00Z" },
    { id: 2, startsAt: "2026-11-05T09:30:00Z", endsAt: "2026-11-05T10:30:00Z" },
    { id: 3, startsAt: "2026-11-05T10:00:00Z", endsAt: "2026-11-05T11:00:00Z" },
    { id: 4, startsAt: "2026-11-05T11:00:00Z", endsAt: "2026-11-05T12:00:00Z" },
  ];
  const lanes = calendarEventLanes(events);
  assert.deepEqual(lanes.get(1), { lane: 0, lanes: 2 });
  assert.deepEqual(lanes.get(2), { lane: 1, lanes: 2 });
  assert.deepEqual(lanes.get(3), { lane: 0, lanes: 2 });
  assert.deepEqual(lanes.get(4), { lane: 0, lanes: 1 });
  assert.deepEqual(calendarEventLanes([...events].reverse()), lanes);
});

test("calendar ranges preserve local dates and month navigation never skips February", () => {
  const january = new Date(2027, 0, 31, 18);
  assert.equal(localDateValue(moveCalendarDate(january, "month", 1)), "2027-02-01");
  const month = calendarPeriod(january, "month");
  assert.equal(month.days.length, 42);
  assert.equal(month.start.getDay(), 1);
  assert.equal(month.days[41].getDay(), 0);
  assert.ok(month.days.some((date) => localDateValue(date) === "2027-01-31"));
  const week = calendarPeriod(january, "week");
  assert.equal(week.days.length, 7);
  assert.equal(localDateValue(week.start), "2027-01-25");
});

test("timed overnight events appear on each covered day and exclude an exact midnight end", () => {
  const event = { startsAt: new Date(2026, 10, 5, 23).toISOString(), endsAt: new Date(2026, 10, 7, 0).toISOString() };
  assert.equal(eventOccursOn(event, new Date(2026, 10, 4)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 10, 5)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 10, 6)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 10, 7)), false);
});

test("all-day dates stay on their literal dates in every viewer timezone", () => {
  const previous = process.env.TZ;
  try {
    for (const timezone of ["Australia/Perth", "America/Los_Angeles", "Pacific/Auckland"]) {
      process.env.TZ = timezone;
      const event = { allDay: true, startsAt: "2026-11-05T00:00:00.000Z", endsAt: "2026-11-07T00:00:00.000Z" };
      assert.equal(eventOccursOn(event, new Date(2026, 10, 4)), false, timezone);
      assert.equal(eventOccursOn(event, new Date(2026, 10, 5)), true, timezone);
      assert.equal(eventOccursOn(event, new Date(2026, 10, 6)), true, timezone);
      assert.equal(eventOccursOn(event, new Date(2026, 10, 7)), false, timezone);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("week dates remain consecutive across daylight-saving transitions", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const period = calendarPeriod(new Date(2026, 2, 8), "week");
    assert.deepEqual(period.days.map(localDateValue), [
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
    ]);
    assert.ok(period.days.every((date) => date.getHours() === 0));
    assert.equal(localDateValue(period.end), "2026-03-09");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
