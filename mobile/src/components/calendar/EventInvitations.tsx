import React, { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useNavigation } from "@react-navigation/native";

import type { ICalendarInvitation } from "@refract-chat/sdk";

import { useData } from "../../contexts/DataContext";
import { makeStyles, useTheme } from "../../contexts/ThemeContext";
import { useCalendarInbox } from "../../hooks/useCalendarInbox";
import { formatEventWhen } from "../../lib/calendar";
import { calendarInbox, currentInvitations, invitationsAwaitingAnswer } from "../../lib/calendarInbox";
import type { RootNavigation } from "../../navigation/types";
import { radius } from "../../theme";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Sheet, SheetScrollView } from "../Sheet";
import { Text } from "../Text";
import { UnreadBadge } from "../UnreadBadge";
import { InvitationResponse } from "./InvitationResponse";

/**
 * The way to the account's event invitations, from every server at once: a row
 * that appears while there are any for events still to come, with the number
 * waiting for an answer, opening them as a list to answer or look at.
 */
export function EventInvitationsRow() {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation<RootNavigation>();
  const inbox = useCalendarInbox();
  const [open, setOpen] = useState(false);
  // the event to show once the sheet has gone: a screen can't be opened under a sheet
  const next = useRef<ICalendarInvitation | null>(null);
  const invitations = currentInvitations(inbox);
  const waiting = invitationsAwaitingAnswer(inbox);
  if (invitations.length === 0 && !open) return null;

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={waiting > 0 ? `Event invitations, ${waiting} waiting for your answer` : "Event invitations"}
        style={({ pressed }) => [styles.entry, pressed && styles.pressed]}>
        <Icon name="calendar-days" size={18} color={colors.text} />
        <View style={styles.entryText}>
          <Text style={styles.entryTitle}>Event invitations</Text>
          <Text style={styles.entryDetail} numberOfLines={1}>
            {waiting > 0
              ? `${waiting} waiting for your answer`
              : `${invitations.length} answered, for events still to come`}
          </Text>
        </View>
        <UnreadBadge count={waiting} />
        <Icon name="chevron-right" size={17} color={colors.faint} />
      </Pressable>
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        onDismiss={() => {
          const invitation = next.current;
          next.current = null;
          if (invitation)
            navigation.navigate("Calendar", {
              serverId: invitation.event.serverId,
              eventId: invitation.event.id,
              focus: Date.now(),
            });
        }}
        title="Event invitations">
        <SheetScrollView>
          {inbox.error ? (
            <View style={styles.notice}>
              <Text style={styles.noticeText}>{inbox.error}</Text>
              <Button title="Try again" variant="secondary" onPress={() => void calendarInbox.load()} />
            </View>
          ) : null}
          {invitations.map((invitation) => (
            <InvitationCard
              key={invitation.id}
              invitation={invitation}
              onOpen={() => {
                next.current = invitation;
                setOpen(false);
              }}
            />
          ))}
          {invitations.length === 0 && !inbox.error ? (
            <Text style={styles.noticeText}>No invitations to events still to come.</Text>
          ) : null}
        </SheetScrollView>
      </Sheet>
    </>
  );
}

function InvitationCard({ invitation, onOpen }: { invitation: ICalendarInvitation; onOpen: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { displayName } = useData();
  const { event } = invitation;
  return (
    <View style={styles.card}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${event.name}, view event`}
        style={({ pressed }) => [styles.cardHeading, pressed && styles.pressed]}>
        <View style={styles.entryText}>
          <Text style={styles.cardTitle} numberOfLines={2}>
            {event.name}
          </Text>
          <Text style={styles.entryDetail} numberOfLines={1}>
            {displayName(invitation.invitedBy, event.serverId)} invited you · {invitation.serverName}
          </Text>
          <Text style={styles.cardWhen}>{formatEventWhen(event)}</Text>
        </View>
        {!invitation.readAt ? (
          <View style={styles.fresh}>
            <Text style={styles.freshText}>New</Text>
          </View>
        ) : null}
        <Icon name="chevron-right" size={17} color={colors.faint} />
      </Pressable>
      <InvitationResponse invitation={invitation} />
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  entry: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    marginBottom: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  pressed: {
    opacity: 0.7,
  },
  entryText: {
    flex: 1,
    gap: 2,
  },
  entryTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  entryDetail: {
    ...type.tiny,
  },
  card: {
    gap: 10,
    marginBottom: 10,
    padding: 12,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  cardHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  cardTitle: {
    ...type.heading,
  },
  cardWhen: {
    ...type.small,
    marginTop: 2,
  },
  fresh: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.badge,
  },
  freshText: {
    color: colors.onBadge,
    fontSize: 11,
    fontWeight: "700",
  },
  notice: {
    gap: 12,
    paddingVertical: 12,
  },
  noticeText: {
    ...type.small,
    color: colors.faint,
    textAlign: "center",
    paddingVertical: 12,
  },
}));
