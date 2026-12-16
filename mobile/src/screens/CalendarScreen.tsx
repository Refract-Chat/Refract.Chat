import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  calendarEventHasEnded,
  calendarEventStartTime,
  calendarEventsOn,
  calendarPeriod,
  ChannelType,
  localDateFromValue,
  localDateValue,
  orderCalendarEvents,
  toApiErrorResponse,
  type ICalendarEvent,
  type IChannel,
} from "@refract-chat/sdk";

import { Button } from "../components/Button";
import { EventCard } from "../components/calendar/EventCard";
import { MonthBar, MonthGrid, type DayMark } from "../components/calendar/MonthGrid";
import { Icon, type IconName } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Hint } from "../components/SettingsRows";
import { Text } from "../components/Text";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useCalendarInbox } from "../hooks/useCalendarInbox";
import { useCalendarEvents, useCalendarUnread } from "../hooks/useServerCalendar";
import {
  CALENDAR_CARD_REACH_DAYS,
  calendarCardWindow,
  formatEventHours,
  formatLongDay,
  serverHasCalendar,
} from "../lib/calendar";
import { calendarInbox, invitationFor } from "../lib/calendarInbox";
import { mediaSource } from "../lib/media";
import { canChangeServerSetting } from "../lib/serverSettings";
import type { RootStackParamList } from "../navigation/types";
import { radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "Calendar">;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const firstOfMonth = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);

/**
 * A server's events. It opens on cards to swipe through, one event each with
 * its banner and details, starting at the next one coming up: later events are
 * a swipe to the left, earlier ones a swipe to the right. The button in the
 * header swaps the cards for a month calendar, and back.
 */
