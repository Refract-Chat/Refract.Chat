import React, { useEffect, useRef } from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";

import type { IServer } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { makeStyles } from "../contexts/ThemeContext";
import type { RootNavigation } from "../navigation/types";
import { MarkAllReadButton } from "./MarkAllReadButton";
import { ServerRow } from "./ServerRow";
import { Sheet, SheetScrollView } from "./Sheet";
import { Text } from "./Text";

interface ServerSwitcherSheetProps {
  visible: boolean;
  onClose: () => void;
  /** a server was held: called once this sheet has gone, so its menu can open */
  onOpenMenu: (server: IServer) => void;
}

/** Every server you're in, with what's new in each; picking one opens it. */
export function ServerSwitcherSheet({ visible, onClose, onOpenMenu }: ServerSwitcherSheetProps) {
  const styles = useStyles();
  const navigation = useNavigation<RootNavigation>();
  const { servers, selectedServerId, selectServer, unread } = useData();
  const held = useRef<IServer | null>(null);

  useEffect(() => {
    if (visible) held.current = null;
  }, [visible]);

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismiss={() => {
        const server = held.current;
        held.current = null;
        if (server) onOpenMenu(server);
      }}
      title="Switch server">
      <SheetScrollView contentContainerStyle={styles.list}>
        <View style={styles.header}>
          <Text style={styles.heading}>Servers</Text>
          <MarkAllReadButton serverIds={servers.map((server) => server.id)} label="Mark all servers as read" />
        </View>
        {servers.map((server) => (
          <ServerRow
            key={server.id}
            server={server}
            selected={server.id === selectedServerId}
            unread={unread.servers[server.id] ?? 0}
            mentions={unread.mentions.servers[server.id] ?? 0}
            onPress={() => {
              selectServer(server.id);
              onClose();
              navigation.navigate("Main", { screen: "Server" });
            }}
            onLongPress={() => {
              held.current = server;
              onClose();
            }}
          />
        ))}
      </SheetScrollView>
    </Sheet>
  );
}

const useStyles = makeStyles((_colors, type) => ({
  list: {
    paddingBottom: 8,
    gap: 4,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 8,
  },
  heading: {
    ...type.label,
  },
}));
