import type { IColorThemeChoice } from "@refract-chat/sdk";
import { FUSION_THEME, findColorTheme } from "@refract-chat/sdk";

/**
 * Ready-made colour themes (Settings → Appearance), for a new look in one
 * click rather than by writing colour CSS. Their colours live in the SDK
 * (colorThemes.ts), shared with the mobile app; this applies them as CSS.
 *
 * A theme replaces Fusion's colours inside the `palette` cascade layer
 * (styles/theme.css, styles/fusion-glass.css). A person's own colour CSS
 * (lib/colorCss.ts) sits outside every layer, so it still applies over the
 * theme. Fusion's glass is tinted with its own blue, so a theme draws its
 * glass from its own colours instead.
 */
export {
  COLOR_THEME_CHOICES,
  FUSION_THEME,
  SECRET_LENGTH,
  findColorTheme,
  secretProgress,
  type IColorThemeChoice,
  type IThemeColors,
} from "@refract-chat/sdk";

/** Where each glow sits and how far it reaches; the first three are Fusion's (styles/fusion-glass.css). */
const GLOW_PLACES: [place: string, reach: string][] = [
  ["5% 12%", "48%"],
  ["92% 34%", "48%"],
  ["48% 110%", "54%"],
  ["96% 100%", "46%"],
  ["0% 72%", "46%"],
  ["58% -12%", "46%"],
];

/** A theme's glows as a background, scaled by `strength` (Fusion's fades as the glass clears). */
export function themeAurora(theme: IColorThemeChoice, strength = "var(--fusion-aurora-strength)"): string {
  return theme.glows
    .map((glow, index) => {
      const [place, reach] = GLOW_PLACES[index % GLOW_PLACES.length];
      const tint = `color-mix(in srgb, ${glow} calc(${theme.glowStrength}% * ${strength}), transparent)`;
      return `radial-gradient(ellipse at ${place}, ${tint}, transparent ${reach})`;
    })
    .join(", ");
}

/**
 * A theme as a stylesheet: its colours, and glass drawn from them. Being in
 * the palette layer after Fusion's own, it wins over Fusion's rules of the
 * same specificity, Reduce transparency's solid surfaces included.
 */
export function colorThemeCss(theme: IColorThemeChoice): string {
  const colors = Object.entries(theme.colors).map(([name, value]) => `${name}: ${value};`);
  return `@layer palette {
  :root {
    ${colors.join("\n    ")}
    --fusion-aurora: ${themeAurora(theme)};
    --fusion-panel: color-mix(in srgb, var(--secondary) 58%, transparent);
    --fusion-raised: color-mix(in srgb, color-mix(in srgb, var(--secondary) 70%, var(--accent)) 76%, transparent);
    --fusion-overlay: color-mix(in srgb, var(--secondary) 88%, transparent);
    --fusion-input: color-mix(in srgb, var(--background) 48%, transparent);
    --fusion-edge: color-mix(in srgb, color-mix(in srgb, var(--primary) 35%, var(--foreground)) 18%, transparent);
    --fusion-highlight: rgb(255 255 255 / 10%);
    --fusion-reflection: linear-gradient(135deg, rgb(255 255 255 / 6%), transparent 42%, color-mix(in srgb, var(--primary) 5%, transparent));
  }

  :root[data-transparency="reduced"] {
    --fusion-panel: var(--secondary);
    --fusion-raised: color-mix(in srgb, var(--secondary) 50%, var(--accent));
    --fusion-overlay: var(--secondary);
    --fusion-input: color-mix(in srgb, var(--background) 50%, var(--secondary));
    --fusion-hover: color-mix(in srgb, var(--accent) 85%, var(--primary));
    --fusion-edge: var(--border);
    --fusion-highlight: color-mix(in srgb, var(--accent) 50%, var(--border));
  }
}`;
}

const supported = typeof CSSStyleSheet !== "undefined" && "replaceSync" in CSSStyleSheet.prototype;
let applied: CSSStyleSheet | null = null;

/** Apply a theme to this document in place of the one before. Fusion's own colours need no sheet. */
export function applyColorTheme(id: string | undefined) {
  if (!supported) return;
  const theme = findColorTheme(id);
  applied ??= new CSSStyleSheet();
  const others = document.adoptedStyleSheets.filter((sheet) => sheet !== applied);
  if (theme === FUSION_THEME) {
    document.adoptedStyleSheets = others;
    return;
  }
  applied.replaceSync(colorThemeCss(theme));
  // first, leaving the colour CSS sheet last; adopted sheets still follow the app's own
  document.adoptedStyleSheets = [applied, ...others];
}
