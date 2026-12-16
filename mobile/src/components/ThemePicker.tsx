import React, { useState } from "react";
import { Pressable, View } from "react-native";

import { COLOR_THEME_CHOICES, SECRET_LENGTH, secretProgress, type IColorThemeChoice } from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { radius } from "../theme";
import { Icon } from "./Icon";
import { Text } from "./Text";

const HIDDEN_NAMES = COLOR_THEME_CHOICES.filter((theme) => theme.hidden && !theme.requiresTurbo)
  .map((theme) => theme.name)
  .join(" and ");

/**
 * The web's colour themes (Settings → Appearance there), saved to the account
 * so a pick here or there shows on both. Picking the six shown themes in turn
 * finds the hidden two, as on the web.
 */
export function ThemePicker() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { preferences, updatePreferences } = usePreferences();
  const { user } = useSession();
  const [progress, setProgress] = useState(0);
  const [found, setFound] = useState(false);

  const current = preferences.colorTheme ?? "fusion";
  const unlocked = !!preferences.colorThemesUnlocked;
  const themes = COLOR_THEME_CHOICES.filter((theme) =>
    theme.requiresTurbo ? !!user?.turbo || theme.id === current : !theme.hidden || unlocked || theme.id === current,
  );

  const pick = (theme: IColorThemeChoice) => {
    const next = secretProgress(progress, theme.id);
    setProgress(next);
    const discovered = !unlocked && next >= SECRET_LENGTH;
    if (discovered) setFound(true);
    updatePreferences({
      colorTheme: theme.id === "fusion" ? undefined : theme.id,
      ...(discovered ? { colorThemesUnlocked: true } : {}),
    });
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel="Colour theme">
        {themes.map((theme) => (
          <Swatch key={theme.id} theme={theme} selected={theme.id === current} onPress={() => pick(theme)} />
        ))}
      </View>
      {found ? (
        <View style={styles.found}>
          <Icon name="sparkles" size={15} color={colors.accent} />
          <Text style={styles.foundText}>You found {HIDDEN_NAMES}.</Text>
        </View>
      ) : null}
    </View>
  );
}

/** A small window in a theme's own colours: a panel, a line of text, and its accent. */
function Swatch({ theme, selected, onPress }: { theme: IColorThemeChoice; selected: boolean; onPress: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const c = theme.colors;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={theme.name}
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.swatch, selected && styles.swatchSelected, pressed && styles.swatchPressed]}>
      <View style={[styles.preview, { backgroundColor: c["--background"], borderColor: c["--border"] }]}>
        <View style={[styles.previewPanel, { backgroundColor: c["--secondary"] }]}>
          <View style={[styles.previewLine, { backgroundColor: c["--muted-foreground"], width: "70%" }]} />
          <View style={[styles.previewLine, { backgroundColor: c["--accent"], width: "90%" }]} />
        </View>
        <View style={styles.previewBody}>
          <View style={[styles.previewLine, { backgroundColor: c["--foreground"], width: "80%" }]} />
          <View style={[styles.previewLine, { backgroundColor: c["--muted-foreground"], width: "55%" }]} />
          <View style={[styles.previewButton, { backgroundColor: c["--primary"] }]} />
        </View>
      </View>
      <View style={styles.nameRow}>
        <Text style={[styles.name, selected && styles.nameSelected]} numberOfLines={1}>
          {theme.name}
        </Text>
        {selected ? <Icon name="check" size={14} color={colors.accent} /> : null}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: {
    gap: 10,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  swatch: {
    width: "31%",
    flexGrow: 1,
    gap: 6,
    padding: 6,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  swatchSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.accentBg,
  },
  swatchPressed: {
    backgroundColor: colors.surfaceHover,
  },
  preview: {
    flexDirection: "row",
    height: 54,
    borderRadius: radius.md,
    borderWidth: 1,
    overflow: "hidden",
  },
  previewPanel: {
    width: "34%",
    gap: 5,
    padding: 6,
  },
  previewBody: {
    flex: 1,
    gap: 5,
    padding: 6,
  },
  previewLine: {
    height: 4,
    borderRadius: 2,
  },
  previewButton: {
    marginTop: "auto",
    alignSelf: "flex-end",
    width: 18,
    height: 8,
    borderRadius: 4,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 2,
  },
  name: {
    flex: 1,
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  nameSelected: {
    color: colors.text,
  },
  found: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginHorizontal: 4,
  },
  foundText: {
    color: colors.accent,
    fontSize: 13,
  },
}));
