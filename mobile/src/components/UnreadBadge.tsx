import React from "react";
import { View } from "react-native";

import { makeStyles } from "../contexts/ThemeContext";
import { Text } from "./Text";

/** The web's UnreadBadge: a red pill with the count, capped at 99+. */
export function UnreadBadge({ count }: { count: number }) {
  const styles = useStyles();
  if (count <= 0) return null;
  return (
    <View style={styles.badge}>
      <Text style={styles.text}>{count > 99 ? "99+" : count}</Text>
    </View>
  );
}

/** A separate pill marking that something mentions you. */
export function MentionBadge() {
  const styles = useStyles();
  return (
    <View style={styles.badge}>
      <Text style={styles.text}>@</Text>
    </View>
  );
}

/** Unread count and mention pills side by side, or nothing when there's neither. */
export function Badges({ unread, mentions }: { unread: number; mentions: number }) {
  const styles = useStyles();
  if (unread <= 0 && mentions <= 0) return null;
  return (
    <View style={styles.row}>
      {mentions > 0 ? <MentionBadge /> : null}
      <UnreadBadge count={unread} />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  badge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 6,
    borderRadius: 9,
    backgroundColor: colors.badge,
    alignItems: "center",
    justifyContent: "center",
  },
  text: {
    color: colors.onBadge,
    fontSize: 11,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
}));
