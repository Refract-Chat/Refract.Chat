import React, { useCallback, useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, View } from "react-native";
import { useNavigation } from "@react-navigation/native";

import { EventInvitationsRow } from "../components/calendar/EventInvitations";
import { useDockClearance } from "../components/Dock";
import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ConnectionPill, ScreenHeader } from "../components/ScreenHeader";
import { MarkAllReadButton } from "../components/MarkAllReadButton";
import { ServerRow } from "../components/ServerRow";
import { Text } from "../components/Text";
import { useData } from "../contexts/DataContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import type { RootNavigation } from "../navigation/types";

/** The complete server list is always available from the Home tab. */
export function HomeScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation<RootNavigation>();
  const clearance = useDockClearance();
  const { servers, serversLoaded, selectedServerId, selectServer, unread, refresh } = useData();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  return (
    <Screen>
      <ScreenHeader
        label="Home"
        title="All servers"
        right={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ConnectionPill />
            <MarkAllReadButton serverIds={servers.map((server) => server.id)} label="Mark all servers as read" />
          </View>
        }
      />
      <FlatList
        data={servers}
        extraData={{ selectedServerId, unread }}
        keyExtractor={(server) => String(server.id)}
        ListHeaderComponent={<EventInvitationsRow />}
        renderItem={({ item }) => (
          <ServerRow
            server={item}
            selected={item.id === selectedServerId}
            unread={unread.servers[item.id] ?? 0}
            mentions={unread.mentions.servers[item.id] ?? 0}
            onPress={() => {
              selectServer(item.id);
              navigation.navigate("Main", { screen: "Server" });
            }}
          />
        )}
        contentContainerStyle={[styles.content, { paddingBottom: clearance }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.panel}
          />
        }
        ListEmptyComponent={
          serversLoaded ? (
            <View style={styles.empty}>
              <Icon name="server" size={28} color={colors.faint} />
              <Text style={styles.emptyTitle}>No servers yet</Text>
              <Text style={styles.emptyText}>Servers you join on this instance show up here.</Text>
            </View>
          ) : (
            <ActivityIndicator color={colors.accent} style={styles.loading} />
          )
        }
      />
    </Screen>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: {
    flexGrow: 1,
    paddingHorizontal: 12,
    gap: 4,
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 40,
  },
  emptyTitle: {
    ...type.heading,
  },
  emptyText: {
    ...type.small,
    textAlign: "center",
    color: colors.faint,
  },
  loading: {
    marginTop: 40,
  },
}));
