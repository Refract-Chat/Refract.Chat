import { useEffect, useMemo, useState } from "react";
import {
  api,
  CALENDAR_EVENT_LOCKED_MESSAGE,
  calendarEventCanBeEdited,
  getServerCalendarsEnabled,
  parseOpenStreetMapLocation,
  toApiErrorResponse,
  type ICalendarEvent,
} from "@refract-chat/sdk";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, Globe, Hash, Plus, Users, X } from "lucide-react";
import { useServer } from "../../hooks/useServers";
import { useServerScope } from "../../hooks/useServerScope";
import { usePermissions } from "../../hooks/usePermissions";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useUserLookup } from "../../hooks/useUsers";
import { useStoreValue } from "../../hooks/useStoreValue";
import { useCalendarInvitations } from "../../hooks/useCalendarInvitations";
import { useServerChannels } from "../../hooks/useChannels";
import {
  calendarPeriod,
  eventOccursOn,
  localDateValue,
  moveCalendarDate,
  type CalendarRange,
} from "../../lib/calendar";
import { calendarStore } from "../../lib/stores/calendarStore";
import { getAssetUrl } from "../../lib/media";
import { getUserAddress } from "../../lib/userNames";
import { useShell } from "../shell/ShellContext";
import { LocationPreview } from "../LocationPreview";
import { Button } from "../ui/button";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";
import { CalendarEventForm } from "./CalendarEventForm";
import { CalendarInvitationResponse } from "./CalendarInvitationResponse";
import { CalendarTimeGrid } from "./CalendarTimeGrid";
import { toast } from "sonner";
import "./calendar.css";

