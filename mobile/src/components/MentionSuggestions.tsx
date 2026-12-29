import React from "react";
import { Pressable, ScrollView, View } from "react-native";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import type { MentionCandidate } from "../lib/mentionDraft";
import { radius } from "../theme";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import { Text } from "./Text";

const ICONS = { everyone: "users", channel: "hash", role: "shield" } as const;

/** The people, roles, everyone and the channel matching an `@` being typed, above the composer. */
export function MentionSuggestions({
  suggestions,
  onPick,
}: {
  suggestions: readonly MentionCandidate[];
  onPick: (candidate: MentionCandidate) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.panel} accessibilityLabel="Mentions">
      {/* "always": a tap picks while the keyboard stays up and the draft keeps its caret */}
      <ScrollView keyboardShouldPersistTaps="always" contentContainerStyle={styles.list}>
        {suggestions.map((candidate) => (
          <Pressable
            key={candidate.token}
            onPress={() => onPick(candidate)}
            accessibilityRole="button"
            accessibilityLabel={`Mention ${candidate.label}${candidate.handle ? `, @${candidate.handle}` : ""}`}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            {candidate.user ? (
              <Avatar
                name={candidate.label}
                media={candidate.user.icon}
                shape={candidate.user.avatarShape}
                turbo={candidate.user.turbo}
                size={28}
              />
            ) : (
              <View style={styles.glyph}>
                <Icon name={ICONS[candidate.type as keyof typeof ICONS]} size={15} color={colors.muted} />
              </View>
            )}
            <View style={styles.names}>
              <Text style={styles.label} numberOfLines={1}>
                {candidate.label}
              </Text>
              {candidate.handle && candidate.handle !== candidate.label ? (
                <Text style={styles.handle} numberOfLines={1}>
                  @{candidate.handle}
                </Text>
              ) : null}
            </View>
            <Text style={styles.type}>{candidate.type}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  panel: {
    // four and a half rows, so a longer list shows it scrolls
    maxHeight: 198,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
    overflow: "hidden",
  },
  list: {
    paddingVertical: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  pressed: {
    backgroundColor: colors.surfaceHover,
  },
  glyph: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  names: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
  },
  label: {
    ...type.body,
    flexShrink: 1,
  },
  handle: {
    ...type.small,
    color: colors.faint,
    flexShrink: 2,
  },
  type: {
    ...type.tiny,
  },
}));
