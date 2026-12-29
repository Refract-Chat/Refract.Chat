import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  api,
  CALENDAR_EVENT_TIME_ERRORS,
  calendarEventTimes,
  parseOpenStreetMapLocation,
  toApiErrorResponse,
  type ICalendarEvent,
  type IMedia,
} from "@refract-chat/sdk";
import { MapPin } from "lucide-react";
import { useServerChannels } from "../../hooks/useChannels";
import { useCalendarAttendeeOptions } from "../../hooks/useCalendarAttendeeOptions";
import { localDateValue, localTimeValue } from "../../lib/calendar";
import { calendarStore } from "../../lib/stores/calendarStore";
import { dateInputLang } from "../../lib/systemDateFormat";
import { LocationPickerDialog } from "../LocationPickerDialog";
import { LocationPreview } from "../LocationPreview";
import { Button } from "../ui/button";
import { CalendarAttendeePicker } from "./CalendarAttendeePicker";
import { CalendarBannerInput } from "./CalendarBannerInput";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";

export function CalendarEventForm({
  serverId,
  event,
  date,
  end,
  onClose,
  onSaved,
}: {
  serverId: number;
  event?: ICalendarEvent;
  date: Date;
  end?: Date;
  onClose: () => void;
  onSaved: (event: ICalendarEvent) => void;
}) {
  const starts = event ? new Date(event.startsAt) : date;
  const ends = event?.endsAt ? new Date(event.endsAt) : (end ?? null);
  const [name, setName] = useState(event?.name ?? "");
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [startDate, setStartDate] = useState(event?.allDay ? event.startsAt.slice(0, 10) : localDateValue(starts));
  const [startTime, setStartTime] = useState(event || end ? localTimeValue(starts) : "");
  const [endDate, setEndDate] = useState(
    event?.allDay && ends
      ? new Date(ends.getTime() - 86400000).toISOString().slice(0, 10)
      : ends
        ? localDateValue(ends)
        : "",
  );
  const [endTime, setEndTime] = useState(ends ? localTimeValue(ends) : "");
  const [description, setDescription] = useState(event?.description ?? "");
  const [location, setLocation] = useState(event?.location ?? null);
  const [channelId, setChannelId] = useState(event?.channelId ?? null);
  const [channelChanged, setChannelChanged] = useState(false);
  const [attendeeIds, setAttendeeIds] = useState(event?.attendeeIds ?? []);
  const [attendeesChanged, setAttendeesChanged] = useState(false);
  // attendees the person changed themselves; ones dropped for losing channel access are not their edit
  const [attendeesEdited, setAttendeesEdited] = useState(false);
  const [banner, setBanner] = useState<IMedia | null>(event?.banner ?? null);
  const [bannerId, setBannerId] = useState<number | null | undefined>(event ? undefined : null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // what the form opened with: closing asks first only once something differs from it
  const opened = useRef({ name, allDay, startDate, startTime, endDate, endTime, description, location, channelId });
  const dirty =
    uploading ||
    attendeesEdited ||
    bannerId !== (event ? undefined : null) ||
    name !== opened.current.name ||
    allDay !== opened.current.allDay ||
    startDate !== opened.current.startDate ||
    startTime !== opened.current.startTime ||
    endDate !== opened.current.endDate ||
    endTime !== opened.current.endTime ||
    description !== opened.current.description ||
    location !== opened.current.location ||
    channelId !== opened.current.channelId;
  /** Every way out of the form comes through here, so a stray click or Escape cannot lose what was entered. */
  const requestClose = () => {
    // a save already sent cannot be taken back; its answer closes the form
    if (saving) return;
    if (dirty) setConfirmingDiscard(true);
    else onClose();
  };
  const channels = useServerChannels(serverId);
  const attendeeOptions = useCalendarAttendeeOptions(serverId, channelId);
  const map = location ? parseOpenStreetMapLocation(location) : null;
  const attendeesUnavailable = channelId !== null && !attendeeOptions.ready;
  const selectedAttendees = attendeeOptions.ready
    ? attendeeIds.filter((userId) => attendeeOptions.members.some((member) => member.id === userId))
    : [];
  useEffect(() => {
    if (!attendeeOptions.ready) return;
    const eligible = attendeeIds.filter((userId) => attendeeOptions.members.some((member) => member.id === userId));
    if (eligible.length !== attendeeIds.length) {
      setAttendeeIds(eligible);
      setAttendeesChanged(true);
    }
  }, [attendeeOptions.ready, attendeeOptions.members, attendeeIds]);

  const save = async (submit: FormEvent) => {
    submit.preventDefault();
    if (saving || uploading || attendeesUnavailable) return;
    setError(null);
    const times = calendarEventTimes({ allDay, startDate, startTime, endDate, endTime });
    if (!name.trim() || (!times.ok && times.error === "incomplete")) {
      setError(CALENDAR_EVENT_TIME_ERRORS.incomplete);
      return;
    }
    if (!times.ok) {
      setError(CALENDAR_EVENT_TIME_ERRORS.order);
      return;
    }
    setSaving(true);
    try {
      const input = {
        name: name.trim(),
        startsAt: times.startsAt,
        endsAt: times.endsAt,
        allDay,
        ...(bannerId !== undefined ? { banner: bannerId } : {}),
        description: description.trim() || null,
        location,
        ...(!event || channelChanged ? { channelId } : {}),
        ...(!event || channelChanged || attendeesChanged
          ? { attendeeIds: channelId === null ? [] : selectedAttendees }
          : {}),
      };
      const result = event
        ? await api.calendar.update(serverId, event.id, input)
        : await api.calendar.create(serverId, input);
      calendarStore.invalidate(serverId);
      onSaved(result.event);
    } catch (cause) {
      setError(toApiErrorResponse(cause).message || "Could not save the event.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <GlassModal open onOpenChange={(open) => !open && requestClose()}>
        <GlassModalContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
          <GlassModalHeader>
            <GlassModalTitle>{event ? "Edit event" : "Create event"}</GlassModalTitle>
            <GlassModalDescription>
              Name, date and both times are required, or choose all day. Times use{" "}
              {Intl.DateTimeFormat().resolvedOptions().timeZone}.
            </GlassModalDescription>
          </GlassModalHeader>
          <form onSubmit={save} className="calendar-event-form">
            <CalendarBannerInput
              banner={banner}
              disabled={saving}
              onChange={(media) => {
                setBanner(media);
                setBannerId(media?.id ?? null);
              }}
              onUploadingChange={setUploading}
              onError={setError}
            />
            <label>
              Name <span aria-hidden="true">*</span>
              <input
                required
                maxLength={128}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Friday gaming session"
                autoFocus
              />
            </label>
            <label className="calendar-checkbox">
              <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
              All day
            </label>
            {allDay && <p className="text-xs text-muted-foreground">All-day events do not send reminders.</p>}
            <div className="calendar-form-columns">
              <label>
                Date *
                <input
                  aria-label="Event date"
                  type="date"
                  lang={dateInputLang}
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </label>
              {!allDay && (
                <label>
                  Start time *
                  <input
                    aria-label="Start time"
                    type="time"
                    lang={dateInputLang}
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                  />
                </label>
              )}
            </div>
            <div className="calendar-form-columns">
              <label>
                End date (same day if blank)
                <input
                  aria-label="End date"
                  type="date"
                  lang={dateInputLang}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </label>
              {!allDay && (
                <label>
                  End time *
                  <input
                    aria-label="End time"
                    type="time"
                    lang={dateInputLang}
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                  />
                </label>
              )}
            </div>
            <label>
              Description
              <textarea
                rows={3}
                maxLength={8000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What’s happening?"
              />
            </label>
            <label>
              Channel
              <select
                value={channelId ?? ""}
                onChange={(e) => {
                  setChannelId(e.target.value ? Number(e.target.value) : null);
                  setChannelChanged(true);
                  if (!e.target.value) {
                    setAttendeeIds([]);
                    setAttendeesChanged(true);
                  }
                }}>
                <option value="">No channel</option>
                {channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    #{channel.name}
                  </option>
                ))}
              </select>
            </label>
            {channelId !== null && (
              <CalendarAttendeePicker
                key={channelId}
                serverId={serverId}
                members={attendeeOptions.members}
                selected={selectedAttendees}
                onChange={(ids) => {
                  setAttendeeIds(ids);
                  setAttendeesChanged(true);
                  setAttendeesEdited(true);
                }}
                loading={attendeeOptions.loading}
                error={attendeeOptions.error}
                onRetry={attendeeOptions.reload}
                disabled={saving || uploading}
              />
            )}
            <div>
              <span className="block mb-2 text-sm">Location</span>
              <Button type="button" variant="outline" onClick={() => setPicker(true)}>
                <MapPin size={14} />
                {location ? "Change pin" : "Choose on map"}
              </Button>
              {location && (
                <Button type="button" variant="ghost" onClick={() => setLocation(null)}>
                  Remove
                </Button>
              )}
              {map && (
                <div className="mt-2">
                  <LocationPreview location={map} />
                </div>
              )}
            </div>
            {error && (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={saving} onClick={requestClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || uploading || attendeesUnavailable}>
                {saving ? "Saving…" : event ? "Save changes" : "Create event"}
              </Button>
            </div>
          </form>
        </GlassModalContent>
      </GlassModal>
      <GlassModal open={confirmingDiscard} onOpenChange={setConfirmingDiscard}>
        <GlassModalContent className="max-w-md" data-testid="calendar-discard-confirm">
          <GlassModalHeader>
            <GlassModalTitle>{event ? "Discard your changes?" : "Discard this event?"}</GlassModalTitle>
            <GlassModalDescription>
              {event ? "Your changes to this event have not been saved." : "This event has not been created yet."} Keep
              editing to hold on to what you entered, or discard it and close.
              {uploading ? " The banner still uploading will be cancelled." : ""}
            </GlassModalDescription>
          </GlassModalHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmingDiscard(false)}>
              Keep editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirmingDiscard(false);
                // unmounting the form stops a banner upload still in progress
                onClose();
              }}>
              Discard
            </Button>
          </div>
        </GlassModalContent>
      </GlassModal>
      <LocationPickerDialog open={picker} onOpenChange={setPicker} onSelect={setLocation} onAfterClose={() => {}} />
    </>
  );
}
