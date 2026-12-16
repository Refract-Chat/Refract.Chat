import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  calendarMinutesUntil,
  isApiErrorResponse,
  resolveCalendarReminderPreferences,
  SocketEventType,
  type ICalendarInvitationsUpdatedEvent,
  type ICalendarReminder,
} from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useToast } from "../contexts/ToastContext";
import { appAudio } from "../lib/appAudio";
import { formatEventWhen } from "../lib/calendar";
import { calendarInbox } from "../lib/calendarInbox";
import {
  areNotificationsSuppressed,
  dismissPushNotifications,
  markForegroundEventNotice,
} from "../lib/pushNotifications";
import { pushTargetMatchesSession } from "../lib/pushTarget";
import { navigationRef } from "../navigation/ref";
import { radius } from "../theme";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Text } from "./Text";

const reminderKey = (reminder: ICalendarReminder) => `${reminder.id}:${reminder.stage}:${reminder.dueAt}`;

function openEvent(serverId: number, eventId: number) {
  if (navigationRef.isReady()) navigationRef.navigate("Calendar", { serverId, eventId, focus: Date.now() });
}

/**
 * Event invitations and reminders while the app is open. (Closed, the same
 * news arrives as a push: lib/pushBackground.)
 *
 * - Keeps the account's invitations current (lib/calendarInbox) and tells of
 *   a new one with the notification sound and a banner.
 * - Shows the reminder for an event about to start, with a way to see it, put
 *   it off until five minutes before, or dismiss it. Dismissing and snoozing
 *   carry to the account's other devices, as theirs do here.
 *
 * Whether an event may alert this person at all is the server's call: only
 * events they created or accepted are reminded, and Do Not Disturb, their
 * notification settings for the server and channel, and muted people all keep
 * an alert from being sent. A reminder held back that way arrives once
 * whatever held it ends, if the event has not started.
 */
