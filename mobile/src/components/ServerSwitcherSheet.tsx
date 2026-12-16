import React from "react";
import { Pressable, View } from "react-native";
import { useNavigation } from "@react-navigation/native";

import { useData } from "../contexts/DataContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import type { RootNavigation } from "../navigation/types";
import { alpha, radius } from "../theme";
import { Icon } from "./Icon";
import { ServerRow } from "./ServerRow";
import { Sheet, SheetScrollView } from "./Sheet";
import { Text } from "./Text";
import { Badges } from "./UnreadBadge";

/** Every server you're in, with what's new in each; picking one opens it. */
export function ServerSwitcherSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation<RootNavigation>();
  const { servers, selectedServerId, selectServer, privateChannels, unread } = useData();

  const directUnread = privateChannels.reduce((total, channel) => total + (unread.channels[channel.id] ?? 0), 0);
  const directMentions = privateChannels.reduce(
    (total, channel) => total + (unread.mentions.channels[channel.id] ?? 0),
    0,
  );

  return (
    <Sheet visible={visible} onClose={onClose} title="Switch to">
      <SheetScrollView contentContainerStyle={styles.list}>
        <Pressable
          onPress={() => {
            onClose();
            navigation.navigate("Main", { screen: "Friends" });
          }}
          style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
          <View style={styles.friendsIcon}>
            <Icon name="users" size={20} color={colors.accent} />
          </View>
          <View style={styles.text}>
            <Text style={styles.name}>Friends</Text>
            <Text style={styles.meta}>Direct messages and group chats</Text>
          </View>
          <Badges unread={directUnread} mentions={directMentions} />
        </Pressable>

        <Text style={styles.heading}>Servers</Text>
        {servers.map((server) => (
          <ServerRow
            key={server.id}
            server={server}
            selected={server.id === selectedServerId}
            unread={unread.servers[server.id] ?? 0}
            mentions={unread.mentions.servers[server.id] ?? 0}
            beforeSettings={onClose}
            onPress={() => {
              selectServer(server.id);
              onClose();
              navigation.navigate("Main", { screen: "Server" });
            }}
          />
        ))}
      </SheetScrollView>
    </Sheet>
  );
}

const useStyles = makeStyles((colors, type) => ({
  list: {
    paddingBottom: 8,
    gap: 4,
  },
  heading: {
    ...type.label,
    paddingHorizontal: 8,
    paddingTop: 14,
    paddingBottom: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 60,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: "transparent",
  },
  rowPressed: {
    backgroundColor: colors.surface,
  },
  friendsIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: alpha(colors.accent, 0.14),
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  name: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  meta: {
    ...type.tiny,
  },
}));
