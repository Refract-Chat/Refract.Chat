import React, { createContext, useContext } from "react";
import { Text as NativeText, StyleSheet, type TextProps, type TextStyle } from "react-native";

import { useTheme } from "../contexts/ThemeContext";
import { fonts } from "../theme";

/**
 * Text in Inter. Android can't synthesise weights for a loaded font, so each
 * weight is its own family: styles keep using `fontWeight`, and it is turned
 * into the matching family here.
 *
 * Nested text inherits its parent's family unless it sets a weight of its own.
 *
 * Text is drawn in the theme's foreground unless a style colours it, as the
 * web's inherits `--foreground`. A phone's own default is black, whatever the
 * theme, so a label that set only its size vanished into a dark background.
 */
const Nested = createContext(false);

function familyFor(weight: TextStyle["fontWeight"]): string {
  switch (String(weight ?? "400")) {
    case "500":
      return fonts.medium;
    case "600":
      return fonts.semibold;
    case "700":
    case "800":
    case "900":
    case "bold":
      return fonts.bold;
    default:
      return fonts.regular;
  }
}

export function Text({ style, ...props }: TextProps) {
  const nested = useContext(Nested);
  const { colors } = useTheme();
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  // nested text takes its parent's colour, which is already the theme's
  const themed = !nested && flat.color === undefined ? { color: colors.text } : null;

  let font: TextStyle | null = null;
  if (!flat.fontFamily && (!nested || flat.fontWeight !== undefined)) {
    font = { fontFamily: familyFor(flat.fontWeight), fontWeight: "normal" };
  }

  const text = <NativeText {...props} style={themed || font ? [themed, style, font] : style} />;
  return nested ? text : <Nested.Provider value>{text}</Nested.Provider>;
}
