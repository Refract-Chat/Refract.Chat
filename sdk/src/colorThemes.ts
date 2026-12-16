import type { IColorTheme } from "./types/const.js";

/**
 * Fusion's colours, the ready-made colour themes, and the variables a person's
 * own colour CSS can set, shared by every client.
 *
 * The web applies these as CSS (frontend/src/lib/colorThemes.ts builds the
 * stylesheet; styles/theme.css and fusion-glass.css hold Fusion's own). A
 * client without a browser resolves the same variables to plain colours with
 * resolveThemeVariables, so a theme or colour CSS chosen anywhere looks the
 * same everywhere.
 */

/** The colours a theme sets. Cards, popovers, focus rings and the rest follow these. */
export type IThemeColors = Record<
  | "--background"
  | "--foreground"
  | "--muted-foreground"
  | "--primary"
  | "--button-text"
  | "--secondary"
  | "--muted"
  | "--accent"
  | "--border",
  string
>;

export interface IColorThemeChoice {
  /** `fusion` is Fusion's own colours, which leaving the preference out keeps */
  id: IColorTheme | "fusion";
  name: string;
  colors: IThemeColors;
  /** the glows behind everything, from the top left round, as Fusion's blue and violet ones */
  glows: string[];
  /** how strongly the glows show, in percent */
  glowStrength: number;
  /** Not offered by default; the theme sequence reveals those without a separate requirement. */
  hidden?: boolean;
  /** Offered only to accounts that unlocked Turbo Pro Max, independently of the theme easter egg. */
  requiresTurbo?: boolean;
}

export const FUSION_THEME: IColorThemeChoice = {
  id: "fusion",
  name: "Fusion",
  colors: {
    "--background": "#080d18",
    "--foreground": "#eef5ff",
    "--muted-foreground": "#bacce2",
    "--primary": "#70e3ff",
    "--button-text": "#081522",
    "--secondary": "#101a2a",
    "--muted": "#152238",
    "--accent": "#20324a",
    "--border": "#3b4e68",
  },
  glows: ["#1989b2", "#764fd7", "#1f74b7"],
  glowStrength: 18,
};

