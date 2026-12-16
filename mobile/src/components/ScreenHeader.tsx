import React, { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useSocket } from "../contexts/SocketContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { radius, space } from "../theme";
import { Icon } from "./Icon";
import { Text } from "./Text";

interface ScreenHeaderProps {
  label: string;
  title: string;
  /** beside the title; the connection pill unless given, and nothing for null */
  right?: React.ReactNode;
  /** a screen opened from a tab shows a way back */
  onBack?: () => void;
}

/** The top of a tab: Fusion's small spaced label over a large title. */
export function ScreenHeader({ label, title, right, onBack }: ScreenHeaderProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + space.md }]}>
      {onBack ? (
        <Pressable onPress={onBack} hitSlop={10} accessibilityLabel="Back" style={styles.back}>
          <Icon name="chevron-left" size={26} color={colors.text} />
        </Pressable>
      ) : null}
      <View style={styles.titles}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      </View>
      {right === undefined ? <ConnectionPill /> : right}
    </View>
  );
}

// long enough without a connection to say so, so starting up doesn't flash it
const OFFLINE_AFTER_MS = 10_000;

/** Whether live updates are arriving; offline, what shows is what the phone kept (lib/diskCache). */
export function ConnectionPill() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { isConnected } = useSocket();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    setOffline(false);
    if (isConnected) return;
    const timer = setTimeout(() => setOffline(true), OFFLINE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isConnected]);
  return (
    <View
      style={styles.pill}
      accessible
      accessibilityLabel={offline ? "Offline. Showing what's saved on this phone." : undefined}>
      <View
        style={[styles.dot, { backgroundColor: isConnected ? colors.online : offline ? colors.offline : colors.idle }]}
      />
      <Text style={styles.pillText}>{isConnected ? "Live" : offline ? "Offline" : "Connecting"}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  header: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: space.md,
    paddingHorizontal: 20,
    paddingBottom: space.lg,
  },
  titles: {
    flex: 1,
    gap: 4,
  },
  back: {
    marginLeft: -8,
    marginBottom: 2,
  },
  label: {
    ...type.label,
    color: colors.accent,
  },
  title: {
    ...type.title,
    fontSize: 28,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    marginBottom: 4,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  pillText: {
    color: colors.muted,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
}));
