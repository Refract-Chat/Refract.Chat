import { Alert, type AlertButton } from "react-native";
import { useNavigation } from "@react-navigation/native";

import { ChannelType, type IChannel } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { canOpenChannelSettings } from "../lib/serverSettings";
import type { RootNavigation } from "../navigation/types";

export function useChannelMenu(channel: IChannel) {
  const navigation = useNavigation<RootNavigation>();
  const { user } = useSession();
  const { servers, markChannelRead } = useData();
  const server = servers.find((entry) => entry.id === channel.serverId);
  const canManage = canOpenChannelSettings(server, user);
  const isText = channel.type === ChannelType.SERVER_TEXT;
  if (!isText && !canManage) return undefined;
  return () => {
    const actions: AlertButton[] = [];
    if (isText) {
      actions.push({
        text: "Mark all as read",
        onPress: () =>
          void markChannelRead(channel.id).catch(() => Alert.alert("Couldn't mark the channel as read", "Try again.")),
      });
    }
    if (canManage) {
      actions.push({
        text: "Channel settings",
        onPress: () => navigation.navigate("ChannelSettings", { serverId: channel.serverId, channelId: channel.id }),
      });
    }
    actions.push({ text: "Cancel", style: "cancel" });
    Alert.alert(`${isText ? "#" : ""}${channel.name ?? "channel"}`, undefined, actions);
  };
}
