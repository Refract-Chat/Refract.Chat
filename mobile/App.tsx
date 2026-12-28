import React, { useEffect, useState } from "react";
import { StatusBar } from "expo-status-bar";

import * as SplashScreen from "expo-splash-screen";

import { useFonts } from "expo-font";
import { NavigationContainer, type InitialState, type NavigationState } from "@react-navigation/native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";

import { CacheExpiryBridge } from "./src/components/CacheExpiryBridge";
import { CalendarAlertsBridge } from "./src/components/CalendarAlertsBridge";
import { DeliveryBridge } from "./src/components/DeliveryBridge";
import { UpdateBridge } from "./src/components/UpdateBridge";
import { IncomingShareBridge } from "./src/components/IncomingShareBridge";
import { PushNotificationsBridge } from "./src/components/PushNotificationsBridge";
import { SoundsBridge } from "./src/components/SoundsBridge";
import { SoundboardProvider } from "./src/contexts/SoundboardContext";
import { CallProvider } from "./src/contexts/CallContext";
import { DataProvider } from "./src/contexts/DataContext";
import { DeviceSettingsProvider } from "./src/contexts/DeviceSettingsContext";
import { LivePresenceProvider } from "./src/contexts/LivePresenceContext";
import { PreferencesProvider } from "./src/contexts/PreferencesContext";
import { SessionProvider, useSession } from "./src/contexts/SessionContext";
import { PushNotificationsProvider } from "./src/contexts/PushNotificationsContext";
import { SocketProvider } from "./src/contexts/SocketContext";
import { ThemeProvider, useTheme } from "./src/contexts/ThemeContext";
import { UserProfileProvider } from "./src/contexts/UserProfileContext";
import { storage } from "./src/lib/storage";
import { placeToRestore } from "./src/navigation/lastPlace";
import { navigationRef } from "./src/navigation/ref";
import { RootNavigator } from "./src/navigation/RootNavigator";
import { ToastProvider } from "./src/contexts/ToastContext";
import { ActivityProvider } from "./src/contexts/ActivityContext";

// held until Inter and the last place are ready, so nothing draws in the system font or on another screen first
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function App() {
  const [fontsLoaded, fontError] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold });
  // undefined until read, null when there is nowhere to return to
  const [lastPlace, setLastPlace] = useState<InitialState | null>();
  const ready = (fontsLoaded || !!fontError) && lastPlace !== undefined;

  useEffect(() => {
    storage.getLastPlace().then(setLastPlace, () => setLastPlace(null));
  }, []);

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  if (!ready) return null;

  return (
    <SessionProvider>
      <PushNotificationsProvider>
        <SocketProvider>
          <PreferencesProvider>
            <DeviceSettingsProvider>
              <ThemeProvider>
                <Shell lastPlace={lastPlace} />
              </ThemeProvider>
            </DeviceSettingsProvider>
          </PreferencesProvider>
        </SocketProvider>
      </PushNotificationsProvider>
    </SessionProvider>
  );
}

/** Everything drawn, in the account's colours. */
function Shell({ lastPlace }: { lastPlace: InitialState | null }) {
  const { colors, navigationTheme } = useTheme();
  const { instanceUrl, user } = useSession();
  const [navigationReady, setNavigationReady] = useState(false);
  const savePlace = (state: NavigationState | undefined) => {
    const place = placeToRestore(state);
    if (place && instanceUrl && user) void storage.setLastPlace(instanceUrl, user.id, place).catch(() => undefined);
  };
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaProvider style={{ backgroundColor: colors.bg }}>
        <StatusBar style={colors.light ? "dark" : "light"} />
        <DataProvider>
          <LivePresenceProvider>
            <CallProvider>
              <SoundboardProvider>
                <ToastProvider>
                  <ActivityProvider>
                    <UpdateBridge />
                    <CacheExpiryBridge />
                    <SoundsBridge />
                    <DeliveryBridge />
                    <NavigationContainer
                      ref={navigationRef}
                      theme={navigationTheme}
                      initialState={lastPlace ?? undefined}
                      onStateChange={savePlace}
                      onReady={() => setNavigationReady(true)}>
                      <UserProfileProvider>
                        <PushNotificationsBridge ready={navigationReady} />
                        <IncomingShareBridge ready={navigationReady} />
                        <RootNavigator />
                      </UserProfileProvider>
                    </NavigationContainer>
                    {/* over every screen: an event about to start, and news of invitations */}
                    <CalendarAlertsBridge />
                  </ActivityProvider>
                </ToastProvider>
              </SoundboardProvider>
            </CallProvider>
          </LivePresenceProvider>
        </DataProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
