import React, { useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { useNavigation } from "@react-navigation/native";

import {
  api,
  emojiToken,
  MAX_SOUND_VOLUME_PERCENT,
  MIN_VOLUME_PERCENT,
  soundVolumePercent,
  toApiErrorResponse,
  VOLUME_STEP_PERCENT,
} from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { useDockClearance } from "../components/Dock";
import { EmojiPickerSheet } from "../components/EmojiPickerSheet";
import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, Row, SectionLabel, StepperRow, SwitchRow } from "../components/SettingsRows";
import { CustomStatus } from "../components/StatusEmoji";
import { PRESENCES, StatusSheet, type StatusDraft } from "../components/StatusSheet";
import { Text } from "../components/Text";
import { ThemePicker } from "../components/ThemePicker";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useAppUpdate } from "../hooks/useAppUpdate";
import { useCustomEmoji } from "../hooks/useCustomEmoji";
import { userDisplayName } from "../lib/format";
import { instanceHost } from "../lib/instance";
import type { RootNavigation } from "../navigation/types";
import { radius } from "../theme";

// how long a sheet takes to slide away before another can open
const SHEET_CLOSE_MS = 350;

export function SettingsScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation<RootNavigation>();
  const { user, token, instanceUrl, logout, updateUser } = useSession();
  const { preferences, updatePreferences } = usePreferences();
  const { state: update } = useAppUpdate();
  const { byId: customEmojiById } = useCustomEmoji();
  const clearance = useDockClearance();
  const [statusOpen, setStatusOpen] = useState(false);
  const [pickingEmoji, setPickingEmoji] = useState(false);
  const [draft, setDraft] = useState<StatusDraft>({ emoji: null, message: "" });
  const [turboSaving, setTurboSaving] = useState(false);
  const [turboError, setTurboError] = useState<string | null>(null);
  const turboSavingRef = useRef(false);
  const turboOperation = useRef(0);

  useEffect(() => {
    turboSavingRef.current = false;
    setTurboSaving(false);
    setTurboError(null);
    return () => {
      turboOperation.current++;
    };
  }, [token, instanceUrl, user?.id]);

  if (!user) return null;
  const name = userDisplayName(user);
  const presence = PRESENCES.find((entry) => entry.value === user.activeStatus) ?? PRESENCES[0];
  const presenceColor = {
    online: colors.online,
    idle: colors.idle,
    busy: colors.busy,
    dnd: colors.dnd,
    offline: colors.offline,
  }[presence.value];
  const customStatus = (size: number) =>
    user.statusEmoji || user.statusMessage ? (
      <CustomStatus emoji={user.statusEmoji} message={user.statusMessage} size={size} />
    ) : null;
  const soundboardVolume = soundVolumePercent(preferences.soundboardVolume);

  const openStatus = () => {
    setDraft({ emoji: user.statusEmoji ?? null, message: user.statusMessage ?? "" });
    setStatusOpen(true);
  };

  const disableTurbo = async () => {
    if (!user.turbo || turboSavingRef.current) return;
    turboSavingRef.current = true;
    const generation = ++turboOperation.current;
    setTurboSaving(true);
    setTurboError(null);
    try {
      const response = await api.user.disableTurbo();
      if (turboOperation.current !== generation) return;
      updateUser(response.user);
    } catch (error) {
      if (turboOperation.current === generation) {
        setTurboError(toApiErrorResponse(error).message || "Couldn't disable Turbo. Try again.");
      }
    } finally {
      if (turboOperation.current === generation) {
        turboSavingRef.current = false;
        setTurboSaving(false);
      }
    }
  };

  // one sheet at a time: iOS won't present the picker over the status sheet
  const pickEmoji = () => {
    setStatusOpen(false);
    setTimeout(() => setPickingEmoji(true), SHEET_CLOSE_MS);
  };
  const backToStatus = () => {
    setPickingEmoji(false);
    setTimeout(() => setStatusOpen(true), SHEET_CLOSE_MS);
  };

  const confirmLogout = () =>
    Alert.alert(
      "Sign out?",
      `You'll need your password to sign back in to ${instanceUrl ? instanceHost(instanceUrl) : "this instance"}.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign out", style: "destructive", onPress: () => void logout() },
      ],
    );

  return (
    <Screen>
      <ScreenHeader label="Account" title="Settings" />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: clearance }]}>
        <Pressable
          onPress={openStatus}
          accessibilityRole="button"
          accessibilityLabel={`${name}, set your status`}
          style={({ pressed }) => [styles.profile, pressed && styles.profilePressed]}>
          <Avatar
            name={name}
            media={user.icon}
            shape={user.avatarShape}
            turbo={user.turbo}
            status={user.activeStatus}
            mobilePlatform={user.mobilePlatform}
            size={72}
          />
          <View style={styles.profileText}>
            <Text style={styles.name} numberOfLines={1}>
              {name}
            </Text>
            <Text style={styles.username} numberOfLines={1}>
              @{user.username}
            </Text>
            <Text style={styles.status} numberOfLines={2}>
              {customStatus(18) ?? presence.label}
            </Text>
          </View>
          <Icon name="pencil" size={16} color={colors.faint} />
        </Pressable>

        <Card>
          <Row icon="user-pen" label="Edit profile" onPress={() => navigation.navigate("ProfileSettings")} last />
        </Card>

        <SectionLabel>Status</SectionLabel>
        <Card>
          <Row
            icon="radio"
            label="Presence"
            value={presence.label}
            accessory={<View style={[styles.dot, { backgroundColor: presenceColor }]} />}
            onPress={openStatus}
          />
          <Row icon="smile" label={customStatus(20) ?? "Set a custom status"} onPress={openStatus} last />
        </Card>

        <SectionLabel>Appearance</SectionLabel>
        <ThemePicker />
        <Hint>
          {preferences.colorCss?.trim()
            ? "Your own colours from the web app apply over the theme. Both follow your account to every device."
            : "Your theme follows your account, so the web app changes with it."}
        </Hint>
        {user.turbo ? (
          <Card>
            <Row icon="sparkles" label="Turbo status" value="Enabled" last />
            <View style={styles.turboControls}>
              <Text style={styles.turboDetail}>
                Remove your Turbo status and badge. Your theme choice stays the same.
              </Text>
              <Button
                title="Disable Turbo"
                variant="secondary"
                onPress={() => void disableTurbo()}
                loading={turboSaving}
              />
              {turboError ? (
                <Text style={styles.error} accessibilityRole="alert">
                  {turboError}
                </Text>
              ) : null}
            </View>
          </Card>
        ) : null}

        <SectionLabel>App</SectionLabel>
        <Card>
          <SwitchRow
            icon="shield"
            label="Always show 18+ channels"
            detail="Skip NSFW warnings. Turn off to ask each time you open a channel."
            value={!!preferences.alwaysShowNsfwChannels}
            onChange={(value) => updatePreferences({ alwaysShowNsfwChannels: value })}
            last
          />
        </Card>
        <Card>
          <StepperRow
            icon="audio-lines"
            label="Soundboard volume"
            value={`${soundboardVolume}%`}
            onDecrease={
              soundboardVolume > MIN_VOLUME_PERCENT
                ? () =>
                    updatePreferences({ soundboardVolume: soundVolumePercent(soundboardVolume - VOLUME_STEP_PERCENT) })
                : undefined
            }
            onIncrease={
              soundboardVolume < MAX_SOUND_VOLUME_PERCENT
                ? () =>
                    updatePreferences({ soundboardVolume: soundVolumePercent(soundboardVolume + VOLUME_STEP_PERCENT) })
                : undefined
            }
            last
          />
        </Card>
        <Card>
          <Row icon="bell" label="Notifications" onPress={() => navigation.navigate("NotificationSettings")} />
          <Row icon="smile" label="Emoji" onPress={() => navigation.navigate("EmojiSettings")} />
          <Row icon="smartphone" label="This device" onPress={() => navigation.navigate("DeviceSettings")} />
          <Row icon="download" label="Storage" onPress={() => navigation.navigate("StorageSettings")} />
          <Row
            icon="cloud-download"
            label="Updates"
            value={update.pending ? "Ready" : undefined}
            valueColor={colors.accent}
            onPress={() => navigation.navigate("Updates")}
          />
          <Row icon="info" label="About" onPress={() => navigation.navigate("About")} last />
        </Card>

        <Button title="Sign out" variant="danger" icon="log-out" onPress={confirmLogout} style={styles.signOut} />
      </ScrollView>

      <StatusSheet
        visible={statusOpen}
        onClose={() => setStatusOpen(false)}
        draft={draft}
        onDraftChange={setDraft}
        onPickEmoji={pickEmoji}
      />
      <EmojiPickerSheet
        visible={pickingEmoji}
        title="Status emoji"
        onClose={backToStatus}
        onPick={(picked) => {
          if ("emoji" in picked) return setDraft((previous) => ({ ...previous, emoji: picked.emoji }));
          const custom = customEmojiById.get(picked.customEmojiId);
          if (!custom?.media) return;
          const emoji = emojiToken({
            name: custom.name,
            mediaGuid: custom.media.guid,
            extension: custom.media.extension,
          });
          setDraft((previous) => ({ ...previous, emoji }));
        }}
      />
    </Screen>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
  profile: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    padding: 18,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  profilePressed: {
    backgroundColor: colors.surfaceHover,
  },
  profileText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  name: {
    ...type.title,
  },
  username: {
    ...type.small,
    color: colors.faint,
  },
  status: {
    ...type.small,
    marginTop: 6,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  signOut: {
    marginTop: 18,
  },
  turboControls: {
    paddingHorizontal: 16,
    paddingBottom: 16,
    gap: 12,
  },
  turboDetail: {
    ...type.small,
    color: colors.faint,
  },
  error: {
    ...type.small,
    color: colors.dangerSoft,
  },
}));