/** Fusion, the six themes that reveal Rainbow and Purple Haze, then those themes and Turbo's PURE GOLD. */
export const COLOR_THEME_CHOICES: IColorThemeChoice[] = [
  FUSION_THEME,
  {
    id: "oasis",
    name: "Oasis",
    colors: {
      "--background": "#0d1b2e",
      "--foreground": "#e8f4ff",
      "--muted-foreground": "#afbcc9",
      "--primary": "#0ea5e9",
      "--button-text": "#04131f",
      "--secondary": "#112240",
      "--muted": "#0f1f35",
      "--accent": "#163354",
      "--border": "#2a3d58",
    },
    glows: ["#0ea5e9", "#14b8a6", "#e9a23b"],
    glowStrength: 18,
  },
  {
    id: "midnight",
    name: "Midnight",
    colors: {
      "--background": "#020305",
      "--foreground": "#e8eeff",
      "--muted-foreground": "#acb1be",
      "--primary": "#3f6eea",
      "--button-text": "#ffffff",
      "--secondary": "#070a10",
      "--muted": "#0a0f1c",
      "--accent": "#0d1424",
      "--border": "#18233f",
    },
    glows: ["#1e3a8a", "#3730a3", "#1d4ed8"],
    glowStrength: 16,
  },
  {
    id: "daylight",
    name: "Daylight",
    colors: {
      "--background": "#fffdf9",
      "--foreground": "#1f2937",
      "--muted-foreground": "#596069",
      "--primary": "#2563eb",
      "--button-text": "#ffffff",
      "--secondary": "#f5f1ea",
      "--muted": "#f8f4ec",
      "--accent": "#efe6d8",
      "--border": "#e6dccd",
    },
    glows: ["#fbbf24", "#60a5fa", "#fb7185"],
    glowStrength: 22,
  },
  {
    id: "coral",
    name: "Coral",
    colors: {
      "--background": "#2d1211",
      "--foreground": "#fff1ee",
      "--muted-foreground": "#c8b7b5",
      "--primary": "#ff8a65",
      "--button-text": "#1f0d0a",
      "--secondary": "#44201d",
      "--muted": "#3a1b18",
      "--accent": "#5a2d28",
      "--border": "#704038",
    },
    glows: ["#ff6b4a", "#e11d48", "#fb923c"],
    glowStrength: 20,
  },
  {
    id: "camel",
    name: "Camel",
    colors: {
      "--background": "#2b2216",
      "--foreground": "#fff7e8",
      "--muted-foreground": "#c8c0b1",
      "--primary": "#e8a64c",
      "--button-text": "#24190b",
      "--secondary": "#3a2f20",
      "--muted": "#33291d",
      "--accent": "#4a3d2c",
      "--border": "#64523c",
    },
    glows: ["#d97706", "#a16207", "#f5c26b"],
    glowStrength: 18,
  },
  {
    id: "seaweed",
    name: "Seaweed",
    colors: {
      "--background": "#0f1e17",
      "--foreground": "#e6fff2",
      "--muted-foreground": "#aec5b9",
      "--primary": "#34d399",
      "--button-text": "#062015",
      "--secondary": "#173127",
      "--muted": "#12271f",
      "--accent": "#214437",
      "--border": "#2d5b4b",
    },
    glows: ["#10b981", "#0f766e", "#84cc16"],
    glowStrength: 18,
  },
  {
    id: "rainbow",
    name: "Rainbow",
    colors: {
      "--background": "#130a1f",
      "--foreground": "#fff7ff",
      "--muted-foreground": "#c2b9c5",
      "--primary": "#ff5edb",
      "--button-text": "#1a0420",
      "--secondary": "#241237",
      "--muted": "#1d1030",
      "--accent": "#31184a",
      "--border": "#554f5e",
    },
    glows: ["#ff2d95", "#ffd400", "#00a6ff", "#22c55e", "#ff8a00", "#8b5cf6"],
    glowStrength: 44,
    hidden: true,
  },
  {
    id: "purple-haze",
    name: "Purple Haze",
    colors: {
      "--background": "#0d0618",
      "--foreground": "#f3e8ff",
      "--muted-foreground": "#b7adc3",
      "--primary": "#c084fc",
      "--button-text": "#1d0636",
      "--secondary": "#170b27",
      "--muted": "#130920",
      "--accent": "#231036",
      "--border": "#3e304f",
    },
    glows: ["#7e22ce", "#a21caf", "#4c1d95", "#c084fc"],
    glowStrength: 36,
    hidden: true,
  },
  {
    id: "pure-gold",
    name: "PURE GOLD",
    colors: {
      "--background": "#1b1303",
      "--foreground": "#fff0b3",
      "--muted-foreground": "#cfb97e",
      "--primary": "#ffd343",
      "--button-text": "#332000",
      "--secondary": "#302207",
      "--muted": "#291d06",
      "--accent": "#59400b",
      "--border": "#937127",
    },
    glows: ["#ffd343", "#d48b12", "#fff0a0", "#e2b640"],
    glowStrength: 32,
    hidden: true,
    requiresTurbo: true,
  },
];

/** The theme a saved preference names; anything absent or unknown is Fusion's own. */
export function findColorTheme(id: string | undefined): IColorThemeChoice {
  return COLOR_THEME_CHOICES.find((theme) => theme.id === id) ?? FUSION_THEME;
}

/** The six shown themes, in the order that finds the hidden ones. */
const SECRET_ORDER = COLOR_THEME_CHOICES.filter((theme) => theme !== FUSION_THEME && !theme.hidden).map(
  (theme) => theme.id,
);

/** How many picks in turn find the hidden themes. */
export const SECRET_LENGTH = SECRET_ORDER.length;

/**
 * Progress towards the hidden themes after a pick: the next shown theme in
 * turn moves it on, and anything else starts again (counting a fresh first
 * pick). Found once it reaches SECRET_LENGTH.
 */
export function secretProgress(progress: number, picked: IColorThemeChoice["id"]): number {
  if (picked === SECRET_ORDER[progress]) return progress + 1;
  return picked === SECRET_ORDER[0] ? 1 : 0;
}

