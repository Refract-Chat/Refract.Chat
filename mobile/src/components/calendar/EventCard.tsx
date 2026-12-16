import React, { memo } from "react";
import { Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import {
  CALENDAR_EVENT_LOCKED_MESSAGE,
  ChannelType,
  calendarEventCanBeEdited,
  parseOpenStreetMapLocation,
  type CalendarAttendanceStatus,
  type ICalendarEvent,
  type IChannel,
} from "@refract-chat/sdk";

import { useData } from "../../contexts/DataContext";
import { useCalendarInbox } from "../../hooks/useCalendarInbox";
import { invitationFor } from "../../lib/calendarInbox";
import { useSession } from "../../contexts/SessionContext";
import { makeStyles, useTheme } from "../../contexts/ThemeContext";
import { ATTENDANCE_LABELS, attendanceSummary, eventTiming, formatEventWhen } from "../../lib/calendar";
import { mediaSource } from "../../lib/media";
import { alpha, radius, type Palette } from "../../theme";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { LocationPreview } from "../LocationPreview";
import { Text } from "../Text";
import { InvitationResponse } from "./InvitationResponse";

interface EventCardProps {
  event: ICalendarEvent;
  /** not opened before this visit */
  isNew: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  onEdit: (event: ICalendarEvent) => void;
  onDelete: (event: ICalendarEvent) => void;
  onOpenChannel: (channel: IChannel) => void;
  onOpenBanner: (event: ICalendarEvent) => void;
}

function responseColor(colors: Palette, status: CalendarAttendanceStatus): string {
  // the web's outlines: green accepted, amber tentative, red declined, grey for no answer
  return status === "accepted"
    ? colors.online
    : status === "tentative"
      ? colors.idle
      : status === "declined"
        ? colors.danger
        : colors.offline;
}

/**
 * One event, whole: its banner, when it is, what it is about, where to talk
 * about it, who is going and where. The Events screen pages through these
 * side by side; a long one scrolls inside its own card.
 */
export const EventCard = memo(function EventCard({
  event,
  isNew,
  canUpdate,
  canDelete,
  onEdit,
  onDelete,
  onOpenChannel,
  onOpenBanner,
}: EventCardProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { instanceUrl, token } = useSession();
  const { findChannel, displayName } = useData();
  // the viewer's own invitation, when they were asked to this event: where they answer it
  const invitation = invitationFor(useCalendarInbox(), event.id);
  const timing = eventTiming(event);
  // an event under way or over can be deleted, but no longer changed
  const editable = calendarEventCanBeEdited(event);
  const banner = instanceUrl ? mediaSource(instanceUrl, token, event.banner) : null;
  // the server leaves the channel out for anyone who cannot see it
  const channel = event.channelId === null ? undefined : findChannel(event.channelId);
  const map = event.location ? parseOpenStreetMapLocation(event.location) : null;

  return (
    <View style={styles.card}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {banner ? (
          <Pressable
            onPress={() => onOpenBanner(event)}
            accessibilityRole="imagebutton"
            accessibilityLabel={`${event.name} banner`}
            accessibilityHint="Opens the picture">
            <Image source={banner} resizeMode="cover" style={styles.banner} />
          </Pressable>
        ) : (
          <View style={styles.banner} accessible={false}>
            <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
              <Defs>
                <RadialGradient id={`event-glow-${event.id}`} cx="18%" cy="0%" rx="95%" ry="150%">
                  <Stop offset="0" stopColor={colors.accent} stopOpacity={0.4} />
                  <Stop offset="1" stopColor={colors.accent} stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Rect width="100%" height="100%" fill={colors.raised} />
              <Rect width="100%" height="100%" fill={`url(#event-glow-${event.id})`} />
            </Svg>
            <Icon name="calendar-days" size={34} color={alpha(colors.text, 0.55)} />
          </View>
        )}

        <View style={styles.body}>
          <View style={styles.chips}>
            <View
              style={[
                styles.chip,
                timing.state === "now" && styles.chipNow,
                timing.state === "past" && styles.chipPast,
              ]}>
              <Text
                style={[
                  styles.chipText,
                  timing.state === "now" && styles.chipNowText,
                  timing.state === "past" && styles.chipPastText,
                ]}>
                {timing.label}
              </Text>
            </View>
            {isNew ? (
              <View style={[styles.chip, styles.chipNew]}>
                <Text style={[styles.chipText, styles.chipNewText]}>New</Text>
              </View>
            ) : null}
          </View>

          <Text style={styles.name} accessibilityRole="header">
            {event.name}
          </Text>

          <View style={styles.line}>
            <Icon name="clock" size={16} color={colors.muted} />
            <View style={styles.lineText}>
              <Text style={styles.when}>{formatEventWhen(event)}</Text>
              <Text style={styles.note}>
                {event.allDay
                  ? "All-day events do not send reminders."
                  : `Times shown in ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
              </Text>
            </View>
          </View>

          {invitation ? (
            <View style={styles.section}>
              <View style={styles.sectionHeading}>
                <Icon name="calendar-days" size={15} color={colors.text} />
                <Text style={styles.sectionTitle}>{displayName(invitation.invitedBy, event.serverId)} invited you</Text>
              </View>
              <InvitationResponse invitation={invitation} />
            </View>
          ) : null}

          {event.description ? (
            <Text style={styles.description} selectable>
              {event.description}
            </Text>
          ) : null}

          {channel ? (
            <Pressable
              onPress={() => onOpenChannel(channel)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${channel.name ?? "channel"}`}
              style={({ pressed }) => [styles.channel, pressed && styles.channelPressed]}>
              <Icon
                name={channel.type === ChannelType.SERVER_VOICE ? "headphones" : "hash"}
                size={15}
                color={colors.text}
              />
              <Text style={styles.channelName} numberOfLines={1}>
                {channel.name ?? "channel"}
              </Text>
              <Icon name="chevron-right" size={15} color={colors.faint} />
            </Pressable>
          ) : null}

          {event.attendeeIds.length > 0 ? (
            <View style={styles.section}>
              <View style={styles.sectionHeading}>
                <Icon name="users" size={15} color={colors.text} />
                <Text style={styles.sectionTitle}>Attendees</Text>
                <Text style={styles.note}>{attendanceSummary(event)}</Text>
              </View>
              <View style={styles.people}>
                {event.attendeeIds.map((userId) => {
                  const status = event.attendeeResponses?.[userId] ?? "pending";
                  const name = displayName(userId, event.serverId);
                  return (
                    <View
                      key={userId}
                      accessible
                      accessibilityLabel={`${name}: ${ATTENDANCE_LABELS[status]}`}
                      style={[styles.person, { borderColor: responseColor(colors, status) }]}>
                      <View style={[styles.personDot, { backgroundColor: responseColor(colors, status) }]} />
                      <Text style={styles.personName} numberOfLines={1}>
                        {name}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {map ? (
            <View style={styles.section}>
              <View style={styles.sectionHeading}>
                <Icon name="map-pin" size={15} color={colors.text} />
                <Text style={styles.sectionTitle}>Location</Text>
              </View>
              <LocationPreview location={map} />
            </View>
          ) : null}

          {canUpdate && !editable ? <Text style={styles.note}>{CALENDAR_EVENT_LOCKED_MESSAGE}</Text> : null}

          {(canUpdate && editable) || canDelete ? (
            <View style={styles.actions}>
              {canUpdate && editable ? (
                <Button
                  title="Edit event"
                  icon="pencil"
                  variant="secondary"
                  style={styles.action}
                  onPress={() => onEdit(event)}
                />
              ) : null}
              {canDelete ? (
                <Button
                  title="Delete"
                  icon="trash-2"
                  variant="danger"
                  style={styles.action}
                  onPress={() => onDelete(event)}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
});

const useStyles = makeStyles((colors, type) => ({
  card: {
    flex: 1,
    borderRadius: radius.dock,
    borderWidth: 1,
    borderColor: colors.line,
    borderTopColor: colors.highlight,
    backgroundColor: colors.panel,
    overflow: "hidden",
  },
  content: {
    paddingBottom: 18,
  },
  banner: {
    width: "100%",
    aspectRatio: 3,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.raised,
  },
  body: {
    gap: 14,
    paddingHorizontal: 18,
    paddingTop: 16,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  chipText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "600",
  },
  chipNow: {
    backgroundColor: colors.accent,
  },
  chipNowText: {
    color: colors.onAccent,
  },
  chipPast: {
    backgroundColor: colors.surface,
  },
  chipPastText: {
    color: colors.faint,
  },
  chipNew: {
    backgroundColor: colors.badge,
  },
  chipNewText: {
    color: colors.onBadge,
  },
  name: {
    ...type.title,
    lineHeight: 28,
  },
  line: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  lineText: {
    flex: 1,
    gap: 3,
  },
  when: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "500",
    lineHeight: 20,
  },
  note: {
    ...type.tiny,
    flexShrink: 1,
  },
  description: {
    ...type.body,
    color: colors.muted,
  },
  channel: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 8,
    maxWidth: "100%",
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  channelPressed: {
    backgroundColor: colors.accentBg,
  },
  channelName: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  section: {
    gap: 10,
  },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "600",
  },
  people: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  person: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    backgroundColor: colors.input,
  },
  personDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  personName: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 13,
  },
  actions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 4,
  },
  action: {
    flex: 1,
    minHeight: 44,
  },
}));
