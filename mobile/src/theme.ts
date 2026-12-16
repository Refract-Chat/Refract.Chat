import { DarkTheme, DefaultTheme, type Theme } from "@react-navigation/native";
import type { TextStyle } from "react-native";

import { resolveThemeVariables, type IResolvedTheme, type IThemeGlow } from "@refract-chat/sdk";

/**
 * Fusion, the web client's interface (frontend/src/styles/theme.css and
 * fusion-glass.css), adapted for touch: the same palette, with type and hit
 * targets sized for a phone rather than a pointer.
 *
 * The colours come from the same variables the web draws with: a person's
 * colour theme, then their own colour CSS over it, resolved to solid colours
 * by the SDK (resolveThemeVariables). Glass surfaces are the web's
 * reduced-transparency colours, the opaque set it falls back to without
 * backdrop blur, which a phone doesn't do cheaply. The aurora behind them is
 * drawn by components/Backdrop.
 *
 * Each palette name is drawn from one web variable:
 *
 *   bg            --background        panel         --fusion-panel
 *   text          --foreground        raised        --fusion-raised
 *   muted         --muted-foreground  overlay       --fusion-overlay
 *   accent        --primary           input         --fusion-input
 *   onAccent      --button-text       line          --fusion-edge
 *   secondary     --secondary         surfaceHover  --fusion-hover
 *   accentBg      --accent            highlight     --fusion-highlight
 *   surface       --muted             aurora        --fusion-aurora
 *   border        --border            dangerStrong  --destructive
 *
 * The rest follow from those, except presence, unread and signal colours,
 * which mean the same in every theme. Fusion's own colours keep the values
 * tuned for it by hand.
 */
export interface Palette {
  bg: string;
  bgDeep: string;
  panel: string;
  raised: string;
  overlay: string;
  input: string;
  // --secondary, the web's --shell-panel: behind call portraits
  secondary: string;
  surface: string;
  surfaceHover: string;
  line: string;
  highlight: string;
  border: string;
  // the floating dock and call bar sit over content, so keep a little of the glass
  glass: string;

  text: string;
  muted: string;
  faint: string;

  accent: string;
  accentBg: string;
  // primary at 20% and 8%: mention chips, your own reactions, rows that mention you
  accentSoft: string;
  accentFaint: string;
  // text drawn on an accent fill (--button-text)
  onAccent: string;

  danger: string;
  dangerStrong: string;
  dangerBg: string;
  // the call bar's leave button
  leave: string;
  dangerSoft: string;
  dangerSoftBg: string;
  dangerSoftBorder: string;
  warning: string;

  // the jump-to-latest pill (cyan-100 on cyan-300 / cyan-900 in Fusion)
  cyanText: string;
  cyanEdge: string;
  cyanFill: string;

  // the call stage's centre orb
  orb: string;
  orbRim: string;
  orbShine: string;

  black: string;
  white: string;
  // what glass casts on what's behind it
  shadow: string;

  // unread pills (red-500)
  badge: string;
  onBadge: string;

  online: string;
  idle: string;
  dnd: string;
  busy: string;
  offline: string;

  pingGood: string;
  pingFair: string;
  pingPoor: string;

  // a conversation header's call button, which the web fills once a call is on:
  // red-600 to end it, green-600 while it dials; the glyph on either is white
  callEnd: string;
  callDial: string;
  // someone who just joined, in a server's messages (emerald-400)
  joined: string;

  // the fallback behind a picture-less avatar (blue-600 to indigo-700)
  avatarFrom: string;
  avatarTo: string;
  // a server without a picture or colour (foreground at 10%)
  glyph: string;

  // the glows behind the shell, from the top left round; none for a plain canvas
  aurora: readonly IThemeGlow[];
  // a light background, which wants dark status-bar text
  light: boolean;
}

