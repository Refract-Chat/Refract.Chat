import type { CSSProperties } from "react";
import { compileProfileCss, type IClientPreferences } from "@refract-chat/sdk";

/** A disable at any scope wins; server exclusions do not affect private chats. */
export function profileStylesEnabled(
  preferences: Pick<
    IClientPreferences,
    "showProfileStyles" | "disabledProfileStylesForUsers" | "disabledProfileStylesForServers"
  >,
  userId: number,
  serverId?: number | null,
): boolean {
  return (
    preferences.showProfileStyles !== false &&
    !preferences.disabledProfileStylesForUsers?.includes(userId) &&
    (serverId == null || !preferences.disabledProfileStylesForServers?.includes(serverId))
  );
}

/**
 * Scope keys name the element a profile's CSS applies to. A user's saved CSS
 * always compiles to the same key, so every place their profile is open
 * shares one result; the settings preview gets its own, so a draft never
 * restyles the saved profile showing elsewhere on the page.
 */
export function profileScopeKey(userId: number, variant?: "preview"): string {
  return variant ? `${variant}-${userId}` : `u${userId}`;
}

const compiled = new Map<string, string | null>();
const MAX_CACHED = 64;

/**
 * A profile's CSS, checked and scoped by the SDK, ready for a <style> element.
 *
 * Lenient, unlike saving: CSS stored by an older version, or under rules that
 * have since tightened, loses only the parts that no longer pass rather than
 * all of it. The security checks are the same either way.
 */
export function compileProfileStyles(source: string | null, scope: string, allowAnimations: boolean): string | null {
  if (!source) return null;
  const key = JSON.stringify([scope, allowAnimations, source]);
  if (compiled.has(key)) return compiled.get(key)!;

  const { css } = compileProfileCss(source, { scope, allowAnimations, lenient: true });
  if (compiled.size >= MAX_CACHED) compiled.delete(compiled.keys().next().value!);
  compiled.set(key, css);
  return css;
}

/** characters encodeURIComponent leaves alone that could matter inside url() */
const URL_ESCAPES: Record<string, string> = { "'": "%27", "(": "%28", ")": "%29" };

/** a url() that nothing in the address can break out of */
export function cssUrl(url: string): string {
  return `url("${url.replace(/["'\\()\s]/g, (character) => URL_ESCAPES[character] ?? encodeURIComponent(character))}")`;
}

/** relative luminance of a #rrggbb colour, 0 (black) to 1 (white) */
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** whether text on these colours reads better light or dark; null with no colours */
export function textToneFor(colors: (string | null | undefined)[]): "light" | "dark" | null {
  const valid = colors.filter((color): color is string => !!color && /^#[0-9a-fA-F]{6}$/.test(color));
  if (valid.length === 0) return null;
  const average = valid.reduce((sum, color) => sum + luminance(color), 0) / valid.length;
  // the contrast crossover between white and near-black text
  return average > 0.18 ? "dark" : "light";
}

/**
 * The custom properties a profile's element carries: its pictures, as
 * resolved addresses, and colours. The default styles use them, and so can the
 * profile's own CSS - they are the only way it can show a picture.
 */
export function profileCssVariables(input: {
  iconUrl?: string | null;
  bannerUrl?: string | null;
  backgroundUrl?: string | null;
  primaryColor?: string | null;
  accentColor?: string | null;
}): CSSProperties {
  const variables: Record<string, string> = {};
  if (input.iconUrl) variables["--profile-avatar-image"] = cssUrl(input.iconUrl);
  if (input.bannerUrl) variables["--profile-banner-image"] = cssUrl(input.bannerUrl);
  if (input.backgroundUrl) variables["--profile-background-image"] = cssUrl(input.backgroundUrl);
  if (input.primaryColor) variables["--profile-primary"] = input.primaryColor;
  if (input.accentColor) variables["--profile-accent"] = input.accentColor;
  return variables as CSSProperties;
}
