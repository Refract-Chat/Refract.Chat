import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, ScrollView, View } from "react-native";
import { usePreventRemove } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  CALENDAR_EVENT_LOCKED_MESSAGE,
  CALENDAR_EVENT_TIME_ERRORS,
  calendarEventCanBeEdited,
  calendarEventDraftTimes,
  calendarEventStartTime,
  calendarEventTimes,
  ChannelType,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  localDateValue,
  MediaType,
  parseOpenStreetMapLocation,
  toApiErrorResponse,
  type ICalendarEvent,
} from "@refract-chat/sdk";

import { Button } from "../components/Button";
import {
  AttendeePickerSheet,
  ChannelPickerSheet,
  DatePickerSheet,
  TimePickerSheet,
} from "../components/calendar/CalendarPickers";
import { LocationPickerSheet } from "../components/LocationPickerSheet";
import { LocationPreview } from "../components/LocationPreview";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, Row, SectionLabel, SwitchRow } from "../components/SettingsRows";
import { Text } from "../components/Text";
import { TextField } from "../components/TextField";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useCalendarAttendeeOptions } from "../hooks/useServerCalendar";
import type { PickedFile } from "../lib/attachments";
import { formatDateValue, formatTimeValue, serverHasCalendar, timeValue } from "../lib/calendar";
import { mediaSource } from "../lib/media";
import { pickProfilePicture, uploadProfilePicture } from "../lib/profileMedia";
import { canChangeServerSetting } from "../lib/serverSettings";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "CalendarEventForm">;
type Picker = "startDate" | "startTime" | "endDate" | "endTime" | "channel" | "attendees" | "location";

/** What went wrong, in words: the server's, or a refusal made here before anything was sent. */
const reason = (cause: unknown, fallback: string) =>
  (cause instanceof Error ? cause.message : toApiErrorResponse(cause).message) || fallback;

/** Create an event, or change one: `eventId` in the route says which. */
export function CalendarEventFormScreen({ navigation, route }: Props) {
  const { serverId, eventId, date } = route.params;
  const { colors } = useTheme();
  const { servers } = useData();
  const { user, instanceUrl } = useSession();
  const server = servers.find((entry) => entry.id === serverId);
  const allowed =
    serverHasCalendar(server) &&
    canChangeServerSetting(server, user, eventId === undefined ? "create_events" : "update_events");
  const [event, setEvent] = useState<ICalendarEvent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // an event being changed is read fresh, so the form starts from what is saved now
  useEffect(() => {
    if (eventId === undefined || !allowed) return;
    let current = true;
    setLoadError(null);
    api.calendar.get(serverId, eventId).then(
      (result) => {
        if (current) setEvent(result.event);
      },
      (cause) => {
        if (current) setLoadError(reason(cause, "Couldn't load this event."));
      },
    );
    return () => {
      current = false;
    };
  }, [serverId, eventId, allowed, attempt]);

  return (
    <Screen>
      <ScreenHeader
        label={server?.name ?? "Server"}
        title={eventId === undefined ? "New event" : "Edit event"}
        onBack={() => navigation.goBack()}
        right={null}
      />
      {!allowed ? (
        <Hint>
          You do not have permission to {eventId === undefined ? "create events" : "change events"} in this server, or
          its calendar is no longer available.
        </Hint>
      ) : eventId !== undefined && !event ? (
        loadError ? (
          <View style={{ gap: 12, paddingHorizontal: 20 }}>
            <Hint>{loadError}</Hint>
            <Button title="Try again" icon="refresh-cw" variant="secondary" onPress={() => setAttempt((n) => n + 1)} />
          </View>
        ) : (
          <ActivityIndicator color={colors.accent} style={{ marginTop: 40 }} />
        )
      ) : event && !calendarEventCanBeEdited(event) ? (
        <Hint>{CALENDAR_EVENT_LOCKED_MESSAGE}</Hint>
      ) : (
        <EventForm
          key={`${instanceUrl}:${user?.id}:${serverId}:${eventId ?? "new"}`}
          serverId={serverId}
          event={event}
          date={date}
          navigation={navigation}
        />
      )}
    </Screen>
  );
}