/** The base colours a person's colour CSS sets, with Fusion's own values; the rest follow from them. */
export const THEME_BASE_COLORS: [name: string, fusion: string, description: string][] = [
  ["--background", "#080d18", "The canvas behind everything, and cards and menus"],
  ["--foreground", "#eef5ff", "Text"],
  ["--muted-foreground", "#bacce2", "Quieter text: times, hints, descriptions"],
  ["--primary", "#70e3ff", "The accent: highlights, focus rings, buttons, the current page"],
  ["--button-text", "#081522", "Text on accent buttons"],
  ["--secondary", "#101a2a", "Panels"],
  ["--accent", "#20324a", "Hovered and selected rows"],
  ["--border", "#3b4e68", "Borders and dividers"],
  ["--destructive", "#d4183d", "Warnings, and actions such as leaving or deleting"],
];

/** Fusion's glass. Setting one also replaces the solid colour Reduce transparency would use for it. */
export const THEME_SURFACES: [name: string, description: string][] = [
  ["--fusion-panel", "Glass sidebars and headers"],
  ["--fusion-raised", "The dock and the call bar"],
  ["--fusion-overlay", "Menus, dialogs and tooltips"],
  ["--fusion-input", "Search, the message box and conversations"],
  ["--fusion-edge", "The edges of glass"],
  ["--fusion-hover", "Hovered and current items in the dock"],
  ["--fusion-aurora", "The glow behind everything: any background image, or none for a plain canvas"],
];

/** Every colour resolveThemeVariables gives a value, as solid `#rrggbb`. */
export const THEME_VARIABLES = [
  "--background",
  "--foreground",
  "--muted-foreground",
  "--primary",
  "--button-text",
  "--secondary",
  "--muted",
  "--accent",
  "--border",
  "--destructive",
  "--fusion-panel",
  "--fusion-raised",
  "--fusion-overlay",
  "--fusion-input",
  "--fusion-edge",
  "--fusion-hover",
  "--fusion-highlight",
] as const;
export type IThemeVariable = (typeof THEME_VARIABLES)[number];

/** One glow of the aurora behind everything. */
export interface IThemeGlow {
  color: string;
  /** 0-1 */
  opacity: number;
}

export interface IResolvedTheme {
  colors: Record<IThemeVariable, string>;
  /** in the order the web places them, from the top left round; empty for a plain canvas */
  glows: IThemeGlow[];
  /** whether the background is light, for status bars and the like */
  light: boolean;
}

const FUSION_DESTRUCTIVE = "#d4183d";

/**
 * Fusion's surfaces with Reduce transparency (styles/fusion-glass.css): tuned
 * by hand rather than derived, so they are kept while the base colours are
 * Fusion's own.
 */
const FUSION_SOLID_SURFACES: Record<string, string> = {
  "--fusion-panel": "#111c2d",
  "--fusion-raised": "#18253a",
  "--fusion-overlay": "#111c2d",
  "--fusion-input": "#0c1626",
  "--fusion-hover": "#243e51",
  "--fusion-edge": "#35485f",
  "--fusion-highlight": "#304156",
};

/** Fusion's own glows: the first two at 18%, the last at 14% (styles/fusion-glass.css). */
const FUSION_GLOWS: IThemeGlow[] = [
  { color: "#1989b2", opacity: 0.18 },
  { color: "#764fd7", opacity: 0.18 },
  { color: "#1f74b7", opacity: 0.14 },
];

const BASE_VARIABLES: IThemeVariable[] = [
  "--background",
  "--foreground",
  "--muted-foreground",
  "--primary",
  "--button-text",
  "--secondary",
  "--muted",
  "--accent",
  "--border",
  "--destructive",
];

type Rgba = [r: number, g: number, b: number, a: number];

