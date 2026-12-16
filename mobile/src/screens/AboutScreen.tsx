import React from "react";
import { Linking, Platform, ScrollView, StyleSheet, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Constants from "expo-constants";
import { DEFAULT_SOURCE_CODE_URL } from "@refract-chat/sdk";

import { BrandMark } from "../components/Logo";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, Row, SectionLabel } from "../components/SettingsRows";
import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { useTheme } from "../contexts/ThemeContext";
import { runningLabel, useAppUpdate } from "../hooks/useAppUpdate";
import { applicationId as appId } from "../lib/applicationId";
import { instanceHost } from "../lib/instance";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "About">;

const config = Constants.expoConfig;
// development builds are their own app, beside the store one
const isDevBuild = !!appId?.endsWith(".dev");

/** Which app this is, what it's running, and where it's connected. */
export function AboutScreen({ navigation }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { instanceUrl, instance, user } = useSession();
  const { isConnected } = useSocket();
  const { state: update } = useAppUpdate();
  const serverSource =
    instance?.sourceCodeUrl && instance.sourceCodeUrl !== DEFAULT_SOURCE_CODE_URL ? instance.sourceCodeUrl : null;

  return (
    <Screen>
      <ScreenHeader label="Refract.Chat" title="About" onBack={() => navigation.goBack()} right={null} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.brand}>
          <BrandMark size={64} />
        </View>

        <SectionLabel>App</SectionLabel>
        <Card>
          <Row icon="info" label="Version" value={config?.version ?? "—"} />
          <Row icon="terminal" label="Build" value={isDevBuild ? "Development" : "Release"} />
          {appId ? <Row icon="layout-grid" label="App ID" value={appId} /> : null}
          <Row
            icon="monitor"
            label="System"
            value={`${Platform.OS === "ios" ? "iOS" : "Android"} ${Platform.Version}`}
            last
          />
        </Card>

        <SectionLabel>Updates</SectionLabel>
        <Card>
          <Row
            icon="cloud-download"
            label="Running"
            value={update.pending ? "Update ready" : runningLabel(update.running)}
            valueColor={update.pending ? colors.accent : undefined}
            onPress={() => navigation.navigate("Updates")}
            last
          />
        </Card>

        <SectionLabel>Instance</SectionLabel>
        <Card>
          <Row icon="server" label="Address" value={instanceUrl ? instanceHost(instanceUrl) : "—"} />
          <Row
            icon="radio"
            label="Live updates"
            value={isConnected ? "Connected" : "Reconnecting…"}
            valueColor={isConnected ? colors.online : colors.idle}
            last={!user}
          />
          {user ? (
            <Row
              icon="shield"
              label="Your role"
              value={user.instanceRole.charAt(0) + user.instanceRole.slice(1).toLowerCase()}
              last
            />
          ) : null}
        </Card>

        <SectionLabel>Licence</SectionLabel>
        <Card>
          <Row icon="scale" label="Free software" value="MIT" />
          <Row icon="terminal" label="Source code" onPress={() => void Linking.openURL(DEFAULT_SOURCE_CODE_URL)} />
          {/* a modified instance offers its own source (AGPL) */}
          {serverSource ? (
            <Row icon="server" label="Server source" onPress={() => void Linking.openURL(serverSource)} />
          ) : null}
          <Row icon="file" label="Third-party licences" onPress={() => navigation.navigate("Licences")} last />
        </Card>
        <Hint>
          This app and its SDK are MIT-licensed. Refract.Chat's server is self-hostable and open source, under the GNU
          Affero General Public License v3.0 or later.
        </Hint>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
  brand: {
    alignItems: "center",
    paddingVertical: 8,
  },
});
