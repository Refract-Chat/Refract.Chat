import React from "react";
import { Pressable, View } from "react-native";
import { useActivitySession } from "../contexts/ActivityContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { Icon } from "./Icon";
import { Text } from "./Text";

export function ChannelActivityIndicator({ channelId, onPress }: { channelId: number; onPress?: () => void }) {
  const activity = useActivitySession(channelId);
  const styles = useStyles();
  const { colors } = useTheme();
  if (!activity) return null;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={`${activity.activity.name} activity in progress${onPress ? ", view voice channel" : ""}`}
      style={styles.card}>
      <Icon name="gamepad-2" size={16} color={colors.accent} />
      <View style={styles.copy}>
        <Text style={styles.title} numberOfLines={1}>
          {activity.activity.name} · {activity.participantIds.length} playing
        </Text>
        <Text style={styles.hint}>Join this activity on desktop or web</Text>
      </View>
      {onPress ? <Icon name="chevron-right" size={16} color={colors.accent} /> : null}
    </Pressable>
  );
}

const useStyles = makeStyles((colors, type) => ({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 10,
    padding: 10,
    marginHorizontal: 12,
    marginVertical: 4,
    backgroundColor: colors.accentFaint,
  },
  copy: { flex: 1, gap: 3 },
  title: { ...type.small, color: colors.accent, fontWeight: "600" },
  hint: { ...type.tiny, color: colors.muted },
}));
