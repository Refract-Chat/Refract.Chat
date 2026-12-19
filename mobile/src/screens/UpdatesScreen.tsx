import React, { useEffect } from "react";
import { Alert, ScrollView, StyleSheet } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Constants from "expo-constants";

import { Button } from "../components/Button";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, Row, SectionLabel } from "../components/SettingsRows";
import { useCall } from "../contexts/CallContext";
import { runningLabel, shortRuntime, updateVersion, useAppUpdate, type AppUpdateState } from "../hooks/useAppUpdate";
import { installedVersion } from "../lib/applicationId";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "Updates">;

function describe(state: AppUpdateState): string {
  if (state.downloading) {
    return state.progress ? `Downloading the update… ${Math.round(state.progress * 100)}%` : "Downloading the update…";
  }
  if (state.checking) return "Checking for updates…";
  if (state.pending) {
    const version = updateVersion(state.pending.manifest);
    return `${version ? `Version ${version}` : "An update"}, published ${state.pending.createdAt.toLocaleString()}, is ready. Update now, or it installs the next time the app starts.`;
  }
  if (state.error) return "Couldn't check for updates. Check your connection and try again.";
  return state.checkedAt
    ? `You're up to date. Last checked ${state.checkedAt.toLocaleString()}.`
    : "Updates are checked for when the app starts and when you come back to it.";
}

/** The JavaScript this build is running, and the update waiting to replace it. */
export function UpdatesScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { state, check, install } = useAppUpdate();
  const { status } = useCall();
  const { running } = state;
  const busy = state.checking || state.downloading;

  // opening the screen is a check
  useEffect(() => {
    void check();
  }, [check]);

  const updateNow = () => {
    if (status === "idle") {
      void install();
      return;
    }
    Alert.alert("Update now?", "Restarting the app ends your call.", [
      { text: "Cancel", style: "cancel" },
      { text: "Restart", style: "destructive", onPress: () => void install() },
    ]);
  };

  return (
    <Screen>
      <ScreenHeader label="Refract.Chat" title="Updates" onBack={() => navigation.goBack()} right={null} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <SectionLabel>Running</SectionLabel>
        <Card>
          <Row icon="info" label="Version" value={Constants.expoConfig?.version ?? "—"} />
          <Row icon="cloud-download" label="From" value={runningLabel(running)} />
          {/* an update's version is its own; the installed build keeps the version it was built with */}
          {!running.isEmbeddedLaunch && installedVersion ? (
            <Row icon="smartphone" label="Installed" value={installedVersion} />
          ) : null}
          {running.createdAt ? (
            <Row
              icon="timer"
              label={running.isEmbeddedLaunch ? "Built" : "Published"}
              value={running.createdAt.toLocaleString()}
            />
          ) : null}
          <Row icon="radio" label="Channel" value={running.channel || "—"} />
          <Row icon="shield" label="Runtime" value={shortRuntime(running.runtimeVersion)} last />
        </Card>
        {running.isEmergencyLaunch ? (
          <Hint>
            A downloaded update couldn't start, so the app went back to the version it was built with.
            {running.emergencyLaunchReason ? ` ${running.emergencyLaunchReason}` : ""}
          </Hint>
        ) : null}

        <SectionLabel>Updates</SectionLabel>
        {state.enabled ? (
          <>
            <Hint>{describe(state)}</Hint>
            {state.error && !busy && !state.pending ? <Hint>{state.error.message}</Hint> : null}
            {state.pending && !busy ? (
              <>
                <Button title="Update now" icon="refresh-cw" onPress={updateNow} />
                <Button title="On next restart" variant="secondary" onPress={() => navigation.goBack()} />
              </>
            ) : (
              <Button
                title={state.downloading ? "Downloading…" : "Check for updates"}
                icon="cloud-download"
                variant="secondary"
                loading={busy}
                onPress={() => void check()}
              />
            )}
          </>
        ) : (
          <Hint>Over-the-air updates are off while the app runs from a development server.</Hint>
        )}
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
