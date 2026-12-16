import React from "react";
import { ActivityIndicator, View } from "react-native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { mostRecentUnreadConversation } from "@refract-chat/sdk";

import { Button } from "../components/Button";
import { Dock } from "../components/Dock";
import { IncomingCallSheet } from "../components/IncomingCallSheet";
import { BrandMark } from "../components/Logo";
import { Screen } from "../components/Screen";
import { Text } from "../components/Text";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { AboutScreen } from "../screens/AboutScreen";
import { CalendarEventFormScreen } from "../screens/CalendarEventFormScreen";
import { CalendarScreen } from "../screens/CalendarScreen";
import { LicencesScreen } from "../screens/LicencesScreen";
import { ChannelInfoScreen } from "../screens/ChannelInfoScreen";
import { ChannelScreen } from "../screens/ChannelScreen";
import { ChannelSettingsScreen } from "../screens/ChannelSettingsScreen";
import { ChatsScreen } from "../screens/ChatsScreen";
import { DeviceSettingsScreen } from "../screens/DeviceSettingsScreen";
import { EmojiSettingsScreen } from "../screens/EmojiSettingsScreen";
import { StorageSettingsScreen } from "../screens/StorageSettingsScreen";
import { HomeScreen } from "../screens/HomeScreen";
import { NotificationSettingsScreen } from "../screens/NotificationSettingsScreen";
import { ImageViewerScreen } from "../screens/ImageViewerScreen";
import { InstanceScreen } from "../screens/InstanceScreen";
import { LoginScreen } from "../screens/LoginScreen";
import { ServerScreen } from "../screens/ServerScreen";
import { InvitePeopleScreen } from "../screens/InvitePeopleScreen";
import { ServerSettingsScreen } from "../screens/ServerSettingsScreen";
import { ShareTargetScreen } from "../screens/ShareTargetScreen";
import { ProfileSettingsScreen } from "../screens/ProfileSettingsScreen";
import { SettingsScreen } from "../screens/SettingsScreen";
import { UpdatesScreen } from "../screens/UpdatesScreen";
import { VoiceStageScreen } from "../screens/VoiceStageScreen";
import { VideoPlayerScreen } from "../screens/VideoPlayerScreen";
import type { RootStackParamList, TabParamList } from "./types";
import { navigationRef } from "./ref";
import { swipeBackScreenOptions } from "./swipeBack";

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<TabParamList>();

function MainTabs() {
  const { colors } = useTheme();
  const { privateChannels, servers, selectedServerId, unread } = useData();
  const directUnread = privateChannels.some(
    (channel) => (unread.channels[channel.id] ?? 0) > 0 || (unread.mentions.channels[channel.id] ?? 0) > 0,
  );
  const allServersUnread = servers.some(
    (server) => (unread.servers[server.id] ?? 0) > 0 || (unread.mentions.servers[server.id] ?? 0) > 0,
  );
  const serverUnread =
    selectedServerId !== null &&
    ((unread.servers[selectedServerId] ?? 0) > 0 || (unread.mentions.servers[selectedServerId] ?? 0) > 0);

  return (
    <Tabs.Navigator
      tabBar={(props) => <Dock {...props} />}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg } }}>
      <Tabs.Screen name="Home" component={HomeScreen} options={{ tabBarBadge: allServersUnread ? "" : undefined }} />
      <Tabs.Screen name="Server" component={ServerScreen} options={{ tabBarBadge: serverUnread ? "" : undefined }} />
      <Tabs.Screen
        name="Friends"
        component={ChatsScreen}
        options={{ tabBarBadge: directUnread ? "" : undefined }}
        listeners={{
          tabPress: (event) => {
            const latest = mostRecentUnreadConversation(privateChannels, unread.channels, unread.mentions.channels);
            if (!directUnread || !latest || !navigationRef.isReady()) return;
            event.preventDefault();
            navigationRef.navigate("Channel", { channelId: latest.id, serverId: null });
          },
        }}
      />
      <Tabs.Screen name="Settings" component={SettingsScreen} />
    </Tabs.Navigator>
  );
}

