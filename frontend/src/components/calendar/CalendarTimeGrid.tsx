import { useEffect, useRef, useState, type PointerEvent } from "react";
import { calendarEventCanBeEdited, type ICalendarEvent } from "@refract-chat/sdk";
import { calendarEventLanes, eventOccursOn, localDateValue } from "../../lib/calendar";

const SLOT_HEIGHT = 24;
const SLOT_MINUTES = 30;
const SLOTS = 48;
const time = (date: Date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const at = (day: Date, slot: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, slot * SLOT_MINUTES);
const minuteOfDay = (date: Date) => date.getHours() * 60 + date.getMinutes();
type Drag = {
  pointerId: number;
  kind: "create" | "move" | "resize";
  event?: ICalendarEvent;
  originDay: number;
  originSlot: number;
  day: number;
  slot: number;
  moved: boolean;
};

/** A local-time grid. Pointer drags snap to half hours; every action also has a form/keyboard path. */
export function CalendarTimeGrid({
  days,
  events,
  canCreate,
  canUpdate,
  onCreate,
  onOpen,
  onChange,
}: {
  days: Date[];
  events: ICalendarEvent[];
  canCreate: boolean;
  canUpdate: boolean;
  onCreate: (start: Date, end: Date) => void;
  onOpen: (id: number) => void;
  onChange: (event: ICalendarEvent, start: Date, end: Date) => Promise<void>;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const viewport = scroll.current!;
    const header = heading.current!;
    const updateHeading = () => {
      const height = header.offsetHeight;
      // Keep focused slots below the pinned heading. Crowded all-day rows
      // scroll normally when pinning them would leave no room for an hour.
      const sticky = height + SLOT_HEIGHT * 2 < viewport.clientHeight;
      viewport.dataset.stickyHeading = String(sticky);
      viewport.style.scrollPaddingTop = sticky ? `${height}px` : "0px";
    };
    const observer = new ResizeObserver(updateHeading);
    observer.observe(viewport);
    observer.observe(header);
    updateHeading();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 8 * SLOT_HEIGHT * 2;
  }, [days[0]?.getTime(), days.length]);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [saving, setSaving] = useState(false);
  const ignoreClickUntil = useRef(0);
  const position = (event: { clientX: number; clientY: number }) => {
    const rect = grid.current!.getBoundingClientRect();
    return {
      day: Math.max(0, Math.min(days.length - 1, Math.floor((event.clientX - rect.left) / (rect.width / days.length)))),
      slot: Math.max(0, Math.min(SLOTS - 1, Math.floor((event.clientY - rect.top) / SLOT_HEIGHT))),
    };
  };
  const start = (event: PointerEvent, kind: Drag["kind"], target?: ICalendarEvent) => {
    if (saving || event.button !== 0 || event.pointerType === "touch") return;
    // an event under way or over stays where it is: it can still be opened, and deleted from its details
    if (kind === "create" ? !canCreate : !canUpdate || !calendarEventCanBeEdited(target!)) return;
    event.preventDefault();
    event.stopPropagation();
    const point = position(event);
    const value: Drag = {
      ...point,
      originDay: point.day,
      originSlot: point.slot,
      pointerId: event.pointerId,
      kind,
      event: target,
      moved: false,
    };
    dragRef.current = value;
    setDrag(value);
    grid.current!.setPointerCapture(event.pointerId);
  };
  const interval = (value: Drag): { start: Date; end: Date } => {
    if (value.kind === "create") {
      const first = value.originDay * SLOTS + value.originSlot;
      const last = value.day * SLOTS + value.slot;
      const lower = Math.min(first, last),
        upper = Math.max(first, last);
      return {
        start: at(days[Math.floor(lower / SLOTS)], lower % SLOTS),
        end: at(days[Math.floor(upper / SLOTS)], (upper % SLOTS) + 1),
      };
    }
    const original = new Date(value.event!.startsAt);
    if (value.kind === "resize") {
      const end = at(days[value.day], value.slot + 1);
      return { start: original, end: end > original ? end : new Date(original.getTime() + SLOT_MINUTES * 60000) };
    }
    const deltaDays = value.day - value.originDay;
    const deltaMinutes = (value.slot - value.originSlot) * SLOT_MINUTES;
    const moved = new Date(
      original.getFullYear(),
      original.getMonth(),
      original.getDate() + deltaDays,
      original.getHours(),
      original.getMinutes() + deltaMinutes,
    );
    return { start: moved, end: new Date(moved.getTime() + Date.parse(value.event!.endsAt) - original.getTime()) };
  };
  const finish = (event: PointerEvent) => {
    const value = dragRef.current;
    if (!value || value.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    if (grid.current?.hasPointerCapture(event.pointerId)) grid.current.releasePointerCapture(event.pointerId);
    ignoreClickUntil.current = Date.now() + 300;
    if (value.kind !== "create" && !value.moved) {
      onOpen(value.event!.id);
      return;
    }
    const times = interval(value);
    if (value.kind === "create") onCreate(times.start, times.end);
    else {
      setSaving(true);
      void onChange(value.event!, times.start, times.end).finally(() => setSaving(false));
    }
  };
  const preview = drag ? interval(drag) : null;
  return (
    <div className="calendar-time-view" data-testid="calendar-time-grid">
      <div className="calendar-time-scroll" ref={scroll}>
        <div className="calendar-time-content">
          <div className="calendar-time-heading" ref={heading}>
            <div
              className="calendar-time-header"
              style={{ gridTemplateColumns: `52px repeat(${days.length}, minmax(0, 1fr))` }}>
              <span />
              {days.map((day) => (
                <strong key={localDateValue(day)}>
                  {day.toLocaleDateString([], { weekday: "short", day: "numeric" })}
                </strong>
              ))}
            </div>
            <div
              className="calendar-all-day"
              style={{ gridTemplateColumns: `52px repeat(${days.length}, minmax(0, 1fr))` }}>
              <span>All day</span>
              {days.map((day) => (
                <div key={localDateValue(day)}>
                  {events
                    .filter((event) => event.allDay && eventOccursOn(event, day))
                    .map((event) => (
                      <button type="button" className="calendar-event" key={event.id} onClick={() => onOpen(event.id)}>
                        {event.name}
                      </button>
                    ))}
                </div>
              ))}
            </div>
          </div>
          <div className="calendar-time-body">
            <div className="calendar-hour-labels">
              {Array.from({ length: 24 }, (_, hour) => (
                <span key={hour} style={{ top: hour * SLOT_HEIGHT * 2 }}>
                  {time(at(days[0], hour * 2))}
                </span>
              ))}
            </div>
            <div
              ref={grid}
              className="calendar-time-columns"
              style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`, height: SLOTS * SLOT_HEIGHT }}
              aria-busy={saving}
              onPointerDown={(event) => start(event, "create")}
              onPointerMove={(event) => {
                const held = dragRef.current;
                if (!held || held.pointerId !== event.pointerId) return;
                const point = position(event);
                const value = {
                  ...held,
                  ...point,
                  moved: held.moved || point.day !== held.originDay || point.slot !== held.originSlot,
                };
                dragRef.current = value;
                setDrag(value);
              }}
              onPointerUp={finish}
              onPointerCancel={() => {
                dragRef.current = null;
                setDrag(null);
              }}
              onLostPointerCapture={() => {
                dragRef.current = null;
                setDrag(null);
              }}>
              {days.map((day) => {
                const dayEnd = at(day, SLOTS);
                const timed = events.filter((event) => !event.allDay && eventOccursOn(event, day));
                const lanes = calendarEventLanes(timed);
                return (
                  <div
                    className="calendar-time-day"
                    key={localDateValue(day)}
                    data-testid={`calendar-time-day-${localDateValue(day)}`}>
                    {Array.from({ length: SLOTS }, (_, slot) => (
                      <button
                        type="button"
                        key={slot}
                        className="calendar-time-slot"
                        style={{ top: slot * SLOT_HEIGHT, height: SLOT_HEIGHT }}
                        disabled={!canCreate || saving}
                        aria-label={`Create event ${localDateValue(day)} at ${time(at(day, slot))}`}
                        onClick={() => {
                          if (Date.now() >= ignoreClickUntil.current) onCreate(at(day, slot), at(day, slot + 1));
                        }}
                      />
                    ))}
                    {timed.map((event, index) => {
                      const eventStart = new Date(event.startsAt),
                        eventEnd = new Date(event.endsAt);
                      const top = eventStart < day ? 0 : (minuteOfDay(eventStart) / SLOT_MINUTES) * SLOT_HEIGHT;
                      const bottom =
                        eventEnd >= dayEnd ? SLOTS * SLOT_HEIGHT : (minuteOfDay(eventEnd) / SLOT_MINUTES) * SLOT_HEIGHT;
                      const { lane, lanes: laneCount } = lanes.get(event.id)!;
                      return (
                        <div
                          key={event.id}
                          className="calendar-timed-event"
                          style={{
                            top,
                            height: Math.max(20, bottom - top),
                            left: `calc(${(lane / laneCount) * 100}% + 2px)`,
                            width: `calc(${100 / laneCount}% - 4px)`,
                            zIndex: index + 1,
                          }}
                          data-testid={`calendar-time-event-${event.id}`}>
                          <button
                            type="button"
                            className="calendar-timed-event-content"
                            aria-label={`${event.name}, ${time(eventStart)} to ${time(eventEnd)}`}
                            onPointerDown={(pointer) => {
                              pointer.stopPropagation();
                              start(pointer, "move", event);
                            }}
                            onClick={() => {
                              if (Date.now() >= ignoreClickUntil.current) onOpen(event.id);
                            }}>
                            <strong>{event.name}</strong>
                            <span>
                              {time(eventStart)} – {time(eventEnd)}
                            </span>
                          </button>
                          {canUpdate && eventEnd <= dayEnd && calendarEventCanBeEdited(event, now) && (
                            <button
                              type="button"
                              className="calendar-resize-handle"
                              aria-label={`Change duration of ${event.name}`}
                              data-testid={`calendar-resize-${event.id}`}
                              onPointerDown={(pointer) => start(pointer, "resize", event)}
                              onClick={() => {
                                if (Date.now() >= ignoreClickUntil.current) onOpen(event.id);
                              }}
                            />
                          )}
                        </div>
                      );
                    })}
                    {localDateValue(day) === localDateValue(now) && (
                      <div
                        className="calendar-now-line"
                        style={{ top: (minuteOfDay(now) / SLOT_MINUTES) * SLOT_HEIGHT }}
                        aria-label={`Current time ${time(now)}`}
                      />
                    )}
                    {preview &&
                      eventOccursOn(
                        { startsAt: preview.start.toISOString(), endsAt: preview.end.toISOString() },
                        day,
                      ) && (
                        <div
                          className="calendar-drag-preview"
                          data-testid="calendar-drag-preview"
                          style={{
                            top: preview.start < day ? 0 : (minuteOfDay(preview.start) / SLOT_MINUTES) * SLOT_HEIGHT,
                            height: Math.max(
                              SLOT_HEIGHT,
                              (((preview.end >= dayEnd ? 1440 : minuteOfDay(preview.end)) -
                                (preview.start < day ? 0 : minuteOfDay(preview.start))) /
                                SLOT_MINUTES) *
                                SLOT_HEIGHT,
                            ),
                          }}>
                          {time(preview.start)} – {time(preview.end)}
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <p className="calendar-grid-hint">
        Click a time to create an event. Drag across times to set its duration; drag an event to move it or its lower
        edge to resize it. You can also edit times in event details. An event that has started can only be deleted.
      </p>
    </div>
  );
}
