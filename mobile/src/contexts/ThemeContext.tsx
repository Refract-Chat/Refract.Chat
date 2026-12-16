import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { StyleSheet } from "react-native";

import { resolveThemeVariables } from "@refract-chat/sdk";

import { storage } from "../lib/storage";
import { buildTheme, fusionTheme, paletteFromVariables, type AppTheme, type Palette, type TypeScale } from "../theme";
import { usePreferences } from "./PreferencesContext";
import { useSession } from "./SessionContext";

interface Appearance {
  colorTheme?: string;
  colorCss?: string;
}

const ThemeContext = createContext<AppTheme>(fusionTheme);

/**
 * The account's colour theme and colour CSS, the same ones the web client
 * applies, as this app's palette. Signed out it is Fusion's own; while a saved
 * session is being restored it is whatever was shown last, so starting up
 * doesn't flash Fusion's colours first.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { status } = useSession();
  const { preferences } = usePreferences();
  const [cached, setCached] = useState<Appearance | null>(null);

  useEffect(() => {
    void storage.getAppearance().then((saved) => {
      if (!saved) return;
      setCached({
        colorTheme: typeof saved.colorTheme === "string" ? saved.colorTheme : undefined,
        colorCss: typeof saved.colorCss === "string" ? saved.colorCss : undefined,
      });
    });
  }, []);

  const signedIn = status === "signedIn";
  const restoring = status === "booting" || status === "unreachable";
  const colorTheme = signedIn ? preferences.colorTheme : restoring ? cached?.colorTheme : undefined;
  const colorCss = signedIn ? preferences.colorCss : restoring ? cached?.colorCss : undefined;

  const theme = useMemo(
    () => buildTheme(paletteFromVariables(resolveThemeVariables(colorTheme, colorCss))),
    [colorTheme, colorCss],
  );

  // remembered for the next start, and forgotten on signing out
  useEffect(() => {
    if (signedIn) {
      void storage.setAppearance(colorTheme || colorCss ? { colorTheme, colorCss } : null);
    } else if (status === "signedOut" || status === "needsInstance") {
      void storage.setAppearance(null);
    }
  }, [signedIn, status, colorTheme, colorCss]);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

/** The palette, type scale and navigator theme in use. */
export function useTheme(): AppTheme {
  return useContext(ThemeContext);
}

// React Native does not export the shape StyleSheet.create accepts by name
type NamedStyles = Parameters<typeof StyleSheet.create>[0];

/**
 * Styles drawn from the palette, made once per theme rather than on every
 * render: `const useStyles = makeStyles((colors, type) => ({ ... }))` beside a
 * component, then `const styles = useStyles()` inside it.
 */
export function makeStyles<T extends NamedStyles>(
  factory: (colors: Palette, type: TypeScale) => T & NamedStyles,
): () => T {
  const made = new WeakMap<Palette, T>();
  return function useStyles() {
    const { colors, type } = useContext(ThemeContext);
    let styles = made.get(colors);
    if (!styles) {
      styles = StyleSheet.create(factory(colors, type));
      made.set(colors, styles);
    }
    return styles;
  };
}