export function RootNavigator() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { status, bootError, retry, logout } = useSession();

  if (status === "booting") {
    return (
      <Screen style={styles.center}>
        <BrandMark size={64} />
        <ActivityIndicator color={colors.accent} style={styles.spinner} />
      </Screen>
    );
  }

  if (status === "unreachable") {
    return (
      <Screen style={styles.center}>
        <BrandMark size={64} />
        <Text style={styles.message}>{bootError}</Text>
        <View style={styles.actions}>
          <Button title="Try again" icon="refresh-cw" onPress={() => void retry()} />
          <Button title="Sign out" variant="ghost" onPress={() => void logout()} />
        </View>
      </Screen>
    );
  }

  // Each group swaps out whole when the session changes, which returns the
  // navigator to that group's first screen: signing in lands on Main, signing
  // out on Login, and picking the first instance moves on to Login.
  return (
    <>
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
          animation: "slide_from_right",
        }}>
        {status === "signedIn" ? (
          <>
            <Stack.Screen name="Main" component={MainTabs} />
            <Stack.Screen name="Channel" component={ChannelScreen} options={swipeBackScreenOptions} />
            <Stack.Screen name="VoiceStage" component={VoiceStageScreen} options={{ animation: "slide_from_bottom" }} />
            <Stack.Screen
              name="ChannelInfo"
              component={ChannelInfoScreen}
              options={{ presentation: "modal", animation: "slide_from_bottom" }}
            />
            <Stack.Screen name="DeviceSettings" component={DeviceSettingsScreen} />
            <Stack.Screen name="ProfileSettings" component={ProfileSettingsScreen} />
            <Stack.Screen name="ServerSettings" component={ServerSettingsScreen} />
            <Stack.Screen name="InvitePeople" component={InvitePeopleScreen} />
            <Stack.Screen name="ChannelSettings" component={ChannelSettingsScreen} />
            <Stack.Screen name="Calendar" component={CalendarScreen} />
            <Stack.Screen name="CalendarEventForm" component={CalendarEventFormScreen} />
            <Stack.Screen name="NotificationSettings" component={NotificationSettingsScreen} />
            <Stack.Screen name="EmojiSettings" component={EmojiSettingsScreen} />
            <Stack.Screen name="StorageSettings" component={StorageSettingsScreen} />
            <Stack.Screen name="About" component={AboutScreen} />
            <Stack.Screen name="Licences" component={LicencesScreen} />
            <Stack.Screen name="Updates" component={UpdatesScreen} />
            <Stack.Screen
              name="ShareTarget"
              component={ShareTargetScreen}
              options={{ animation: "slide_from_bottom" }}
            />
            <Stack.Screen
              name="ImageViewer"
              component={ImageViewerScreen}
              options={{
                presentation: "transparentModal",
                animation: "fade",
                contentStyle: { backgroundColor: "transparent" },
              }}
            />
            <Stack.Screen
              name="VideoPlayer"
              component={VideoPlayerScreen}
              options={{ ...swipeBackScreenOptions, animation: "slide_from_bottom" }}
            />
          </>
        ) : status === "needsInstance" ? (
          <Stack.Screen name="Instance" component={InstanceScreen} />
        ) : (
          <>
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="ChangeInstance" component={InstanceScreen} />
          </>
        )}
      </Stack.Navigator>
      {status === "signedIn" ? <IncomingCallSheet /> : null}
    </>
  );
}

const useStyles = makeStyles((colors, type) => ({
  center: {
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    padding: 32,
  },
  spinner: {
    marginTop: 8,
  },
  message: {
    ...type.body,
    color: colors.muted,
    textAlign: "center",
  },
  actions: {
    alignSelf: "stretch",
    gap: 10,
  },
}));
