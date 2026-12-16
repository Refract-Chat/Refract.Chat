import React from "react";
import { Text } from "./Text";
import { makeStyles } from "../contexts/ThemeContext";

export function BotBadge() {
  const styles = useStyles();
  return (
    <Text accessibilityLabel="Bot account" style={styles.badge}>
      BOT
    </Text>
  );
}

const useStyles = makeStyles((colors) => ({
  badge: {
    color: colors.accent,
    backgroundColor: colors.accentSoft,
    fontSize: 10,
    fontWeight: "700",
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: "hidden",
  },
}));