function EventForm({
  serverId,
  event,
  date,
  navigation,
}: {
  serverId: number;
  event: ICalendarEvent | null;
  /** the day a new event starts on, when it was begun from one */
  date?: string;
  navigation: Props["navigation"];
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { instance, instanceUrl, token } = useSession();
  const { channelsByServer, loadServerChannels } = useData();
  const times = event ? calendarEventDraftTimes(event) : null;
  const [name, setName] = useState(event?.name ?? "");
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [startDate, setStartDate] = useState(times?.startDate ?? date ?? localDateValue(new Date()));
  const [startTime, setStartTime] = useState(times?.startTime ?? "");
  const [endDate, setEndDate] = useState(times?.endDate ?? "");
  const [endTime, setEndTime] = useState(times?.endTime ?? "");
  const [description, setDescription] = useState(event?.description ?? "");
  const [location, setLocation] = useState(event?.location ?? null);
  const [channelId, setChannelId] = useState(event?.channelId ?? null);
  const [channelChanged, setChannelChanged] = useState(false);
  const [attendeeIds, setAttendeeIds] = useState(event?.attendeeIds ?? []);
  const [attendeesChanged, setAttendeesChanged] = useState(false);
  // attendees the person changed themselves; ones dropped for losing channel access are not their edit
  const [attendeesEdited, setAttendeesEdited] = useState(false);
  // undefined leaves the event's banner alone, null removes it, a file replaces it
  const [banner, setBanner] = useState<PickedFile | null | undefined>();
  const [picker, setPicker] = useState<Picker | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<ICalendarEvent | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      // leaving abandons a picture still being read or a save still being answered
      generation.current++;
    },
    [],
  );

  const channels = channelsByServer[serverId]?.channels ?? [];
  const channelsLoaded = !!channelsByServer[serverId];
  useEffect(() => {
    if (!channelsLoaded) void loadServerChannels(serverId);
  }, [channelsLoaded, loadServerChannels, serverId]);
  const channel = channels.find((entry) => entry.id === channelId);

  const options = useCalendarAttendeeOptions(channelId);
  const attendeesUnavailable = channelId !== null && !options.ready;
  const selectedAttendees = options.ready
    ? attendeeIds.filter((userId) => options.members.some((member) => member.id === userId))
    : [];
  useEffect(() => {
    if (!options.ready) return;
    const eligible = attendeeIds.filter((userId) => options.members.some((member) => member.id === userId));
    if (eligible.length !== attendeeIds.length) {
      setAttendeeIds(eligible);
      setAttendeesChanged(true);
    }
  }, [options.ready, options.members, attendeeIds]);

  // what the form opened with: leaving asks first only once something differs from it
  const opened = useRef({ name, allDay, startDate, startTime, endDate, endTime, description, location, channelId });
  const dirty =
    banner !== undefined ||
    attendeesEdited ||
    name !== opened.current.name ||
    allDay !== opened.current.allDay ||
    startDate !== opened.current.startDate ||
    startTime !== opened.current.startTime ||
    endDate !== opened.current.endDate ||
    endTime !== opened.current.endTime ||
    description !== opened.current.description ||
    location !== opened.current.location ||
    channelId !== opened.current.channelId;

  // Back, the system gesture and the hardware button all come through here,
  // so a stray swipe cannot lose what was entered.
  usePreventRemove((dirty || busy) && !saved, ({ data }) => {
    // a save already sent cannot be taken back; its answer closes the form
    if (busy) return;
    Alert.alert(
      event ? "Discard your changes?" : "Discard this event?",
      event ? "Your changes to this event have not been saved." : "This event has not been created yet.",
      [
        { text: "Keep editing", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: () => navigation.dispatch(data.action) },
      ],
    );
  });

  // once saved, go back to the events, on the card of the one just saved
  useEffect(() => {
    if (!saved) return;
    navigation.popTo("Calendar", {
      serverId,
      eventId: saved.id,
      day: localDateValue(new Date(calendarEventStartTime(saved))),
      focus: Date.now(),
    });
  }, [saved, navigation, serverId]);

  const pickBanner = async () => {
    if (busy || picking) return;
    setPicking(true);
    const operation = generation.current;
    try {
      const file = await pickProfilePicture();
      if (file && operation === generation.current) setBanner(file);
    } catch (cause) {
      if (operation === generation.current) Alert.alert("Couldn't choose an image", reason(cause, "Try again."));
    } finally {
      if (operation === generation.current) setPicking(false);
    }
  };

  const save = async () => {
    if (busy || picking || attendeesUnavailable) return;
    setError(null);
    const when = calendarEventTimes({ allDay, startDate, startTime, endDate, endTime });
    if (!name.trim() || (!when.ok && when.error === "incomplete")) {
      setError(CALENDAR_EVENT_TIME_ERRORS.incomplete);
      return;
    }
    if (!when.ok) {
      setError(CALENDAR_EVENT_TIME_ERRORS.order);
      return;
    }
    const operation = generation.current;
    const isCurrent = () => operation === generation.current;
    setBusy(true);
    try {
      // The banner is uploaded only now: until the event is saved it is a picture on this phone.
      let bannerId: number | null | undefined = event ? undefined : null;
      if (banner !== undefined) {
        bannerId = banner
          ? (
              await uploadProfilePicture(
                banner,
                MediaType.SERVER_BANNER,
                instance?.uploads?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
                instance?.uploads?.imageExtensions,
                isCurrent,
              )
            ).mediaId
          : null;
      }
      if (!isCurrent()) return;
      const input = {
        name: name.trim(),
        startsAt: when.startsAt,
        endsAt: when.endsAt,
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
      if (isCurrent()) setSaved(result.event);
    } catch (cause) {
      if (isCurrent()) setError(reason(cause, "Couldn't save the event."));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };

  const bannerSource = banner
    ? { uri: banner.uri }
    : banner === null || !instanceUrl
      ? null
      : mediaSource(instanceUrl, token, event?.banner);
  const map = location ? parseOpenStreetMapLocation(location) : null;
  const locked = busy || picking;

  return (
    <>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.form} pointerEvents={locked ? "none" : "auto"}>
          <SectionLabel>Banner (optional)</SectionLabel>
          {bannerSource ? <Image source={bannerSource} style={styles.banner} resizeMode="cover" /> : null}
          <View style={styles.buttons}>
            <Button
              title={bannerSource ? "Replace banner" : "Choose banner"}
              variant="secondary"
              icon="image"
              style={styles.button}
              onPress={() => void pickBanner()}
              disabled={locked}
            />
            {bannerSource ? (
              <Button
                title="Remove"
                variant="ghost"
                onPress={() => setBanner(event?.banner ? null : undefined)}
                disabled={locked}
              />
            ) : null}
          </View>

          <TextField
            label="Name"
            value={name}
            onChangeText={setName}
            placeholder="Friday gaming session"
            maxLength={128}
            editable={!busy}
          />

          <Card>
            <SwitchRow
              icon="clock"
              label="All day"
              detail="All-day events do not send reminders."
              value={allDay}
              onChange={setAllDay}
              last
            />
          </Card>

          <SectionLabel>Starts</SectionLabel>
          <Card>
            <Row
              icon="calendar-days"
              label="Date"
              value={formatDateValue(startDate)}
              onPress={() => setPicker("startDate")}
              last={allDay}
            />
            {!allDay ? (
              <Row
                icon="clock"
                label="Time"
                value={startTime ? formatTimeValue(startTime) : "Choose"}
                onPress={() => setPicker("startTime")}
                last
              />
            ) : null}
          </Card>

          <SectionLabel>Ends</SectionLabel>
          <Card>
            <Row
              icon="calendar-days"
              label="Date"
              value={endDate ? formatDateValue(endDate) : "Same day"}
              onPress={() => setPicker("endDate")}
              last={allDay}
            />
            {!allDay ? (
              <Row
                icon="clock"
                label="Time"
                value={endTime ? formatTimeValue(endTime) : "Choose"}
                onPress={() => setPicker("endTime")}
                last
              />
            ) : null}
          </Card>
          {!allDay ? <Hint>Times use {Intl.DateTimeFormat().resolvedOptions().timeZone}.</Hint> : null}

          <TextField
            label="Description"
            value={description}
            onChangeText={setDescription}
            placeholder="What's happening?"
            maxLength={8000}
            multiline
            editable={!busy}
            style={styles.description}
          />

          <SectionLabel>Channel</SectionLabel>
          <Card>
            <Row
              icon={channel?.type === ChannelType.SERVER_VOICE ? "headphones" : "hash"}
              label={channelId === null ? "No channel" : (channel?.name ?? "Linked channel")}
              value="Change"
              onPress={() => setPicker("channel")}
              last={channelId === null}
            />
            {channelId !== null ? (
              <Row
                icon="users"
                label="Attendees"
                value={
                  options.loading
                    ? "Loading…"
                    : options.error
                      ? "Couldn't load"
                      : selectedAttendees.length === 0
                        ? "Nobody tagged"
                        : `${selectedAttendees.length} tagged`
                }
                onPress={() => setPicker("attendees")}
                last
              />
            ) : null}
          </Card>
          <Hint>
            {channelId === null
              ? "Link a channel to tag the people who can see it."
              : "People you tag are invited, and reminded before a timed event starts."}
          </Hint>

          <SectionLabel>Location</SectionLabel>
          {map ? <LocationPreview location={map} /> : null}
          <View style={styles.buttons}>
            <Button
              title={location ? "Change pin" : "Choose on map"}
              variant="secondary"
              icon="map-pin"
              style={styles.button}
              onPress={() => setPicker("location")}
              disabled={locked}
            />
            {location ? (
              <Button title="Remove" variant="ghost" onPress={() => setLocation(null)} disabled={locked} />
            ) : null}
          </View>

          {error ? (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
        </View>
        <Button
          title={event ? "Save changes" : "Create event"}
          onPress={() => void save()}
          loading={busy}
          disabled={picking || attendeesUnavailable}
        />
      </ScrollView>

      <DatePickerSheet
        visible={picker === "startDate"}
        title="Start date"
        value={startDate}
        onClose={() => setPicker(null)}
        onSelect={setStartDate}
      />
      <DatePickerSheet
        visible={picker === "endDate"}
        title="End date"
        value={endDate}
        clearLabel="Same day"
        onClose={() => setPicker(null)}
        onSelect={setEndDate}
      />
      <TimePickerSheet
        visible={picker === "startTime"}
        title="Start time"
        value={startTime}
        onClose={() => setPicker(null)}
        onSelect={(value) => {
          setStartTime(value);
          // a first start time suggests an hour-long event, where that still ends the same day
          const hour = Number(value.slice(0, 2));
          if (!endTime && hour < 23) setEndTime(timeValue(hour + 1, Number(value.slice(3, 5))));
        }}
      />
      <TimePickerSheet
        visible={picker === "endTime"}
        title="End time"
        value={endTime || startTime}
        onClose={() => setPicker(null)}
        onSelect={setEndTime}
      />
      <ChannelPickerSheet
        visible={picker === "channel"}
        channels={channels}
        value={channelId}
        onClose={() => setPicker(null)}
        onSelect={(id) => {
          if (id === channelId) return;
          setChannelId(id);
          setChannelChanged(true);
          if (id === null) {
            setAttendeeIds([]);
            setAttendeesChanged(true);
          }
        }}
      />
      <AttendeePickerSheet
        visible={picker === "attendees"}
        serverId={serverId}
        members={options.members}
        selected={selectedAttendees}
        loading={options.loading}
        error={options.error}
        onRetry={options.reload}
        onClose={() => setPicker(null)}
        onChange={(ids) => {
          setAttendeeIds(ids);
          setAttendeesChanged(true);
          setAttendeesEdited(true);
        }}
      />
      <LocationPickerSheet
        visible={picker === "location"}
        onClose={() => setPicker(null)}
        onSelect={(url) => {
          setPicker(null);
          setLocation(url);
        }}
      />
    </>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: {
    paddingHorizontal: 20,
    gap: 16,
  },
  form: {
    gap: 12,
  },
  banner: {
    width: "100%",
    aspectRatio: 3,
    borderRadius: 12,
    backgroundColor: colors.panel,
  },
  buttons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  button: {
    flex: 1,
  },
  description: {
    minHeight: 96,
    textAlignVertical: "top",
  },
  error: {
    ...type.small,
    color: colors.danger,
  },
}));
