import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";

import type { RootNavigation } from "./types";

/** Keep the actual destination mounted beneath screens with an interactive pan. */
export const swipeBackScreenOptions: NativeStackNavigationOptions = {
  presentation: "transparentModal",
  contentStyle: { backgroundColor: "transparent" },
  gestureEnabled: false,
  freezeOnBlur: false,
};

/** A swipe reveals the same history entry that both system and toolbar back open. */
export function backFromChannel(
  navigation: Pick<RootNavigation, "canGoBack" | "goBack" | "navigate">,
  serverId: number | null,
  selectServer: (serverId: number) => void,
) {
  if (navigation.canGoBack()) {
    navigation.goBack();
    return;
  }
  if (serverId !== null) selectServer(serverId);
  navigation.navigate("Main", { screen: serverId !== null ? "Server" : "Friends" });
}
