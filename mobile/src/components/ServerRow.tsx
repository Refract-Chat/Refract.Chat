import React from "react";
import { Pressable, View } from "react-native";

import type { IServer } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useLivePresence } from "../contexts/LivePresenceContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useServerMenu } from "../hooks/useServerMenu";
import { alpha, radius } from "../theme";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { Badges } from "./UnreadBadge";
import { VoiceFaces } from "./VoiceUsers";

/** A joined server and its activity, shared by Home and the quick switcher. */
export function ServerRow({
  server,
  selected,
  unread,
  mentions,
  onPress,
  beforeSettings,
}: {
  server: IServer;
  selected: boolean;
  unread: number;
  mentions: number;
  onPress: () => void;
  beforeSettings?: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { serverLiveUsers } = useLivePresence();
  const { displayName, findUser } = useData();
  const openMenu = useServerMenu(server, beforeSettings);
  const inCalls = serverLiveUsers(server.id).map((entry) => ({
    key: entry.guid ?? String(entry.id),
    name: displayName(entry.id, server.id, { username: entry.username }),
    user: findUser(entry.id, server.id),
  }));
  const activity =
    unread > 0
      ? `${unread > 99 ? "99+" : unread} new ${unread === 1 ? "message" : "messages"}`
      : mentions > 0
        ? "Unread mentions"
        : "All caught up";

  return (
    <Pressable
      onPress={onPress}
      onLongPress={openMenu}
      accessibilityRole="button"
      accessibilityLabel={`${server.name}, ${activity}${mentions > 0 ? `, ${mentions} mentions` : ""}`}
      accessibilityHint="Opens this server's channels. Touch and hold for server options."
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && styles.rowPressed]}>
      <Avatar name={server.name} media={server.icon} color={server.color} shape="rounded" size={42} />
      <View style={styles.text}>
        <Text style={[styles.name, selected && styles.nameSelected]} numberOfLines={1}>
          {server.name}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {activity}
        </Text>
      </View>
      {inCalls.length > 0 ? (
        <View style={styles.live}>
          <Icon name="headphones" size={12} color={colors.online} />
          <VoiceFaces users={inCalls} size={18} max={3} />
        </View>
      ) : null}
      <Badges unread={0} mentions={mentions} />
      {selected ? <Icon name="check" size={16} color={colors.accent} /> : null}
    </Pressable>
  );
}

const useStyles = makeStyles((colors, type) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: "transparent",
  },
  rowSelected: {
    backgroundColor: colors.accentBg,
    borderColor: alpha(colors.accent, 0.22),
  },
  rowPressed: {
    backgroundColor: colors.surface,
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
  nameSelected: {
    color: colors.accent,
  },
  meta: {
    ...type.tiny,
  },
  live: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
}));