/** Colours that mean the same whatever the theme: presence, unread, signal and the call bar's leave. */
const FIXED = {
  leave: "#b97164",
  dangerSoft: "#df9a8e",
  dangerSoftBg: "#b9716433",
  dangerSoftBorder: "#b9716466",
  warning: "#ffd230",
  black: "#000000",
  white: "#ffffff",
  badge: "#fb2c36",
  onBadge: "#ffffff",
  online: "#00bc7d",
  idle: "#fe9a00",
  dnd: "#fb2c36",
  busy: "#f97316",
  offline: "#62748e",
  pingGood: "#3fae68",
  pingFair: "#d6a033",
  pingPoor: "#d65f4c",
  callEnd: "#dc2626",
  callDial: "#16a34a",
  joined: "#00d492",
  avatarFrom: "#155dfc",
  avatarTo: "#432dd7",
} as const;

/** Fusion's own palette, tuned by hand for a phone. */
const FUSION_PALETTE: Palette = {
  ...FIXED,
  bg: "#080d18",
  bgDeep: "#050912",
  panel: "#111c2d",
  raised: "#18253a",
  overlay: "#111c2d",
  input: "#0c1626",
  secondary: "#101a2a",
  surface: "#152238",
  surfaceHover: "#243e51",
  line: "#35485f",
  highlight: "#304156",
  border: "#3b4e68",
  glass: "#131e31f0",

  text: "#eef5ff",
  muted: "#bacce2",
  faint: "#8696ad",

  accent: "#70e3ff",
  accentBg: "#20324a",
  accentSoft: "#70e3ff33",
  accentFaint: "#70e3ff14",
  onAccent: "#081522",

  danger: "#ff6467",
  dangerStrong: "#d4183d",
  dangerBg: "#d4183d26",

  cyanText: "#cefafe",
  cyanEdge: "#53eafd",
  cyanFill: "#0e2a3a",

  orb: "#344d69",
  orbRim: "#b6ddff",
  orbShine: "#dbf9ff",

  shadow: "#00030c",
  glyph: "#eef5ff1a",

  aurora: [
    { color: "#1989b2", opacity: 0.18 },
    { color: "#764fd7", opacity: 0.18 },
    { color: "#1f74b7", opacity: 0.14 },
  ],
  light: false,
};

/** A palette colour at some opacity, for the translucent tints Fusion layers over glass. */
export function alpha(color: string, opacity: number): string {
  const level = Math.round(Math.min(1, Math.max(0, opacity)) * 255);
  return `${color.slice(0, 7)}${level.toString(16).padStart(2, "0")}`;
}

