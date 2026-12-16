import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { usePreferences } from "./PreferencesContext";
import { applyColorCss, backgroundMode } from "../lib/colorCss";
import { applyColorTheme } from "../lib/colorThemes";
import { usePageHidden } from "../lib/pageVisibility";

export type ThemeMode = "light" | "dark";

interface ThemeContextType {
  /** whether the background is light or dark, once a person's own colour CSS is applied */
  mode: ThemeMode;
  animationsEnabled: boolean;
  setAnimationsEnabled: (enabled: boolean) => void;
  reducedTransparency: boolean;
  setReducedTransparency: (reduced: boolean) => void;
  /** no blur and no decorative animation: the saved choice, or else the system's reduced motion */
  reducedEffects: boolean;
  setReducedEffects: (reduced: boolean) => void;
  /** how see-through the glass is, 0 (Fusion's frosted glass) to 100 (clear) */
  glassTransparency: number;
  setGlassTransparency: (percent: number) => void;
}

/** the saved glass transparency as a percentage, 0-100; anything unreadable is Fusion's own glass */
function glassTransparencyPercent(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, 0), 100) : 0;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function useSystemPreference(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);

  useEffect(() => {
    const media = window.matchMedia(query);
    const syncPreference = () => setMatches(media.matches);
    syncPreference();
    media.addEventListener("change", syncPreference);
    return () => media.removeEventListener("change", syncPreference);
  }, [query]);

  return matches;
}

/**
 * Fusion is the only interface and its palette lives in CSS (styles/theme.css
 * and styles/fusion-glass.css). This applies what each person changes about
 * it: their colour theme, their own colour CSS, transparency and animation.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { preferences, updatePreferences, isLoaded } = usePreferences();
  const [mode, setMode] = useState<ThemeMode>("dark");
  const animationsEnabled = preferences.enableAnimation ?? true;
  const colorCss = preferences.colorCss ?? "";
  const colorTheme = preferences.colorTheme;
  const systemReducedTransparency = useSystemPreference("(prefers-reduced-transparency: reduce)");
  const forcedColors = useSystemPreference("(forced-colors: active)");
  // An absent preference follows the OS; a saved true or false is a personal override.
  const reducedTransparency = preferences.reduceTransparency ?? systemReducedTransparency;
  const systemReducedMotion = useSystemPreference("(prefers-reduced-motion: reduce)");
  // absent follows the system; never guessed from the hardware, so it looks the same on every machine
  const reducedEffects = preferences.reduceEffects ?? systemReducedMotion;
  const pageHidden = usePageHidden();
  const glassTransparency = glassTransparencyPercent(preferences.glassTransparency);

  // the shell's stylesheets scope Fusion's materials under this attribute
  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-interface-layout", "fusion");
  }, []);

  // the theme goes under the person's own colour CSS, and light or dark is measured from both
  useLayoutEffect(() => {
    applyColorTheme(colorTheme);
    applyColorCss(colorCss);
    const measured = backgroundMode();
    document.documentElement.setAttribute("data-theme", measured);
    setMode(measured);
  }, [colorTheme, colorCss]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-transparency", reducedTransparency ? "reduced" : "glass");
  }, [reducedTransparency]);

  // On the root, so portalled menus, dialogs and toasts follow them as the
  // shell does: blur and decorative animation, the animation choice, and
  // whether anyone can see the page at all (website/src/docs/internals/frontend/effects.md).
  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-effects", reducedEffects ? "reduced" : "full");
  }, [reducedEffects]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-animations", String(animationsEnabled));
  }, [animationsEnabled]);

  useLayoutEffect(() => {
    if (pageHidden) document.documentElement.setAttribute("data-hidden", "true");
    else document.documentElement.removeAttribute("data-hidden");
  }, [pageHidden]);

  // how much of each glass surface's colour is kept (styles/fusion-glass.css); solid
  // panels and forced colours ignore it there
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--fusion-glass-opacity", String(1 - glassTransparency / 100));
  }, [glassTransparency]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const setWindowGlass = window.electronAPI?.setWindowGlass;
    let active = true;
    // Keep the web background until the native compositor confirms support.
    root.removeAttribute("data-desktop-glass");
    if (!setWindowGlass) return;

    // The desktop compositor must also respect live OS accessibility changes,
    // including when an account explicitly opts into the in-app glass style.
    const enabled = isLoaded && !reducedTransparency && !systemReducedTransparency && !forcedColors;
    void setWindowGlass(enabled)
      .then((supported) => {
        if (active && enabled && supported) root.setAttribute("data-desktop-glass", "true");
      })
      .catch(() => {
        // An unsupported platform or old desktop app retains the web glass background.
        if (active) root.removeAttribute("data-desktop-glass");
      });

    return () => {
      active = false;
      root.removeAttribute("data-desktop-glass");
      void setWindowGlass(false).catch(() => {});
    };
  }, [isLoaded, reducedTransparency, systemReducedTransparency, forcedColors]);

  const setAnimationsEnabled = useCallback(
    (enabled: boolean) => updatePreferences({ enableAnimation: enabled }),
    [updatePreferences],
  );

  const setReducedTransparency = useCallback(
    (reduced: boolean) => updatePreferences({ reduceTransparency: reduced }, { immediate: true }),
    [updatePreferences],
  );

  const setReducedEffects = useCallback(
    (reduced: boolean) => updatePreferences({ reduceEffects: reduced }, { immediate: true }),
    [updatePreferences],
  );

  // applied as it is dragged; the save is debounced
  const setGlassTransparency = useCallback(
    (percent: number) => updatePreferences({ glassTransparency: glassTransparencyPercent(percent) }),
    [updatePreferences],
  );

  const value = useMemo(
    () => ({
      mode,
      animationsEnabled,
      setAnimationsEnabled,
      reducedTransparency,
      setReducedTransparency,
      reducedEffects,
      setReducedEffects,
      glassTransparency,
      setGlassTransparency,
    }),
    [
      mode,
      animationsEnabled,
      setAnimationsEnabled,
      reducedTransparency,
      setReducedTransparency,
      reducedEffects,
      setReducedEffects,
      glassTransparency,
      setGlassTransparency,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * Whether decorative motion should rest, for the loops CSS cannot stop (the
 * call orbit, the beam companion, the sign-in backdrop): `still` when
 * animation is off, effects are reduced or the system asks for reduced motion,
 * `hidden` while nobody can see the page. Outside a ThemeProvider it follows
 * the system alone. CSS loops follow the same attributes on the root
 * (styles/motion.css).
 */
export function useMotion(): { still: boolean; hidden: boolean } {
  const theme = useContext(ThemeContext);
  const reducedMotion = useSystemPreference("(prefers-reduced-motion: reduce)");
  const hidden = usePageHidden();
  const still = reducedMotion || (!!theme && (!theme.animationsEnabled || theme.reducedEffects));
  return { still, hidden };
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
