import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "../contexts/ThemeContext";
import { radius, type Palette } from "../theme";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";

type Variant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: Variant;
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

function variantColors(colors: Palette, variant: Variant) {
  switch (variant) {
    case "secondary":
      return { background: colors.panel, pressed: colors.surfaceHover, text: colors.text, border: colors.line };
    case "ghost":
      return { background: "transparent", pressed: colors.surface, text: colors.muted, border: "transparent" };
    case "danger":
      return {
        background: colors.dangerSoftBg,
        pressed: colors.dangerSoftBorder,
        text: colors.dangerSoft,
        border: colors.dangerSoftBorder,
      };
    default:
      return { background: colors.accent, pressed: colors.muted, text: colors.onAccent, border: colors.accent };
  }
}

export function Button({ title, onPress, variant = "primary", icon, loading, disabled, style }: ButtonProps) {
  const { colors } = useTheme();
  const palette = variantColors(colors, variant);
  const inactive = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: pressed ? palette.pressed : palette.background,
          borderColor: palette.border,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}>
      {loading ? (
        <ActivityIndicator color={palette.text} />
      ) : (
        <View style={styles.content}>
          {icon ? <Icon name={icon} size={17} color={palette.text} /> : null}
          <Text style={[styles.title, { color: palette.text }]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    borderRadius: radius.xl,
    borderWidth: 1,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
  },
});