export function CalendarScreen({ navigation, route }: Props) {
  const { serverId } = route.params;
  const styles = useStyles();
  const { colors } = useTheme();
  const { servers } = useData();
  const { user, instanceUrl, token } = useSession();
  const server = servers.find((entry) => entry.id === serverId);
  const enabled = serverHasCalendar(server);
  const canCreate = enabled && canChangeServerSetting(server, user, "create_events");
  const canUpdate = enabled && canChangeServerSetting(server, user, "update_events");
  const canDelete = enabled && canChangeServerSetting(server, user, "delete_events");

  const [view, setView] = useState<"cards" | "calendar">("cards");
  // the day the cards reach out from: today, or the day of an event opened from further away
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const reach = useMemo(() => calendarCardWindow(anchor), [anchor]);
  const cards = useCalendarEvents(serverId, enabled && view === "cards", reach.from, reach.to);
  const unread = useCalendarUnread(serverId, enabled);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [month, setMonth] = useState(() => firstOfMonth(new Date()));
  const [day, setDay] = useState(() => localDateValue(new Date()));

  // An event stays marked "New" for the rest of this visit, after showing it has cleared it from the count.
  const fresh = useRef(new Set<number>());
  for (const id of unread.eventIds) fresh.current.add(id);

  /** Show one event's card, moving the cards to its day when it is beyond their reach. */
  const showEvent = useCallback((eventId: number, on: Date) => {
    setAnchor((current) => {
      const within = calendarCardWindow(current);
      return on >= within.from && on < within.to ? current : startOfDay(on);
    });
    setCurrentId(eventId);
    setView("cards");
  }, []);

  // arriving with an event to show: one just saved, or one opened from elsewhere
  const { eventId: wantedId, day: wantedDay, focus } = route.params;
  const reloadCards = cards.reload;
  useEffect(() => {
    if (wantedId === undefined) return;
    if (wantedDay) {
      showEvent(wantedId, localDateFromValue(wantedDay));
      reloadCards();
      return;
    }
    let current = true;
    api.calendar.get(serverId, wantedId).then(
      (result) => {
        if (current) showEvent(wantedId, new Date(calendarEventStartTime(result.event)));
      },
      // an event that has gone leaves the cards where they were
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [serverId, wantedId, wantedDay, focus, showEvent, reloadCards]);

  const ordered = useMemo(() => orderCalendarEvents(cards.events), [cards.events]);

  // A card shows an event's details, so the one on screen is no longer new,
  // and neither is an invitation to it.
  const markSeen = unread.markSeen;
  const unreadIds = unread.eventIds;
  const inbox = useCalendarInbox();
  useEffect(() => {
    if (view !== "cards" || currentId === null) return;
    if (!ordered.events.some((event) => event.id === currentId)) return;
    if (unreadIds.includes(currentId)) void markSeen(currentId).catch(() => undefined);
    const invitation = invitationFor(inbox, currentId);
    if (invitation && !invitation.readAt) void calendarInbox.markRead(invitation.id).catch(() => undefined);
  }, [view, currentId, unreadIds, ordered, markSeen, inbox]);

  const create = () =>
    navigation.navigate("CalendarEventForm", { serverId, date: view === "calendar" ? day : undefined });
  const edit = useCallback(
    (event: ICalendarEvent) => navigation.navigate("CalendarEventForm", { serverId, eventId: event.id }),
    [navigation, serverId],
  );
  const remove = useCallback(
    (event: ICalendarEvent) => {
      Alert.alert("Delete this event?", `"${event.name}" and its reminders will be removed for everyone.`, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            api.calendar
              .remove(serverId, event.id)
              .then(reloadCards, (cause) =>
                Alert.alert("Couldn't delete the event", toApiErrorResponse(cause).message ?? "Try again."),
              );
          },
        },
      ]);
    },
    [serverId, reloadCards],
  );
  const openChannel = useCallback(
    (channel: IChannel) => {
      // a voice channel's stage is opened to look at: joining is a choice made there
      if (channel.type === ChannelType.SERVER_VOICE) {
        navigation.navigate("VoiceStage", { channelId: channel.id, serverId: channel.serverId });
      } else {
        navigation.navigate("Channel", { channelId: channel.id, serverId: channel.serverId });
      }
    },
    [navigation],
  );
  const openBanner = useCallback(
    (event: ICalendarEvent) => {
      const source = instanceUrl ? mediaSource(instanceUrl, token, event.banner) : null;
      if (source) navigation.navigate("ImageViewer", { source, title: event.name });
    },
    [navigation, instanceUrl, token],
  );

  const tool = (icon: IconName, label: string, onPress: () => void, primary = false) => (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.tool, primary && styles.toolPrimary, pressed && styles.toolPressed]}>
      <Icon name={icon} size={19} color={primary ? colors.onAccent : colors.text} />
    </Pressable>
  );

  return (
    <Screen>
      <ScreenHeader
        label={server?.name ?? "Server"}
        title="Events"
        onBack={() => navigation.goBack()}
        right={
          enabled ? (
            <View style={styles.tools}>
              {view === "cards"
                ? tool("calendar-days", "Show the calendar", () => setView("calendar"))
                : tool("gallery-horizontal", "Show event cards", () => setView("cards"))}
              {canCreate ? tool("plus", "Create event", create, true) : null}
            </View>
          ) : null
        }
      />
      {!enabled ? (
        <Hint>This server's calendar is unavailable.</Hint>
      ) : view === "calendar" ? (
        <MonthView
          serverId={serverId}
          month={month}
          day={day}
          unreadIds={unread.eventIds}
          canCreate={canCreate}
          onMonth={setMonth}
          onDay={setDay}
          onCreate={create}
          onOpen={(event) => showEvent(event.id, new Date(calendarEventStartTime(event)))}
        />
      ) : !cards.loaded ? (
        cards.error ? (
          <View style={styles.status}>
            <Text style={styles.statusText}>{cards.error}</Text>
            <Button title="Try again" icon="refresh-cw" variant="secondary" onPress={cards.reload} />
          </View>
        ) : (
          <ActivityIndicator color={colors.accent} style={styles.loading} />
        )
      ) : ordered.events.length === 0 ? (
        <View style={styles.status}>
          <Icon name="calendar-days" size={30} color={colors.faint} />
          <Text style={styles.statusTitle}>No events to show</Text>
          <Text style={styles.statusText}>
            Nothing is planned within {CALENDAR_CARD_REACH_DAYS} days of{" "}
            {localDateValue(anchor) === localDateValue(new Date()) ? "today" : formatLongDay(anchor)}. The calendar
            reaches further.
          </Text>
          {canCreate ? <Button title="Create event" icon="plus" onPress={create} /> : null}
          <Button
            title="Show the calendar"
            icon="calendar-days"
            variant="secondary"
            onPress={() => setView("calendar")}
          />
        </View>
      ) : (
        <EventPager
          events={ordered.events}
          next={ordered.next}
          currentId={currentId}
          fresh={fresh.current}
          canUpdate={canUpdate}
          canDelete={canDelete}
          onShow={setCurrentId}
          onEdit={edit}
          onDelete={remove}
          onOpenChannel={openChannel}
          onOpenBanner={openBanner}
        />
      )}
    </Screen>
  );
}

