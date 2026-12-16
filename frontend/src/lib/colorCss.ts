/**
 * A person's own colour CSS (Settings → Appearance), applied to their own
 * clients only.
 *
 * The browser parses it, then everything that is not a colour is taken out:
 * declarations of other properties, and at-rules other than conditions such as
 * `@media`. That keeps it to recolouring Fusion rather than rearranging it, so
 * a mistake cannot hide the controls needed to undo it. It is not a security
 * boundary; the CSS never reaches anyone else.
 *
 * The stylesheet is adopted after every other one and is not in a cascade
 * layer, so it overrides the palette (in the `palette` layer) whatever its
 * selectors. Other app rules follow the usual cascade.
 */

/** Properties that only colour things. Shorthands such as `background` keep just these parts. */
const COLOR_PROPERTIES = new Set([
  "color",
  "background-color",
  "background-image",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-block-start-color",
  "border-block-end-color",
  "border-inline-start-color",
  "border-inline-end-color",
  "outline-color",
  "text-decoration-color",
  "text-emphasis-color",
  "column-rule-color",
  "caret-color",
  "accent-color",
  "fill",
  "stroke",
  "stop-color",
  "flood-color",
  "lighting-color",
  "box-shadow",
  "text-shadow",
  "-webkit-text-fill-color",
  "-webkit-text-stroke-color",
  "scrollbar-color",
  "color-scheme",
]);

/** Custom properties are how the palette is written, so any of them may be set. */
function isColorProperty(name: string): boolean {
  return name.startsWith("--") || COLOR_PROPERTIES.has(name);
}

export interface IColorCssResult {
  /** what was left out, as written (`display`, `@keyframes`), for the editor to name */
  dropped: string[];
}

function isNestedDeclarations(rule: CSSRule): rule is CSSNestedDeclarations {
  return typeof CSSNestedDeclarations !== "undefined" && rule instanceof CSSNestedDeclarations;
}

function keepColors(style: CSSStyleDeclaration, dropped: Set<string>) {
  for (let index = style.length - 1; index >= 0; index--) {
    const name = style[index];
    if (isColorProperty(name)) continue;
    style.removeProperty(name);
    dropped.add(name);
  }
}

function prune(owner: CSSStyleSheet | CSSGroupingRule, dropped: Set<string>) {
  for (let index = owner.cssRules.length - 1; index >= 0; index--) {
    const rule = owner.cssRules[index];
    if (rule instanceof CSSStyleRule || isNestedDeclarations(rule)) {
      keepColors(rule.style, dropped);
      // a style rule holds nested rules where the browser supports CSS nesting
      if (rule instanceof CSSStyleRule && rule.cssRules) prune(rule, dropped);
    } else if (rule instanceof CSSGroupingRule) {
      prune(rule, dropped);
    } else {
      owner.deleteRule(index);
      const atRule = /^@[\w-]+/.exec(rule.cssText)?.[0];
      if (atRule) dropped.add(atRule);
    }
  }
}

/**
 * Fill a stylesheet with the colour parts of some CSS. Only what was written
 * by name is reported: the other parts of a shorthand such as `border` are
 * left out without comment.
 */
function loadColorCss(sheet: CSSStyleSheet, source: string): IColorCssResult {
  sheet.replaceSync(source);
  const dropped = new Set<string>();
  prune(sheet, dropped);
  // replaceSync ignores @import outright
  if (/@import\b/i.test(source)) dropped.add("@import");
  const written = (name: string) => name.startsWith("@") || new RegExp(`(^|[\\s{;])${name}\\s*:`, "i").test(source);
  return { dropped: [...dropped].filter(written).sort() };
}

const supported = typeof CSSStyleSheet !== "undefined" && "replaceSync" in CSSStyleSheet.prototype;

/** What applying this CSS would leave out, without applying it. */
export function checkColorCss(source: string): IColorCssResult {
  if (!supported) return { dropped: [] };
  return loadColorCss(new CSSStyleSheet(), source);
}

let applied: CSSStyleSheet | null = null;

/** Apply a person's colour CSS to this document, replacing what was applied before. */
export function applyColorCss(source: string): IColorCssResult {
  if (!supported) return { dropped: [] };
  applied ??= new CSSStyleSheet();
  const result = loadColorCss(applied, source);
  // kept last, so it follows any sheet adopted since
  const others = document.adoptedStyleSheets.filter((sheet) => sheet !== applied);
  document.adoptedStyleSheets = source.trim() ? [...others, applied] : others;
  return result;
}

/**
 * Whether the background now in use is light or dark, so the light-mode
 * adjustments in theme.css follow a person's own palette. Any colour syntax
 * the browser understands is measured, by letting it convert to sRGB.
 */
export function backgroundMode(): "light" | "dark" {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;color:color-mix(in srgb, var(--background) 100%, black)";
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  const channels =
    /color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)/.exec(color)?.slice(1).map(Number) ??
    /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/
      .exec(color)
      ?.slice(1)
      .map((channel) => Number(channel) / 255);
  if (!channels || channels.some((channel) => !Number.isFinite(channel))) return "dark";
  const [r, g, b] = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 0.42 ? "light" : "dark";
}