export function CalendarAlertsBridge() {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { user, instanceUrl, status } = useSession();
  const { socket } = useSocket();
  const { preferences } = usePreferences();
  const { displayName } = useData();
  const { show } = useToast();
  const userId = status === "signedIn" ? (user?.id ?? null) : null;
  const quiet = user?.activeStatus === "dnd";
  const remindersOn = resolveCalendarReminderPreferences(preferences).enabled && !quiet;
  const latest = useRef({ preferences, displayName, show, instanceUrl });
  latest.current = { preferences, displayName, show, instanceUrl };

  // --- invitations -----------------------------------------------------------
  useEffect(() => {
    calendarInbox.reset();
    if (userId === null) return;
    let active = true;

    const refresh = async () => {
      await calendarInbox.load();
      if (!active || !latest.current.instanceUrl) return;
      // an invitation answered or withdrawn takes its notification off the phone's shade
      const waiting = new Set(
        calendarInbox
          .get()
          .invitations.filter((invitation) => invitation.status === "pending")
          .map((invitation) => invitation.id),
      );
      const account = latest.current.instanceUrl;
      if (calendarInbox.get().loaded)
        await dismissPushNotifications(
          (target) =>
            target.type === "event_invitation" &&
            pushTargetMatchesSession(target, account, userId) &&
            !waiting.has(target.invitationId ?? 0),
        ).catch(() => undefined);
    };

    const announce = (invitationId: number) => {
      const invitation = calendarInbox.get().invitations.find((item) => item.id === invitationId);
      // answered or opened on another device while it was being read: nothing left to tell
      if (!invitation || invitation.status !== "pending" || invitation.readAt) return;
      if (AppState.currentState !== "active" || areNotificationsSuppressed()) return;
      const { event } = invitation;
      const account = latest.current.instanceUrl;
      // a push for the same invitation, still on its way, must not sound a second time
      if (account) markForegroundEventNotice("event_invitation", invitationId, { instanceUrl: account, userId });
      appAudio.play("danger");
      if (latest.current.preferences.enableToastNotifications === false) return;
      latest.current.show({
        id: `event-invitation:${invitationId}`,
        title: `${latest.current.displayName(invitation.invitedBy, event.serverId)} invited you to ${event.name}`,
        description: `${invitation.serverName} · ${formatEventWhen(event)}`,
        icon: "calendar-days",
        actionLabel: "View event",
        onPress: () => openEvent(event.serverId, event.id),
      });
    };

    void refresh();
    const reload = () => void refresh();
    const off = [
      socket.on("connect", reload),
      socket.on(SocketEventType.CALENDAR_INVITATIONS_UPDATED, (event: ICalendarInvitationsUpdatedEvent) => {
        const invitationId = event?.invitationId;
        void refresh().then(() => {
          if (active && event?.notify && typeof invitationId === "number") announce(invitationId);
        });
      }),
      // an invitation carries its event and names its server
      socket.on(SocketEventType.CALENDAR_UPDATED, reload),
      socket.on(SocketEventType.SERVER_MEMBER_LEFT, reload),
      socket.on(SocketEventType.SERVER_UPDATED, reload),
      socket.on(SocketEventType.SERVER_DELETED, reload),
    ];
    return () => {
      active = false;
      off.forEach((unsubscribe) => unsubscribe());
    };
  }, [userId, instanceUrl, socket]);

  // --- reminders -------------------------------------------------------------
  const [reminders, setReminders] = useState<ICalendarReminder[]>([]);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const refreshReminders = useRef<() => void>(() => {});
  const notified = useRef(new Set<string>());
  const mutating = useRef(false);

  useEffect(() => {
    setReminders([]);
    setBusy(false);
    mutating.current = false;
    notified.current.clear();
    if (userId === null || !remindersOn) return;
    let active = true;
    let sequence = 0;

    const refresh = async () => {
      if (mutating.current) return;
      const current = ++sequence;
      try {
        const result = await api.calendar.pendingReminders();
        if (!active || current !== sequence || mutating.current) return;
        const pending = result.reminders.filter(
          (reminder) =>
            reminder.userId === userId &&
            !reminder.event.allDay &&
            new Date(reminder.event.startsAt).getTime() > Date.now(),
        );
        setReminders(pending);
        setNow(Date.now());
        const account = latest.current.instanceUrl;
        // one dismissed or snoozed on another device leaves this phone's shade too
        const held = new Set(pending.map((reminder) => reminder.id));
        if (account)
          void dismissPushNotifications(
            (target) =>
              target.type === "event_reminder" &&
              pushTargetMatchesSession(target, account, userId) &&
              !held.has(target.reminderId ?? 0),
          ).catch(() => undefined);
        let fresh = false;
        for (const reminder of pending) {
          const key = reminderKey(reminder);
          if (notified.current.has(key)) continue;
          notified.current.add(key);
          fresh = true;
          if (account) markForegroundEventNotice("event_reminder", reminder.id, { instanceUrl: account, userId });
        }
        if (fresh && AppState.currentState === "active" && !areNotificationsSuppressed()) appAudio.play("danger");
      } catch {
        // a prompt is not lost to one failed read: the next event, reconnect or return to the app asks again
      }
    };
    refreshReminders.current = () => void refresh();
    void refresh();
    const off = [
      socket.on("connect", refreshReminders.current),
      socket.on(SocketEventType.CALENDAR_REMINDER, refreshReminders.current),
      socket.on(SocketEventType.CALENDAR_REMINDERS_UPDATED, refreshReminders.current),
      socket.on(SocketEventType.CALENDAR_UPDATED, refreshReminders.current),
      socket.on(SocketEventType.SERVER_UPDATED, refreshReminders.current),
      socket.on(SocketEventType.SERVER_MEMBER_LEFT, refreshReminders.current),
      socket.on(SocketEventType.SERVER_DELETED, refreshReminders.current),
    ];
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    // the minutes count down, and a reminder goes once its event has started
    const timer = setInterval(() => {
      setNow(Date.now());
      setReminders((held) => held.filter((reminder) => new Date(reminder.event.startsAt).getTime() > Date.now()));
    }, 15_000);
    return () => {
      active = false;
      sequence++;
      refreshReminders.current = () => {};
      off.forEach((unsubscribe) => unsubscribe());
      appState.remove();
      clearInterval(timer);
    };
  }, [userId, instanceUrl, remindersOn, socket]);

  const act = useCallback(async (reminder: ICalendarReminder, action: "dismiss" | "snooze" | "open") => {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(true);
    try {
      if (action === "snooze") await api.calendar.snoozeReminder(reminder.id);
      else await api.calendar.dismissReminder(reminder.id);
      setReminders((held) => held.filter((item) => item.id !== reminder.id));
      if (action === "open") openEvent(reminder.serverId, reminder.event.id);
    } catch (error) {
      // already dealt with on another device, or the event has gone
      if (isApiErrorResponse(error) && error.code === "not_found") {
        setReminders((held) => held.filter((item) => item.id !== reminder.id));
        if (action === "open") openEvent(reminder.serverId, reminder.event.id);
      } else {
        Alert.alert(
          action === "snooze" ? "Couldn't snooze this reminder" : "Couldn't dismiss this reminder",
          "Try again.",
        );
      }
    } finally {
      mutating.current = false;
      setBusy(false);
      refreshReminders.current();
    }
  }, []);

  const current = reminders.find((reminder) => new Date(reminder.event.startsAt).getTime() > now);
  if (userId === null || !remindersOn || !current) return null;
  const minutes = calendarMinutesUntil(current.event.startsAt, now);
  const canSnooze = current.canSnooze && new Date(current.event.startsAt).getTime() - now > 5 * 60_000;

  return (
    <View pointerEvents="box-none" style={[styles.layer, { top: insets.top + 8 }]}>
      <View style={styles.card} accessibilityLiveRegion="polite" accessibilityLabel="Event reminder">
        <View style={styles.heading}>
          <Icon name="bell" size={15} color={colors.muted} />
          <Text style={styles.source} numberOfLines={1}>
            {current.serverName} · Event reminder
          </Text>
          {reminders.length > 1 ? <Text style={styles.count}>{reminders.length} reminders</Text> : null}
          <Pressable
            onPress={() => void act(current, "dismiss")}
            disabled={busy}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Dismiss reminder"
            style={styles.close}>
            <Icon name="x" size={18} color={colors.muted} />
          </Pressable>
        </View>
        <Text style={styles.name} numberOfLines={2}>
          {current.event.name}
        </Text>
        <Text style={styles.when}>
          Starts in {minutes} {minutes === 1 ? "minute" : "minutes"} · {formatEventWhen(current.event)}
        </Text>
        <View style={styles.actions}>
          <Button
            title="View event"
            icon="calendar-days"
            style={styles.action}
            disabled={busy}
            onPress={() => void act(current, "open")}
          />
          {canSnooze ? (
            <Button
              title="Snooze to 5 min"
              icon="clock"
              variant="secondary"
              style={styles.action}
              disabled={busy}
              onPress={() => void act(current, "snooze")}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  layer: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 900,
  },
  card: {
    gap: 6,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.overlay,
    shadowColor: colors.shadow,
    shadowOpacity: 0.24,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  source: {
    ...type.tiny,
    flex: 1,
    color: colors.muted,
  },
  count: {
    ...type.tiny,
  },
  close: {
    marginRight: -4,
  },
  name: {
    ...type.heading,
  },
  when: {
    ...type.small,
  },
  actions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 6,
  },
  action: {
    flex: 1,
    minHeight: 42,
    borderRadius: radius.lg,
  },
}));
