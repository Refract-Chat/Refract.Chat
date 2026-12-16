import React, { useState } from "react";
import { ActivityIndicator, Alert, Pressable } from "react-native";

import { useData } from "../contexts/DataContext";
import { useTheme } from "../contexts/ThemeContext";
import { Icon } from "./Icon";

export function MarkAllReadButton({
  channelIds = [],
  serverIds = [],
  label,
}: {
  channelIds?: number[];
  serverIds?: number[];
  label: string;
}) {
  const { unread, markChannelRead, markServerRead } = useData();
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const channels = [...new Set(channelIds)].filter(
    (id) => (unread.channels[id] ?? 0) > 0 || (unread.mentions.channels[id] ?? 0) > 0,
  );
  const servers = [...new Set(serverIds)].filter(
    (id) => (unread.servers[id] ?? 0) > 0 || (unread.mentions.servers[id] ?? 0) > 0,
  );
  const disabled = busy || (!channels.length && !servers.length);
  const markRead = async () => {
    if (disabled) return;
    setBusy(true);
    let failed = false;
    try {
      for (const channelId of channels) {
        try {
          await markChannelRead(channelId);
        } catch {
          failed = true;
        }
      }
      for (const serverId of servers) {
        try {
          await markServerRead(serverId);
        } catch {
          failed = true;
        }
      }
      if (failed)
        Alert.alert("Couldn't mark all as read", "Some conversations could not be marked as read. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Pressable
      onPress={() => void markRead()}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 12,
        opacity: disabled ? 0.4 : 1,
        backgroundColor: pressed ? colors.surface : colors.panel,
      })}>
      {busy ? <ActivityIndicator color={colors.muted} /> : <Icon name="check-check" size={20} color={colors.muted} />}
    </Pressable>
  );
}