/** The cards, one to a page, in the order the events happen. */
function EventPager({
  events,
  next,
  currentId,
  fresh,
  canUpdate,
  canDelete,
  onShow,
  onEdit,
  onDelete,
  onOpenChannel,
  onOpenBanner,
}: {
  events: ICalendarEvent[];
  /** where now falls: the first event that has not ended */
  next: number;
  currentId: number | null;
  fresh: Set<number>;
  canUpdate: boolean;
  canDelete: boolean;
  onShow: (eventId: number) => void;
  onEdit: (event: ICalendarEvent) => void;
  onDelete: (event: ICalendarEvent) => void;
  onOpenChannel: (channel: IChannel) => void;
  onOpenBanner: (event: ICalendarEvent) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const list = useRef<FlatList<ICalendarEvent>>(null);
  // the card being looked at if it is still here, otherwise the next one coming up
  const found = events.findIndex((event) => event.id === currentId);
  const index = found !== -1 ? found : next;
  // the page the list is resting on, so it is only moved when it is somewhere else
  const placed = useRef(index);
  const placedWidth = useRef(width);

  useEffect(() => {
    if (events[index].id !== currentId) onShow(events[index].id);
    // After a reload the same event can sit on another page, and turning the
    // phone changes every page's width.
    if (placed.current !== index || placedWidth.current !== width) {
      placed.current = index;
      placedWidth.current = width;
      list.current?.scrollToIndex({ index, animated: false });
    }
  }, [events, index, currentId, width, onShow]);

  // Only a swipe coming to rest says which card is being looked at. Reading it
  // from what happens to be on screen would, when a reload shifts the pages,
  // take a neighbour for the chosen card before the list is moved back to it.
  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const page = Math.max(0, Math.min(events.length - 1, Math.round(event.nativeEvent.contentOffset.x / width)));
    placed.current = page;
    if (events[page].id !== currentId) onShow(events[page].id);
  };

  const go = (to: number) => {
    if (to < 0 || to >= events.length || to === index) return;
    placed.current = to;
    // A jump over several cards goes straight there: sliding past the ones
    // between would show each of them, and so mark them as seen.
    list.current?.scrollToIndex({ index: to, animated: Math.abs(to - index) === 1 });
    onShow(events[to].id);
  };

  return (
    <View style={styles.pager}>
      <FlatList
        ref={list}
        data={events}
        keyExtractor={(event) => String(event.id)}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        initialScrollIndex={index}
        getItemLayout={(_, item) => ({ length: width, offset: width * item, index: item })}
        onScrollToIndexFailed={(info) => list.current?.scrollToOffset({ offset: info.index * width, animated: false })}
        onMomentumScrollEnd={settle}
        // what a card shows beyond its event: redraw the cards when any of it changes
        extraData={`${fresh.size}:${canUpdate}:${canDelete}`}
        initialNumToRender={1}
        maxToRenderPerBatch={2}
        windowSize={3}
        renderItem={({ item }) => (
          <View style={[styles.page, { width }]}>
            <EventCard
              event={item}
              isNew={fresh.has(item.id)}
              canUpdate={canUpdate}
              canDelete={canDelete}
              onEdit={onEdit}
              onDelete={onDelete}
              onOpenChannel={onOpenChannel}
              onOpenBanner={onOpenBanner}
            />
          </View>
        )}
      />
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <Pressable
          onPress={() => go(index - 1)}
          disabled={index === 0}
          accessibilityRole="button"
          accessibilityLabel="Earlier event"
          style={({ pressed }) => [styles.turn, index === 0 && styles.turnOff, pressed && styles.toolPressed]}>
          <Icon name="chevron-left" size={18} color={colors.text} />
          <Text style={styles.turnText}>Earlier</Text>
        </Pressable>
        <View style={styles.place}>
          <Text style={styles.placeText} accessibilityLiveRegion="polite">
            {index + 1} of {events.length}
          </Text>
          {index !== next ? (
            <Pressable onPress={() => go(next)} hitSlop={8} accessibilityRole="button">
              <Text style={styles.jump}>{calendarEventHasEnded(events[next]) ? "Latest" : "Next up"}</Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable
          onPress={() => go(index + 1)}
          disabled={index === events.length - 1}
          accessibilityRole="button"
          accessibilityLabel="Later event"
          style={({ pressed }) => [
            styles.turn,
            styles.turnLater,
            index === events.length - 1 && styles.turnOff,
            pressed && styles.toolPressed,
          ]}>
          <Text style={styles.turnText}>Later</Text>
          <Icon name="chevron-right" size={18} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
}

/** A month of days with a dot for each event, and the chosen day's events under it. */
function MonthView({
  serverId,
  month,
  day,
  unreadIds,
  canCreate,
  onMonth,
  onDay,
  onCreate,
  onOpen,
}: {
  serverId: number;
  month: Date;
  day: string;
  unreadIds: number[];
  canCreate: boolean;
  onMonth: (month: Date) => void;
  onDay: (day: string) => void;
  onCreate: () => void;
  onOpen: (event: ICalendarEvent) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const period = useMemo(() => calendarPeriod(month, "month"), [month]);
  // All-day events are stored as UTC dates: a day either side keeps the first and last days whole in any timezone.
  const from = useMemo(() => new Date(period.start.getTime() - 86400000), [period]);
  const to = useMemo(() => new Date(period.end.getTime() + 86400000), [period]);
  const { events, loaded, loading, error, reload } = useCalendarEvents(serverId, true, from, to);
  const marks = useMemo(() => {
    const result: Record<string, DayMark> = {};
    for (const date of period.days) {
      const on = calendarEventsOn(events, date);
      if (on.length) {
        result[localDateValue(date)] = { count: on.length, unread: on.some((event) => unreadIds.includes(event.id)) };
      }
    }
    return result;
  }, [events, period, unreadIds]);
  const chosen = localDateFromValue(day);
  const dayEvents = useMemo(() => calendarEventsOn(events, localDateFromValue(day)), [events, day]);
  const today = localDateValue(new Date());

  return (
    <ScrollView
      contentContainerStyle={[styles.month, { paddingBottom: insets.bottom + 24 }]}
      refreshControl={
        <RefreshControl
          refreshing={loaded && loading}
          onRefresh={reload}
          tintColor={colors.accent}
          colors={[colors.accent]}
          progressBackgroundColor={colors.panel}
        />
      }>
      <View style={styles.grid}>
        <MonthBar month={month} onChange={onMonth}>
          {day !== today || firstOfMonth(new Date()).getTime() !== month.getTime() ? (
            <Pressable
              onPress={() => {
                onMonth(firstOfMonth(new Date()));
                onDay(today);
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={({ pressed }) => [styles.today, pressed && styles.toolPressed]}>
              <Text style={styles.todayText}>Today</Text>
            </Pressable>
          ) : null}
        </MonthBar>
        <MonthGrid
          month={month}
          selected={day}
          marks={marks}
          onSelect={(value) => {
            onDay(value);
            // a day of the month before or after turns the page to it
            const picked = localDateFromValue(value);
            if (picked.getMonth() !== month.getMonth()) onMonth(firstOfMonth(picked));
          }}
        />
      </View>

      <Text style={styles.dayHeading} accessibilityRole="header">
        {formatLongDay(chosen)}
      </Text>
      {error ? (
        <View style={styles.dayNotice}>
          <Text style={styles.statusText}>{error}</Text>
          <Button title="Try again" icon="refresh-cw" variant="secondary" onPress={reload} />
        </View>
      ) : !loaded ? (
        <ActivityIndicator color={colors.accent} style={styles.dayLoading} />
      ) : dayEvents.length === 0 ? (
        <View style={styles.dayNotice}>
          <Text style={styles.statusText}>Nothing planned on this day.</Text>
          {canCreate ? <Button title="Create event" icon="plus" variant="secondary" onPress={onCreate} /> : null}
        </View>
      ) : (
        dayEvents.map((event) => (
          <Pressable
            key={event.id}
            onPress={() => onOpen(event)}
            accessibilityRole="button"
            accessibilityLabel={`${event.name}, ${formatEventHours(event)}${unreadIds.includes(event.id) ? ", new" : ""}`}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
            <View style={styles.rowBar} />
            <View style={styles.rowText}>
              <Text style={styles.rowHours}>{formatEventHours(event)}</Text>
              <Text style={styles.rowName} numberOfLines={2}>
                {event.name}
              </Text>
            </View>
            {unreadIds.includes(event.id) ? <View style={styles.rowNew} /> : null}
            <Icon name="chevron-right" size={17} color={colors.faint} />
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors, type) => ({
  tools: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 2,
  },
  tool: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  toolPrimary: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  toolPressed: {
    opacity: 0.7,
  },
  loading: {
    marginTop: 60,
  },
  status: {
    alignItems: "stretch",
    gap: 12,
    paddingHorizontal: 32,
    paddingTop: 48,
  },
  statusTitle: {
    ...type.heading,
    textAlign: "center",
  },
  statusText: {
    ...type.small,
    color: colors.faint,
    textAlign: "center",
    lineHeight: 19,
  },
  pager: {
    flex: 1,
  },
  page: {
    paddingHorizontal: 16,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  turn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 44,
    paddingLeft: 8,
    paddingRight: 14,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  turnLater: {
    paddingLeft: 14,
    paddingRight: 8,
  },
  turnOff: {
    opacity: 0.35,
  },
  turnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  place: {
    flex: 1,
    alignItems: "center",
    gap: 2,
  },
  placeText: {
    ...type.small,
    fontVariant: ["tabular-nums"],
  },
  jump: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: "600",
  },
  month: {
    paddingHorizontal: 16,
    gap: 10,
  },
  grid: {
    padding: 12,
    borderRadius: radius.dock,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  today: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  todayText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "600",
  },
  dayHeading: {
    ...type.label,
    marginTop: 10,
    marginLeft: 4,
  },
  dayLoading: {
    marginTop: 24,
  },
  dayNotice: {
    gap: 12,
    paddingVertical: 16,
    paddingHorizontal: 16,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 60,
    paddingVertical: 10,
    paddingRight: 12,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    overflow: "hidden",
  },
  rowPressed: {
    backgroundColor: colors.surfaceHover,
  },
  rowBar: {
    alignSelf: "stretch",
    width: 4,
    marginVertical: -10,
    backgroundColor: colors.accent,
  },
  rowText: {
    flex: 1,
    gap: 3,
  },
  rowHours: {
    ...type.tiny,
    color: colors.accent,
    fontWeight: "600",
  },
  rowName: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "500",
  },
  rowNew: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.badge,
  },
}));