const NAMED_COLORS: Record<string, Rgba> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Split on a separator outside any brackets. */
function splitTopLevel(source: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === separator && depth === 0) {
      parts.push(source.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(source.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** The function's name and its arguments, when the whole value is one call: `rgb(1 2 3)`. */
function functionCall(value: string): [name: string, args: string] | null {
  const match = /^([a-z-]+)\(([\s\S]*)\)$/i.exec(value.trim());
  return match ? [match[1].toLowerCase(), match[2]] : null;
}

/** `50%` as 0.5, or a plain number scaled by `scale` (255 for an rgb channel). */
function parseChannel(token: string, scale: number): number | null {
  const percent = /^(-?[\d.]+)%$/.exec(token);
  if (percent) return (Number(percent[1]) / 100) * scale;
  const number = Number(token);
  return Number.isFinite(number) ? number : null;
}

function parseAlpha(token: string | undefined): number | null {
  if (token === undefined) return 1;
  const value = parseChannel(token, 1);
  return value === null ? null : clamp(value, 0, 1);
}

/** The arguments of rgb()/hsl() in either syntax: `1, 2, 3, 0.5` or `1 2 3 / 50%`. */
function channelArgs(args: string): [string[], string | undefined] {
  if (args.includes(",")) {
    const parts = args.split(",").map((part) => part.trim());
    return [parts.slice(0, 3), parts[3]];
  }
  const [channels, alpha] = args.split("/").map((part) => part.trim());
  return [channels.split(/\s+/), alpha];
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const h = (((hue % 360) + 360) % 360) / 360;
  const s = clamp(saturation, 0, 1);
  const l = clamp(lightness, 0, 1);
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255];
}

/**
 * `color-mix(in srgb, a 30%, b)`, as the browser mixes: with premultiplied
 * alpha, and percentages that add up to less than 100% fading the result.
 */
function mixColors(args: string, lookup: (name: string) => string | undefined, seen: Set<string>): Rgba | null {
  const [space, ...colors] = splitTopLevel(args, ",");
  if (!/^in\s+srgb$/i.test(space ?? "") || colors.length !== 2) return null;
  const parsed = colors.map((entry) => {
    const match = /^([\s\S]*?)(?:\s+(-?[\d.]+)%)?$/.exec(entry.trim());
    const color = match ? parseColorValue(match[1], lookup, seen) : null;
    return { color, weight: match?.[2] !== undefined ? Number(match[2]) / 100 : null };
  });
  if (!parsed[0].color || !parsed[1].color) return null;
  let [w1, w2] = [parsed[0].weight, parsed[1].weight];
  if (w1 === null && w2 === null) [w1, w2] = [0.5, 0.5];
  else if (w1 === null) w1 = 1 - w2!;
  else if (w2 === null) w2 = 1 - w1;
  const total = w1 + w2!;
  if (total <= 0) return null;
  const scale = Math.min(1, total);
  const [p1, p2] = [w1 / total, w2! / total];
  const [a, b] = [parsed[0].color, parsed[1].color];
  const alpha = a[3] * p1 + b[3] * p2;
  if (alpha === 0) return [0, 0, 0, 0];
  const channel = (index: number) => (a[index] * a[3] * p1 + b[index] * b[3] * p2) / alpha;
  return [channel(0), channel(1), channel(2), alpha * scale];
}

/** A colour as written in CSS, with `var()` looked up; null for anything this doesn't understand. */
function parseColorValue(raw: string, lookup: (name: string) => string | undefined, seen: Set<string>): Rgba | null {
  const value = raw.trim().replace(/\s*!important$/i, "");
  const lower = value.toLowerCase();
  if (NAMED_COLORS[lower]) return [...NAMED_COLORS[lower]];

  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join("");
    const channels = digits.match(/../g)!.map((pair) => parseInt(pair, 16));
    return [channels[0], channels[1], channels[2], channels.length === 4 ? channels[3] / 255 : 1];
  }

  const call = functionCall(value);
  if (!call) return null;
  const [name, args] = call;

  if (name === "var") {
    const [variable, fallback] = splitTopLevel(args, ",");
    const target = variable?.trim();
    if (!target || seen.has(target)) return fallback ? parseColorValue(fallback, lookup, seen) : null;
    const found = lookup(target);
    const resolved = found !== undefined ? parseColorValue(found, lookup, new Set([...seen, target])) : null;
    return resolved ?? (fallback ? parseColorValue(fallback, lookup, seen) : null);
  }

  if (name === "rgb" || name === "rgba") {
    const [channels, alphaToken] = channelArgs(args);
    if (channels.length !== 3) return null;
    const rgb = channels.map((channel) => parseChannel(channel, 255));
    const alpha = parseAlpha(alphaToken);
    if (rgb.some((channel) => channel === null) || alpha === null) return null;
    return [clamp(rgb[0]!, 0, 255), clamp(rgb[1]!, 0, 255), clamp(rgb[2]!, 0, 255), alpha];
  }

  if (name === "hsl" || name === "hsla") {
    const [channels, alphaToken] = channelArgs(args);
    if (channels.length !== 3) return null;
    const hue = Number(channels[0].replace(/deg$/i, ""));
    const saturation = parseChannel(channels[1], 1);
    const lightness = parseChannel(channels[2], 1);
    const alpha = parseAlpha(alphaToken);
    if (!Number.isFinite(hue) || saturation === null || lightness === null || alpha === null) return null;
    return [...hslToRgb(hue, saturation, lightness), alpha];
  }

  if (name === "color-mix") return mixColors(args, lookup, seen);
  return null;
}

/** A colour laid over a solid one, as it shows on screen. */
function flatten(color: Rgba, under: Rgba): Rgba {
  const alpha = color[3];
  return [
    color[0] * alpha + under[0] * (1 - alpha),
    color[1] * alpha + under[1] * (1 - alpha),
    color[2] * alpha + under[2] * (1 - alpha),
    1,
  ];
}

function toHex(color: Rgba): string {
  return `#${color
    .slice(0, 3)
    .map((channel) =>
      Math.round(clamp(channel, 0, 255))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Two solid colours mixed, `weight` of the first: `color-mix(in srgb, a weight, b)`. */
function mixHex(a: string, b: string, weight: number): string {
  const [x, y] = [parseColorValue(a, () => undefined, new Set())!, parseColorValue(b, () => undefined, new Set())!];
  return toHex([0, 1, 2].map((index) => x[index] * weight + y[index] * (1 - weight)).concat(1) as Rgba);
}

/** Whether a colour reads as light, as the web measures --background to pick its light adjustments. */
export function isLightColor(color: string): boolean {
  const parsed = parseColorValue(color, () => undefined, new Set());
  if (!parsed) return false;
  const [r, g, b] = parsed.slice(0, 3).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 0.42;
}

/**
 * The custom properties a person's colour CSS sets on the whole page: the
 * declarations in its top-level `:root` and `html` rules, later ones winning.
 * Rules for anything narrower recolour parts of the web interface, which a
 * client drawing its own has no equivalent for.
 */
export function colorCssVariables(css: string | null | undefined): Record<string, string> {
  const variables: Record<string, string> = {};
  if (!css) return variables;
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let selectorStart = 0;
  let bodyStart = -1;
  let selector = "";
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      if (depth === 0) {
        selector = source.slice(selectorStart, index).trim();
        bodyStart = index + 1;
      }
      depth++;
    } else if (char === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && bodyStart >= 0) {
        const page = selector.split(",").every((part) => /^(:root|html)$/i.test(part.trim()));
        if (page) {
          for (const declaration of splitTopLevel(source.slice(bodyStart, index), ";")) {
            const colon = declaration.indexOf(":");
            if (colon < 0) continue;
            const name = declaration.slice(0, colon).trim();
            const value = declaration
              .slice(colon + 1)
              .trim()
              .replace(/\s*!important$/i, "");
            if (/^--[\w-]+$/.test(name) && value) variables[name] = value;
          }
        }
        bodyStart = -1;
        selectorStart = index + 1;
      }
    } else if (char === ";" && depth === 0) {
      // a top-level statement such as @import, which has no body
      selectorStart = index + 1;
    }
  }
  return variables;
}

/** The glows in an aurora written as CSS: every colour stop that shows, in order. */
function auroraGlows(value: string, lookup: (name: string) => string | undefined): IThemeGlow[] {
  if (/^none$/i.test(value.trim())) return [];
  const glows: IThemeGlow[] = [];
  const visit = (source: string) => {
    for (const part of splitTopLevel(source, ",")) {
      // a stop can trail a position: `#1989b230 48%`
      const candidate = part.replace(/\s+-?[\d.]+%$/, "");
      const call = functionCall(candidate);
      if (call && /gradient$/.test(call[0])) {
        visit(call[1]);
        continue;
      }
      const color = parseColorValue(candidate, lookup, new Set());
      if (color && color[3] > 0) glows.push({ color: toHex(color), opacity: color[3] });
    }
  };
  visit(value);
  return glows;
}