const shortTime = (value: string) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function eventTime(event: ICalendarEvent) {
  if (event.allDay) {
    const lastDate = new Date(Date.parse(event.endsAt) - 86400000).toISOString().slice(0, 10);
    return `All day · ${event.startsAt.slice(0, 10)}${lastDate !== event.startsAt.slice(0, 10) ? ` – ${lastDate}` : ""}`;
  }
  return `${new Date(event.startsAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} – ${new Date(event.endsAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
}

export function CalendarView({
  serverId,
  eventId,
  onClose,
  onOpenChannel,
  requestId,
}: {
  serverId: number;
  eventId?: number;
  onClose?: () => void;
  onOpenChannel?: (channelId: number, serverId: number) => void;
  requestId?: number;
}) {
  const server = useServer(serverId);
  const enabled = !!server && getServerCalendarsEnabled(server.config);
  useServerScope(serverId, enabled);
  const { hasServerPermissionIn } = usePermissions();
  const state = useStoreValue(calendarStore, serverId)!;
  const channels = useServerChannels(serverId);
  const displayName = useDisplayName();
  const { getUser } = useUserLookup();
  const { invitations } = useCalendarInvitations();
  const shell = useShell();
  const [range, setRange] = useState<CalendarRange>("month");
  const [date, setDate] = useState(() => new Date());
  const period = useMemo(() => calendarPeriod(date, range), [date, range]);
  const [events, setEvents] = useState<ICalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(eventId ?? null);
  const [selected, setSelected] = useState<ICalendarEvent | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ date: Date; end?: Date; event?: ICalendarEvent } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canCreate = hasServerPermissionIn(serverId, "create_events");
  const canUpdate = hasServerPermissionIn(serverId, "update_events");
  const canDelete = hasServerPermissionIn(serverId, "delete_events");

  useEffect(() => {
    setSelectedId(eventId ?? null);
  }, [eventId, serverId, requestId]);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setLoading(true);
    setError(null);
    // All-day bounds are UTC dates. Include the neighbouring UTC days before local display filtering.
    void api.calendar
      .list(serverId, {
        from: new Date(period.start.getTime() - 86400000).toISOString(),
        to: new Date(period.end.getTime() + 86400000).toISOString(),
      })
      .then(
        (result) => {
          if (current) setEvents(result.events);
        },
        (cause) => {
          if (current) setError(toApiErrorResponse(cause).message || "Could not load events.");
        },
      )
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [enabled, serverId, period, state.revision, retry]);

  useEffect(() => {
    if (!enabled || selectedId === null) {
      setSelected(null);
      return;
    }
    let current = true;
    // a refresh of the event already shown keeps it on screen, so answering an invitation does not blank its details
    setSelected((held) => (held?.id === selectedId ? held : null));
    setDetailLoading(true);
    setDetailError(null);
    setConfirmDelete(false);
    void api.calendar
      .get(serverId, selectedId)
      .then(
        (result) => {
          if (!current) return;
          setSelected(result.event);
          // Only the detail successfully displayed counts as read.
          void calendarStore.markSeen(serverId, selectedId).catch(() => {});
        },
        (cause) => {
          if (!current) return;
          setSelected(null);
          setDetailError(toApiErrorResponse(cause).message || "Could not load this event.");
        },
      )
      .finally(() => {
        if (current) setDetailLoading(false);
      });
    return () => {
      current = false;
    };
  }, [enabled, serverId, selectedId, state.revision, retry]);

  const remove = async () => {
    if (!selected || deleting) return;
    setDeleting(true);
    setDetailError(null);
    try {
      await api.calendar.remove(serverId, selected.id);
      calendarStore.invalidate(serverId);
      setSelectedId(null);
    } catch (cause) {
      setDetailError(toApiErrorResponse(cause).message || "Could not delete this event.");
    } finally {
      setDeleting(false);
    }
  };
  const changeTime = async (event: ICalendarEvent, start: Date, end: Date) => {
    try {
      await api.calendar.update(serverId, event.id, { startsAt: start.toISOString(), endsAt: end.toISOString() });
      calendarStore.invalidate(serverId);
    } catch (cause) {
      toast.error(toApiErrorResponse(cause).message || "Could not change the event time.");
    }
  };

  if (!enabled)
    return (
      <div className="m-auto p-8 text-center text-muted-foreground">
        This server’s calendar is unavailable.
        {onClose && (
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    );
  const title =
    range === "month"
      ? date.toLocaleDateString([], { month: "long", year: "numeric" })
      : range === "day"
        ? date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })
        : `${period.start.toLocaleDateString([], { day: "numeric", month: "short" })} – ${period.days[6].toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}`;
  const selectedMap = selected?.location ? parseOpenStreetMapLocation(selected.location) : null;
  const selectedBanner = selected ? getAssetUrl(selected.banner) : null;
  const linkedChannel = channels.find((channel) => channel.id === selected?.channelId);
  // the viewer's own invitation to this event, when they were asked to it: where they answer or change their answer
  const invitation = selected ? invitations.find((entry) => entry.event.id === selected.id) : undefined;
  // an event under way or over can be deleted, but no longer changed
  const editable = !!selected && calendarEventCanBeEdited(selected);
  return (
    <section className="server-calendar" aria-label={`${server.name} calendar`}>
      <header className="calendar-heading">
        <div>
          <h1>
            <CalendarDays size={21} />
            Events
          </h1>
          <p>
            {server.name} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </p>
        </div>
        <div className="flex gap-2">
          {canCreate && (
            <Button size="sm" onClick={() => setEditor({ date })}>
              <Plus size={15} />
              Create event
            </Button>
          )}
          {onClose && (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close calendar">
              <X size={16} />
            </Button>
          )}
        </div>
      </header>
      <div className="calendar-toolbar">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Previous ${range}`}
            onClick={() => setDate(moveCalendarDate(date, range, -1))}>
            <ChevronLeft />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Next ${range}`}
            onClick={() => setDate(moveCalendarDate(date, range, 1))}>
            <ChevronRight />
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDate(new Date())}>
            Today
          </Button>
        </div>
        <h2>{title}</h2>
        <div className="calendar-range" role="group" aria-label="Calendar range">
          {(["day", "week", "month"] as const).map((value) => (
            <button key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)}>
              {value[0].toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
      </div>
      {error ? (
        <div className="calendar-status" role="alert">
          <p>{error}</p>
          <Button variant="outline" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <div className={`calendar-scroll${range !== "month" ? " calendar-scroll-time" : ""}`} aria-busy={loading}>
          {loading && (
            <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
              Loading events…
            </p>
          )}
          {range !== "month" ? (
            <CalendarTimeGrid
              days={period.days}
              events={events}
              canCreate={canCreate}
              canUpdate={canUpdate}
              onCreate={(start, end) => setEditor({ date: start, end })}
              onOpen={setSelectedId}
              onChange={changeTime}
            />
          ) : (
            <div className={`calendar-grid calendar-grid-${range}`}>
              {period.days.slice(0, 7).map((day) => (
                <div className="calendar-weekday" key={day.getDay()}>
                  {day.toLocaleDateString([], { weekday: "short" })}
                </div>
              ))}
              {period.days.map((day) => {
                const dayEvents = events
                  .filter((event) => eventOccursOn(event, day))
                  .sort(
                    (a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.startsAt) - Date.parse(b.startsAt),
                  );
                const today = localDateValue(day) === localDateValue(new Date());
                return (
                  <div
                    key={localDateValue(day)}
                    className="calendar-day"
                    data-outside-month={range === "month" && day.getMonth() !== date.getMonth()}
                    data-today={today}
                    onClick={(click) => {
                      if (canCreate && !(click.target as Element).closest("button")) setEditor({ date: day });
                    }}>
                    <div className="calendar-day-header">
                      <span aria-label={day.toLocaleDateString([], { dateStyle: "full" })}>{day.getDate()}</span>
                      {canCreate && (
                        <button
                          type="button"
                          aria-label={`Create event on ${localDateValue(day)}`}
                          onClick={() => setEditor({ date: day })}>
                          <Plus size={13} />
                        </button>
                      )}
                    </div>
                    {dayEvents.map((event) => (
                      <button
                        key={event.id}
                        type="button"
                        className="calendar-event"
                        onClick={() => setSelectedId(event.id)}>
                        <span className="calendar-event-time">
                          {event.allDay ? "All day" : shortTime(event.startsAt)}
                          {state.eventIds.includes(event.id) && (
                            <span className="calendar-new-dot" aria-label="New event" />
                          )}
                        </span>
                        <strong>{event.name}</strong>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <GlassModal
        open={selectedId !== null && !editor}
        onOpenChange={(open) => !open && !deleting && setSelectedId(null)}>
        <GlassModalContent className="calendar-detail-modal" data-testid="calendar-event-details">
          <GlassModalHeader>
            <GlassModalTitle>{selected?.name ?? "Event details"}</GlassModalTitle>
            <GlassModalDescription>{selected ? eventTime(selected) : "Calendar event"}</GlassModalDescription>
          </GlassModalHeader>
          {detailLoading && <p role="status">Loading event…</p>}
          {detailError && (
            <div role="alert">
              <p className="text-destructive">{detailError}</p>
              {!selected && (
                <Button variant="ghost" onClick={() => setRetry((n) => n + 1)}>
                  Try again
                </Button>
              )}
            </div>
          )}
          {selected && (
            <>
              <div className="calendar-detail-body" data-testid="calendar-detail-body">
                {selectedBanner && <img src={selectedBanner} alt="Event banner" className="calendar-detail-banner" />}
                <div className="calendar-detail-columns" data-map={!!selectedMap}>
                  <div className="calendar-detail-copy">
                    <p className="flex items-start gap-2 text-xs text-muted-foreground">
                      <Clock size={14} className="mt-0.5 shrink-0" />
                      {selected.allDay
                        ? "All-day events do not send reminders."
                        : `Times shown in ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
                    </p>
                    {invitation && (
                      <div className="flex flex-col gap-2" data-testid="calendar-detail-response">
                        <h3 className="text-sm font-medium">
                          {displayName(invitation.invitedBy, serverId, "A member")} invited you
                        </h3>
                        <CalendarInvitationResponse invitation={invitation} />
                      </div>
                    )}
                    {selected.description && (
                      <p className="whitespace-pre-wrap break-words text-sm">{selected.description}</p>
                    )}
                    {linkedChannel && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        onClick={() => {
                          setSelectedId(null);
                          (onOpenChannel ?? shell.openChannel)(linkedChannel.id, serverId);
                        }}>
                        <Hash size={14} />
                        {linkedChannel.name}
                      </Button>
                    )}
                    {selected.attendeeIds.length > 0 && (
                      <div>
                        <h3 className="flex items-center gap-2 text-sm font-medium">
                          <Users size={15} />
                          Attendees
                        </h3>
                        <div className="calendar-attendees">
                          {selected.attendeeIds.map((userId) => {
                            const status = selected.attendeeResponses?.[userId] ?? "pending";
                            const label =
                              status === "accepted"
                                ? "Accepted"
                                : status === "declined"
                                  ? "Not attending"
                                  : status === "tentative"
                                    ? "Tentative"
                                    : "Not responded";
                            const border =
                              status === "accepted"
                                ? "border-emerald-500"
                                : status === "declined"
                                  ? "border-red-500"
                                  : status === "tentative"
                                    ? "border-amber-500"
                                    : "border-gray-400";
                            // the pill shows what they are called here; hovering says who that is
                            const user = getUser(userId);
                            const name = displayName(userId, serverId);
                            const address = user ? getUserAddress(user) : null;
                            return (
                              <span
                                key={userId}
                                className={`border ${border}`}
                                data-response={status}
                                data-federated={user?.instance ? "" : undefined}
                                title={`${name}${address ? ` (${address})` : ""}: ${label}`}
                                aria-label={`${name}${user?.instance ? ` (${address})` : ""}: ${label}`}>
                                {user?.instance && <Globe size={11} className="shrink-0" aria-hidden="true" />}@{name}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                  {selectedMap && (
                    <div
                      className="calendar-detail-map"
                      style={{ maxWidth: Math.min(320, (180 * selectedMap.width) / selectedMap.height) }}>
                      <LocationPreview location={selectedMap} />
                    </div>
                  )}
                </div>
              </div>
              {(canUpdate || canDelete) && (
                <div className="calendar-detail-actions">
                  {canUpdate &&
                    (editable ? (
                      <Button
                        variant="outline"
                        onClick={() => setEditor({ date: new Date(selected.startsAt), event: selected })}>
                        Edit event
                      </Button>
                    ) : (
                      <span className="w-full text-xs text-muted-foreground text-right">
                        {CALENDAR_EVENT_LOCKED_MESSAGE}
                      </span>
                    ))}
                  {canDelete &&
                    (confirmDelete ? (
                      <>
                        <span className="w-full text-sm text-right">Delete this event and its reminders?</span>
                        <Button variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                          Cancel
                        </Button>
                        <Button variant="destructive" disabled={deleting} onClick={() => void remove()}>
                          {deleting ? "Deleting…" : "Confirm delete"}
                        </Button>
                      </>
                    ) : (
                      <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
                        Delete event
                      </Button>
                    ))}
                </div>
              )}
            </>
          )}
        </GlassModalContent>
      </GlassModal>
      {editor && (
        <CalendarEventForm
          key={editor.event?.id ?? "new"}
          serverId={serverId}
          event={editor.event}
          date={editor.date}
          end={editor.end}
          onClose={() => setEditor(null)}
          onSaved={(event) => {
            setEditor(null);
            setSelectedId(event.id);
            setDate(event.allDay ? new Date(`${event.startsAt.slice(0, 10)}T12:00:00`) : new Date(event.startsAt));
          }}
        />
      )}
    </section>
  );
}
