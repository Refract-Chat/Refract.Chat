import React, { useCallback, useEffect, useState } from "react";
import { Alert, Platform, ScrollView, StyleSheet } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Directory, Paths } from "expo-file-system";
import { Image } from "expo-image";

import { Button } from "../components/Button";
import type { IconName } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, ChoiceRow, Hint, Row, SectionLabel } from "../components/SettingsRows";
import { useDeviceSettings, type CacheRetention } from "../contexts/DeviceSettingsContext";
import { cacheUsage, purgeCaches, type CacheUsage } from "../lib/diskCache";
import { formatBytes } from "../lib/media";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "StorageSettings">;

// what lib/diskCache keeps, by the kinds it is kept under
const KEPT: { label: string; icon: IconName; kinds: string[] }[] = [
  { label: "Messages", icon: "message-circle", kinds: ["messages"] },
  { label: "Conversations & servers", icon: "home", kinds: ["home"] },
  { label: "Profiles", icon: "user", kinds: ["profiles"] },
  { label: "Attachments", icon: "paperclip", kinds: ["attachments"] },
  { label: "Video previews", icon: "video", kinds: ["thumbnails"] },
  { label: "Emoji", icon: "smile", kinds: ["emoji"] },
  { label: "Account", icon: "lock", kinds: ["session", "instance"] },
];

const RETENTIONS: { value: CacheRetention; label: string }[] = [
  { value: "week", label: "1 week" },
  { value: "month", label: "1 month" },
  { value: "quarter", label: "3 months" },
  { value: "forever", label: "Always" },
];

const DAY_MS = 24 * 60 * 60 * 1000;
type Age = "day" | "week" | "month";
const AGES: { value: Age; label: string; ms: number }[] = [
  { value: "day", label: "1 day", ms: DAY_MS },
  { value: "week", label: "1 week", ms: 7 * DAY_MS },
  { value: "month", label: "1 month", ms: 30 * DAY_MS },
];

// Expo Image's own cache (avatars, banners, GIFs, emoji), which bounds itself: Glide's on
// Android, SDWebImage's on iOS. It can only be cleared whole
const imageCache = () =>
  new Directory(Paths.cache, Platform.OS === "android" ? "image_manager_disk_cache" : "com.hackemist.SDImageCache");

interface Measured {
  kept: CacheUsage[];
  /** null when its folder isn't where it was looked for */
  images: number | null;
}

function measure(): Measured {
  const images = imageCache();
  return { kept: cacheUsage(), images: images.exists ? images.size : null };
}

/**
 * What this phone keeps so the app opens straight away and works offline: how
 * much of each, how long it is kept, and ways to remove it. A setting of this
 * phone's, not the account's.
 */
export function StorageSettingsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { settings, updateSettings } = useDeviceSettings();
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [age, setAge] = useState<Age>("week");

  const remeasure = useCallback(() => {
    try {
      setMeasured(measure());
    } catch (error) {
      console.warn("couldn't measure cached data", error);
    }
  }, []);
  // measured once the screen has drawn: it reads every cached file's size
  useEffect(() => {
    const timer = setTimeout(remeasure, 0);
    return () => clearTimeout(timer);
  }, [remeasure]);

  const bytesOf = (kinds: string[]) =>
    (measured?.kept ?? []).filter((entry) => kinds.includes(entry.kind)).reduce((sum, entry) => sum + entry.bytes, 0);
  const shown = (bytes: number | null) =>
    measured === null ? "…" : bytes === null ? "Unknown" : formatBytes(bytes) || "None";
  const total = measured ? bytesOf(measured.kept.map((entry) => entry.kind)) + (measured.images ?? 0) : null;

  const removeOlder = () => {
    purgeCaches(Date.now() - AGES.find((entry) => entry.value === age)!.ms);
    remeasure();
  };
  const clearAll = () =>
    Alert.alert(
      "Clear cached data?",
      "Everything this phone keeps for a quick start is removed, and fetched again as you use the app. You stay signed in.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: () => {
            purgeCaches(null);
            void Promise.all([Image.clearDiskCache(), Image.clearMemoryCache()]).finally(remeasure);
          },
        },
      ],
    );

  return (
    <Screen>
      <ScreenHeader label="Settings" title="Storage" onBack={() => navigation.goBack()} right={null} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <SectionLabel>On this phone</SectionLabel>
        <Card>
          {KEPT.map((entry) => (
            <Row key={entry.label} icon={entry.icon} label={entry.label} value={shown(bytesOf(entry.kinds))} />
          ))}
          <Row icon="image" label="Images & GIFs" value={shown(measured?.images ?? null)} />
          <Row icon="smartphone" label="Total" value={shown(total)} last />
        </Card>
        <Hint>
          Kept so the app opens straight away and shows what you've seen without a connection. Signing out removes
          everything kept for your account.
        </Hint>

        <SectionLabel>Keep</SectionLabel>
        <Card>
          <ChoiceRow
            icon="clock"
            label="Keep cached data for"
            choices={RETENTIONS}
            value={settings.cacheRetention}
            onChange={(cacheRetention) => updateSettings({ cacheRetention })}
            last
          />
        </Card>
        <Hint>
          Anything not updated for longer is removed the next time the app starts. Images and GIFs limit themselves.
        </Hint>

        <SectionLabel>Remove</SectionLabel>
        <Card>
          <ChoiceRow icon="timer" label="Remove data older than" choices={AGES} value={age} onChange={setAge} last />
        </Card>
        <Button title="Remove older data" variant="secondary" icon="trash-2" onPress={removeOlder} />
        <Button title="Clear all cached data" variant="danger" icon="trash-2" onPress={clearAll} />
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