/**
 * A theme and a person's colour CSS as solid colours, for clients that draw
 * their own interface rather than apply the CSS:
 *
 * 1. Fusion's own colours, and its hand-tuned solid surfaces.
 * 2. The theme's base colours. Once any base colour differs from Fusion's,
 *    the surfaces follow from them as Reduce transparency derives them on the
 *    web (lib/colorThemes.ts in the frontend).
 * 3. The colour CSS's `:root` variables, over both, with `var()` and
 *    `color-mix()` worked out. A surface it sets wins over the derived one.
 *    Translucent colours are laid over the background, since every surface
 *    is solid.
 * 4. The aurora: the colour CSS's `--fusion-aurora` stops, or the theme's glows.
 */
export function resolveThemeVariables(themeId: string | undefined, colorCss?: string | null): IResolvedTheme {
  const theme = findColorTheme(themeId);
  const written = colorCssVariables(colorCss);
  const resolved: Partial<Record<IThemeVariable, string>> = {};
  const defaults: Record<string, string> = { ...theme.colors, "--destructive": FUSION_DESTRUCTIVE };
  // what var() finds: anything the CSS wrote, then what is worked out so far
  const lookup = (name: string) => written[name] ?? resolved[name as IThemeVariable] ?? defaults[name];
  const read = (name: string): Rgba | null =>
    written[name] !== undefined ? parseColorValue(written[name], lookup, new Set([name])) : null;

  // the background first, over black, so everything else can be laid over it
  const background = flatten(
    read("--background") ?? parseColorValue(defaults["--background"], lookup, new Set())!,
    [0, 0, 0, 1],
  );
  resolved["--background"] = toHex(background);
  for (const name of BASE_VARIABLES) {
    if (name === "--background") continue;
    const color = read(name) ?? parseColorValue(defaults[name], lookup, new Set())!;
    resolved[name] = toHex(flatten(color, background));
  }

  const fusion: Record<string, string> = { ...FUSION_THEME.colors, "--destructive": FUSION_DESTRUCTIVE };
  const ownColours = BASE_VARIABLES.every((name) => resolved[name] === fusion[name]);
  const base = resolved as Record<IThemeVariable, string>;
  const derived: Record<string, string> = ownColours
    ? FUSION_SOLID_SURFACES
    : {
        "--fusion-panel": base["--secondary"],
        "--fusion-raised": mixHex(base["--secondary"], base["--accent"], 0.5),
        "--fusion-overlay": base["--secondary"],
        "--fusion-input": mixHex(base["--background"], base["--secondary"], 0.5),
        "--fusion-hover": mixHex(base["--accent"], base["--primary"], 0.85),
        "--fusion-edge": base["--border"],
        "--fusion-highlight": mixHex(base["--accent"], base["--border"], 0.5),
      };
  for (const [name, fallback] of Object.entries(derived)) {
    const color = read(name);
    resolved[name as IThemeVariable] = color ? toHex(flatten(color, background)) : fallback;
  }

  const glows =
    written["--fusion-aurora"] !== undefined
      ? auroraGlows(written["--fusion-aurora"], lookup)
      : theme === FUSION_THEME
        ? FUSION_GLOWS.map((glow) => ({ ...glow }))
        : theme.glows.map((color) => ({ color, opacity: theme.glowStrength / 100 }));

  return {
    colors: resolved as Record<IThemeVariable, string>,
    glows,
    light: isLightColor(resolved["--background"]!),
  };
}
