import React, { useState } from "react";
import { Pressable, View } from "react-native";

import {
  CALENDAR_ATTENDANCE_LABELS,
  CALENDAR_RESPONSE_ACTIONS,
  toApiErrorResponse,
  type CalendarAttendanceStatus,
  type ICalendarInvitation,
} from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../../contexts/ThemeContext";
import { calendarInbox } from "../../lib/calendarInbox";
import { alpha, radius } from "../../theme";
import { Icon, type IconName } from "../Icon";
import { Text } from "../Text";

type Answer = Exclude<CalendarAttendanceStatus, "pending">;

const ANSWERS: { status: Answer; icon: IconName }[] = [
  { status: "accepted", icon: "check" },
  { status: "tentative", icon: "clock" },
  { status: "declined", icon: "x" },
];

/**
 * The three answers to an invitation, as the web words them. The one given is
 * filled in; it can be changed for as long as the invitation stands. Only
 * someone who accepts is reminded before the event starts.
 */
export function InvitationResponse({ invitation }: { invitation: ICalendarInvitation }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [busy, setBusy] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (status: Answer) => {
    if (busy || invitation.status === status) return;
    setBusy(status);
    setError(null);
    try {
      await calendarInbox.respond(invitation.id, status);
    } catch (cause) {
      setError(toApiErrorResponse(cause).message || "Your answer couldn't be saved. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.wrap}>
      <View
        style={styles.row}
        accessibilityRole="radiogroup"
        accessibilityLabel={`Respond to ${invitation.event.name}`}>
        {ANSWERS.map(({ status, icon }) => {
          const chosen = invitation.status === status;
          const tint = status === "declined" ? colors.danger : colors.accent;
          return (
            <Pressable
              key={status}
              onPress={() => void answer(status)}
              disabled={busy !== null}
              accessibilityRole="radio"
              accessibilityState={{ selected: chosen, busy: busy === status, disabled: busy !== null }}
              accessibilityLabel={CALENDAR_RESPONSE_ACTIONS[status]}
              style={({ pressed }) => [
                styles.answer,
                chosen && { borderColor: tint, backgroundColor: alpha(tint, 0.18) },
                (pressed || busy === status) && styles.pressed,
              ]}>
              <Icon name={icon} size={15} color={chosen ? tint : colors.muted} />
              <Text style={[styles.answerText, chosen && { color: tint }]} numberOfLines={1}>
                {CALENDAR_RESPONSE_ACTIONS[status]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.note} accessibilityLiveRegion="polite">
        {invitation.status === "pending"
          ? "You'll be reminded before it starts only if you accept."
          : `Your answer: ${CALENDAR_ATTENDANCE_LABELS[invitation.status]}${
              invitation.status === "accepted" ? ". You'll be reminded before it starts." : ""
            }`}
      </Text>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  wrap: {
    gap: 8,
  },
  row: {
    flexDirection: "row",
    gap: 6,
  },
  answer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  pressed: {
    opacity: 0.6,
  },
  answerText: {
    flexShrink: 1,
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  note: {
    ...type.tiny,
  },
  error: {
    ...type.small,
    color: colors.danger,
  },
}));
