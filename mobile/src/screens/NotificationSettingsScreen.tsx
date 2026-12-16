import React, { useCallback, useState } from "react";
import { Alert, Linking, ScrollView, StyleSheet } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  api,
  resolveCalendarReminderPreferences,
  resolvePushPreferences,
  toApiErrorResponse,
  type IPushDevice,
  type IPushIdleMinutes,
  type IPushPreview,
  type IPushServerMessages,
} from "@refract-chat/sdk";

import { Button } from "../components/Button";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, ChoiceRow, Hint, Row, SectionLabel, SwitchRow } from "../components/SettingsRows";
import { usePreferences } from "../contexts/PreferencesContext";
import { usePushNotifications, type PushStatus } from "../contexts/PushNotificationsContext";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "NotificationSettings">;

const STATUS_LABELS: Record<PushStatus, string> = {
  idle: "Not registered",
  registering: "Registering…",
  registered: "Registered",
  denied: "Permission needed",
  unavailable: "Build needed",
  error: "Try again",
};

const SERVER_MESSAGES: { value: IPushServerMessages; label: string }[] = [
  { value: "mentions", label: "Mentions" },
  { value: "all", label: "All" },
  { value: "none", label: "None" },
];

const IDLE_MINUTES: { value: `${IPushIdleMinutes}`; label: string }[] = [
  { value: "0", label: "Always" },
  { value: "1", label: "1 min" },
  { value: "5", label: "5 min" },
  { value: "10", label: "10 min" },
  { value: "30", label: "30 min" },
];

// the lead times offered here; the web's setting takes any number of minutes up to a week
const REMINDER_MINUTES: { value: string; label: string }[] = [
  { value: "5", label: "5 min" },
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "60", label: "1 hour" },
];

const PREVIEWS: { value: IPushPreview; label: string }[] = [
  { value: "full", label: "Message" },
  { value: "sender", label: "Sender" },
  { value: "none", label: "Nothing" },
];

const deviceName = (device: IPushDevice) =>
  device.name || (device.platform === "ios" ? "iPhone or iPad" : "Android device");

const showFailure = (error: unknown, fallback: string) =>
  Alert.alert("Something went wrong", toApiErrorResponse(error).message || fallback);

/**
 * Notifications on your phones: whether this one is registered and on, what
 * the account's phones are sent, and every phone signed in to the account.
 * The choices follow the account, so the web's settings show the same ones.
 */