/** Two `#rrggbb` colours mixed, `weight` of the first, as CSS's color-mix in srgb. */
export function mix(a: string, b: string, weight: number): string {
  const channel = (color: string, index: number) => parseInt(color.slice(1 + index * 2, 3 + index * 2), 16);
  const mixed = [0, 1, 2].map((index) =>
    Math.round(channel(a, index) * weight + channel(b, index) * (1 - weight))
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${mixed.join("")}`;
}

const FUSION_RESOLVED = resolveThemeVariables(undefined);

function isFusion(resolved: IResolvedTheme): boolean {
  const same = (Object.keys(FUSION_RESOLVED.colors) as (keyof IResolvedTheme["colors"])[]).every(
    (name) => resolved.colors[name] === FUSION_RESOLVED.colors[name],
  );
  return (
    same &&
    resolved.glows.length === FUSION_RESOLVED.glows.length &&
    resolved.glows.every(
      (glow, index) =>
        glow.color === FUSION_RESOLVED.glows[index].color && glow.opacity === FUSION_RESOLVED.glows[index].opacity,
    )
  );
}

/** The palette for a resolved theme: Fusion's own, or one drawn from the variables. */
export function paletteFromVariables(resolved: IResolvedTheme): Palette {
  if (isFusion(resolved)) return FUSION_PALETTE;
  const v = resolved.colors;
  const { light } = resolved;
  const bg = v["--background"];
  const text = v["--foreground"];
  const primary = v["--primary"];
  const destructive = v["--destructive"];
  return {
    ...FIXED,
    bg,
    bgDeep: mix(bg, "#000000", 0.6),
    panel: v["--fusion-panel"],
    raised: v["--fusion-raised"],
    overlay: v["--fusion-overlay"],
    input: v["--fusion-input"],
    secondary: v["--secondary"],
    surface: v["--muted"],
    surfaceHover: v["--fusion-hover"],
    line: v["--fusion-edge"],
    highlight: v["--fusion-highlight"],
    border: v["--border"],
    glass: alpha(v["--fusion-raised"], 0.94),

    text,
    muted: v["--muted-foreground"],
    faint: mix(v["--muted-foreground"], bg, 0.7),

    accent: primary,
    accentBg: v["--accent"],
    accentSoft: alpha(primary, 0.2),
    accentFaint: alpha(primary, 0.08),
    onAccent: v["--button-text"],

    // red text reads lighter on a dark canvas, as Fusion's red-400 over its --destructive
    danger: light ? destructive : mix(destructive, "#ffffff", 0.6),
    dangerStrong: destructive,
    dangerBg: alpha(destructive, 0.15),

    cyanText: mix(primary, text, 0.4),
    cyanEdge: primary,
    cyanFill: mix(primary, bg, 0.15),

    orb: mix(primary, v["--muted"], 0.25),
    orbRim: mix(primary, text, 0.55),
    orbShine: mix(primary, "#ffffff", 0.3),

    shadow: light ? mix(text, "#000000", 0.5) : FUSION_PALETTE.shadow,
    glyph: alpha(text, 0.1),

    aurora: resolved.glows,
    light,
  };
}

export const fonts = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  bold: "Inter_700Bold",
} as const;

export const radius = {
  sm: 6,
  md: 8,
  lg: 10,
  xl: 14,
  dock: 22,
  pill: 999,
} as const;

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

/** Type sizes, coloured from a palette. */
function typeScale(colors: Palette) {
  return {
    // the small spaced capitals Fusion uses for section headings
    label: {
      fontSize: 11,
      fontWeight: "600",
      letterSpacing: 1.3,
      textTransform: "uppercase",
      color: colors.faint,
    },
    title: {
      fontSize: 22,
      fontWeight: "700",
      letterSpacing: -0.6,
      color: colors.text,
    },
    heading: {
      fontSize: 16,
      fontWeight: "600",
      color: colors.text,
    },
    body: {
      fontSize: 15,
      lineHeight: 22,
      color: colors.text,
    },
    small: {
      fontSize: 13,
      color: colors.muted,
    },
    tiny: {
      fontSize: 11,
      color: colors.faint,
    },
  } satisfies Record<string, TextStyle>;
}

export type TypeScale = ReturnType<typeof typeScale>;

export interface AppTheme {
  colors: Palette;
  type: TypeScale;
  navigationTheme: Theme;
}

/** Everything drawn from one palette: type colours and the navigator's own theme. */
export function buildTheme(colors: Palette): AppTheme {
  const base = colors.light ? DefaultTheme : DarkTheme;
  return {
    colors,
    type: typeScale(colors),
    navigationTheme: {
      ...base,
      dark: !colors.light,
      colors: {
        ...base.colors,
        primary: colors.accent,
        background: colors.bg,
        card: colors.panel,
        text: colors.text,
        border: colors.line,
        notification: colors.badge,
      },
      fonts: {
        regular: { fontFamily: fonts.regular, fontWeight: "normal" },
        medium: { fontFamily: fonts.medium, fontWeight: "normal" },
        bold: { fontFamily: fonts.semibold, fontWeight: "normal" },
        heavy: { fontFamily: fonts.bold, fontWeight: "normal" },
      },
    },
  };
}

/** Fusion's own, for anything drawn before an account's theme is known. */
export const fusionTheme = buildTheme(FUSION_PALETTE);
