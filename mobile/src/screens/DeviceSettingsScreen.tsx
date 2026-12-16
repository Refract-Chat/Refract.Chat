import React from "react";
import { ScrollView, StyleSheet } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, ChoiceRow, Hint, Row, SectionLabel, SwitchRow } from "../components/SettingsRows";
import { useDeviceSettings, type CameraFacing, type CameraQuality } from "../contexts/DeviceSettingsContext";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "DeviceSettings">;

const FACINGS: { value: CameraFacing; label: string }[] = [
  { value: "user", label: "Front" },
  { value: "environment", label: "Back" },
];

const QUALITIES: { value: CameraQuality; label: string }[] = [
  { value: "h720", label: "720p" },
  { value: "h540", label: "540p" },
  { value: "h360", label: "360p" },
];

/**
 * This phone's own settings: how its camera, calls and uploads behave. They
 * stay on this device; your theme and status are in Settings, and follow your
 * account.
 */
export function DeviceSettingsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { settings, updateSettings } = useDeviceSettings();

  return (
    <Screen>
      <ScreenHeader label="Settings" title="This device" onBack={() => navigation.goBack()} right={null} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <SectionLabel>Camera</SectionLabel>
        <Card>
          <ChoiceRow
            icon="switch-camera"
            label="Camera"
            choices={FACINGS}
            value={settings.cameraFacing}
            onChange={(cameraFacing) => updateSettings({ cameraFacing })}
          />
          <ChoiceRow
            icon="video"
            label="Video quality"
            choices={QUALITIES}
            value={settings.cameraQuality}
            onChange={(cameraQuality) => updateSettings({ cameraQuality })}
            last
          />
        </Card>
        <Hint>Used when you turn your camera on in a call, and switched straight over if it's already on.</Hint>

        <SectionLabel>Calls</SectionLabel>
        <Card>
          <SwitchRow
            icon="speaker"
            label="Start on speaker"
            detail="Otherwise the earpiece, when no headset is connected"
            value={settings.startOnSpeaker}
            onChange={(startOnSpeaker) => updateSettings({ startOnSpeaker })}
          />
          <SwitchRow
            icon="mic"
            label="Noise suppression"
            detail="Filters background noise from your microphone"
            value={settings.noiseSuppression}
            onChange={(noiseSuppression) => updateSettings({ noiseSuppression })}
            last
          />
        </Card>
        <Hint>These apply from the next call you join.</Hint>

        <SectionLabel>Uploads</SectionLabel>
        <Card>
          <SwitchRow
            icon="image"
            label="Send smaller photos"
            detail="Compresses photos more, to save mobile data"
            value={settings.smallerPhotos}
            onChange={(smallerPhotos) => updateSettings({ smallerPhotos })}
            last
          />
        </Card>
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
