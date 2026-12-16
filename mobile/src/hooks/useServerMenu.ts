import { Alert, type AlertButton } from "react-native";
import { useNavigation } from "@react-navigation/native";

import type { IServer } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { canInviteToServer, canOpenServerSettings } from "../lib/serverSettings";
import type { RootNavigation } from "../navigation/types";

/**
 * The same long-press actions in Home, the switcher and the open server's header.
 * `beforeNavigate` closes a sheet the menu was opened from, before a screen opens over it.
 */
export function useServerMenu(server: IServer, beforeNavigate?: () => void) {
  const navigation = useNavigation<RootNavigation>();
  const { user } = useSession();
  const { markServerRead } = useData();
  return () => {
    const actions: AlertButton[] = [
      {
        text: "Mark all as read",
        onPress: () =>
          void markServerRead(server.id).catch(() => Alert.alert("Couldn't mark the server as read", "Try again.")),
      },
    ];
    if (canInviteToServer(server, user)) {
      actions.push({
        text: "Invite people",
        onPress: () => {
          beforeNavigate?.();
          navigation.navigate("InvitePeople", { serverId: server.id });
        },
      });
    }
    if (canOpenServerSettings(server, user)) {
      actions.push({
        text: "Server settings",
        onPress: () => {
          beforeNavigate?.();
          navigation.navigate("ServerSettings", { serverId: server.id });
        },
      });
    }
    actions.push({ text: "Cancel", style: "cancel" });
    Alert.alert(server.name, undefined, actions);
  };
}