export function NotificationSettingsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { preferences, updatePreferences } = usePreferences();
  const push = resolvePushPreferences(preferences);
  const reminders = resolveCalendarReminderPreferences(preferences);
  const registration = usePushNotifications();
  const [devices, setDevices] = useState<IPushDevice[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setDevices((await api.notifications.getDevices()).devices);
    } catch {
      setDevices((current) => current ?? []);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load, registration.status]),
  );

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      showFailure(error, fallback);
    } finally {
      setBusy(false);
      void load();
    }
  };

  const thisPhone = devices?.find((device) => device.deviceId === registration.deviceId) ?? null;
  const others = devices?.filter((device) => device !== thisPhone) ?? [];

  const sendTest = (device: IPushDevice) =>
    run(async () => {
      const result = await api.notifications.testDevice(device.deviceId);
      if (!result.accepted)
        Alert.alert(
          "Not delivered",
          `${deviceName(device)} could not be reached${result.failure ? ` (${result.failure})` : ""}.`,
        );
    }, "The test notification could not be sent.");

  const manage = (device: IPushDevice) =>
    Alert.alert(
      deviceName(device),
      `${device.platform === "ios" ? "iOS" : "Android"} · last opened ${new Date(device.updatedAt).toLocaleString()}`,
      [
        {
          text: device.enabled ? "Turn notifications off" : "Turn notifications on",
          onPress: () =>
            void run(
              () => api.notifications.updateDevice(device.deviceId, { enabled: !device.enabled }),
              "The device could not be changed.",
            ),
        },
        ...(device.enabled ? [{ text: "Send a test", onPress: () => void sendTest(device) }] : []),
        {
          text: "Sign it out",
          style: "destructive" as const,
          onPress: () =>
            void run(() => api.notifications.signOutDevice(device.deviceId), "The device could not be signed out."),
        },
        { text: "Cancel", style: "cancel" as const },
      ],
    );

  const off = !push.enabled;

  return (
    <Screen>
      <ScreenHeader label="Settings" title="Notifications" onBack={() => navigation.goBack()} right={null} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <SectionLabel>This phone</SectionLabel>
        <Card>
          <Row
            icon="smartphone"
            label="Push notifications"
            value={STATUS_LABELS[registration.status]}
            last={!thisPhone}
          />
          {thisPhone ? (
            <SwitchRow
              icon="bell"
              label="Notify this phone"
              detail="Off keeps it quiet even when it opens the app again"
              value={thisPhone.enabled}
              onChange={(enabled) =>
                void run(
                  () => api.notifications.updateDevice(thisPhone.deviceId, { enabled }),
                  "This phone could not be changed.",
                )
              }
              last
            />
          ) : null}
        </Card>
        <Hint>
          {registration.status === "unavailable"
            ? "Push notifications need a physical phone with a rebuilt development or release app."
            : registration.status === "denied"
              ? "Allow notifications in your phone's settings, then come back to the app."
              : (registration.error ??
                "Notifications are encrypted for this phone. The push relay, Google and Apple carry them without seeing who they're from or what they say.")}
        </Hint>
        {registration.status === "denied" ? (
          <Button title="Open notification settings" variant="ghost" onPress={() => void Linking.openSettings()} />
        ) : (
          <Button
            title={registration.status === "registered" ? "Register again" : "Register"}
            icon="refresh-cw"
            variant="ghost"
            disabled={registration.status === "registering" || registration.status === "unavailable"}
            onPress={registration.retry}
          />
        )}
        {thisPhone?.enabled ? (
          <Button
            title="Send a test notification"
            icon="send-horizontal"
            variant="ghost"
            disabled={busy}
            onPress={() => void sendTest(thisPhone)}
          />
        ) : null}

        <SectionLabel>What reaches your phones</SectionLabel>
        <Card>
          <SwitchRow
            icon="bell"
            label="Push notifications"
            value={push.enabled}
            onChange={(pushEnabled) => updatePreferences({ pushEnabled })}
          />
          {off ? null : (
            <>
              <SwitchRow
                icon="message-circle"
                label="Direct messages"
                detail="Direct messages and group chats"
                value={push.directMessages}
                onChange={(pushDirectMessages) => updatePreferences({ pushDirectMessages })}
              />
              <ChoiceRow
                icon="hash"
                label="Server messages"
                choices={SERVER_MESSAGES}
                value={push.serverMessages}
                onChange={(pushServerMessages) => updatePreferences({ pushServerMessages })}
              />
              <SwitchRow
                icon="phone"
                label="Incoming calls"
                value={push.calls}
                onChange={(pushCalls) => updatePreferences({ pushCalls })}
              />
              <SwitchRow
                icon="calendar-days"
                label="Events"
                detail="Invitations, and reminders before events you accepted"
                value={push.events}
                onChange={(pushEvents) => updatePreferences({ pushEvents })}
              />
              <SwitchRow
                icon="bell"
                label="Ring on all devices"
                detail="Ring your phones even while you are active on desktop"
                value={push.ringAllDevices}
                onChange={(pushRingAllDevices) => updatePreferences({ pushRingAllDevices })}
              />
              <ChoiceRow
                icon="timer"
                label="Once you've been away"
                choices={IDLE_MINUTES}
                value={`${push.afterIdleMinutes}`}
                onChange={(value) => updatePreferences({ pushAfterIdleMinutes: Number(value) as IPushIdleMinutes })}
              />
              <ChoiceRow
                icon="eye"
                label="Lock screen shows"
                choices={PREVIEWS}
                value={push.preview}
                onChange={(pushPreview) => updatePreferences({ pushPreview })}
                last
              />
            </>
          )}
        </Card>
        <Hint>
          These follow your account on every phone. Your phone waits until Refract has been idle everywhere else for the
          time you choose; muted servers and channels stay quiet either way.
        </Hint>

        <SectionLabel>Event reminders</SectionLabel>
        <Card>
          <SwitchRow
            icon="clock"
            label="Remind me before events"
            detail="Timed events you created or accepted an invitation to"
            value={reminders.enabled}
            onChange={(calendarRemindersEnabled) =>
              updatePreferences({ calendarRemindersEnabled }, { immediate: true })
            }
            last={!reminders.enabled}
          />
          {reminders.enabled ? (
            <ChoiceRow
              icon="timer"
              label="How long before"
              choices={REMINDER_MINUTES}
              value={`${reminders.minutes}`}
              onChange={(value) => updatePreferences({ calendarReminderMinutes: Number(value) })}
              last
            />
          ) : null}
        </Card>
        <Hint>
          Reminders and invitations stay quiet in Do Not Disturb, for servers and channels you have muted or set to
          Nothing, and for events from people you have muted. Any other lead time can be set on the web.
        </Hint>

        {others.length ? (
          <>
            <SectionLabel>Your other phones</SectionLabel>
            <Card>
              {others.map((device, index) => (
                <Row
                  key={device.deviceId}
                  icon="smartphone"
                  label={deviceName(device)}
                  value={device.enabled ? "On" : "Off"}
                  onPress={busy ? undefined : () => manage(device)}
                  last={index === others.length - 1}
                />
              ))}
            </Card>
            <Hint>Sign out a phone you no longer have: it stops getting notifications and has to sign in again.</Hint>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
});
