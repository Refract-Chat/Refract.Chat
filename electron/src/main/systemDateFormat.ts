import { execFile } from "child_process";

/**
 * How this computer writes dates and times: its regional format, which is not
 * always the language the app's page runs in. Chromium formats dates by its
 * interface language, so a computer in English (United States) set to
 * Australian formats would otherwise show month/day/year. The page applies this
 * to its own date formatting (frontend/src/lib/systemDateFormat.ts).
 */
export interface SystemDateFormat {
  /** a BCP 47 tag, such as en-AU */
  locale: string;
  /** set when the person chose a 12 or 24 hour clock against their region's habit; null follows the locale */
  hourCycle: "h12" | "h23" | null;
}

/** a locale the formatter accepts, in its canonical spelling; null for anything else */
export function formatLocale(tag: string | null | undefined): string | null {
  if (!tag) return null;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([tag])[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * The clock a Windows time pattern asks for: "H" is the 24 hour clock, "h" the
 * 12 hour one. Text in single quotes is literal.
 */
export function windowsHourCycle(pattern: string): SystemDateFormat["hourCycle"] {
  const letters = pattern.replace(/'[^']*'/g, "");
  if (letters.includes("H")) return "h23";
  if (letters.includes("h")) return "h12";
  return null;
}

/** one string value out of what `reg query <key> /v <name>` prints */
export function registryValue(output: string, name: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s+(\S+)\s+REG_SZ\s+(.*)$/.exec(line);
    if (match && match[1].toLowerCase() === name.toLowerCase()) return match[2].trim();
  }
  return null;
}

/**
 * The locale Linux formats times by: LC_ALL, then LC_TIME, as "en_AU.UTF-8".
 * LANG is left to Chromium, which already reads it. Null when neither names a
 * place (unset, or "C" and "POSIX").
 */
export function posixTimeLocale(env: Record<string, string | undefined>): string | null {
  const value = env.LC_ALL || env.LC_TIME;
  if (!value) return null;
  return formatLocale(value.split(/[.@]/)[0].replace(/_/g, "-"));
}

const WINDOWS_FORMATS_KEY = "HKCU\\Control Panel\\International";

/** the short time pattern from Windows' regional settings; null when it cannot be read */
function windowsShortTime(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "reg",
      ["query", WINDOWS_FORMATS_KEY, "/v", "sShortTime"],
      { windowsHide: true, timeout: 3000 },
      (error, stdout) => resolve(error ? null : registryValue(String(stdout), "sShortTime")),
    );
  });
}

export interface SystemDateFormatSource {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** Electron's app.getSystemLocale(), which needs the app to be ready */
  systemLocale: () => string;
  /** a boolean from macOS' user defaults (systemPreferences.getUserDefault) */
  macDefault: (key: string) => boolean;
  /** replaced in tests */
  shortTime?: () => Promise<string | null>;
}

/** Null where the system does not say; the page then formats as the browser would. */
export async function readSystemDateFormat(source: SystemDateFormatSource): Promise<SystemDateFormat | null> {
  try {
    const locale =
      (source.platform === "linux" ? posixTimeLocale(source.env) : null) ?? formatLocale(source.systemLocale());
    if (!locale) return null;
    let hourCycle: SystemDateFormat["hourCycle"] = null;
    if (source.platform === "win32") {
      const pattern = await (source.shortTime ?? windowsShortTime)();
      if (pattern) hourCycle = windowsHourCycle(pattern);
    } else if (source.platform === "darwin") {
      // Date & Time's "24-hour time", kept only when it differs from the region's own clock
      if (source.macDefault("AppleICUForce24HourTime")) hourCycle = "h23";
      else if (source.macDefault("AppleICUForce12HourTime")) hourCycle = "h12";
    }
    return { locale, hourCycle };
  } catch {
    return null;
  }
}

/** The window's preload is handed the format as one argument, so the page has it before its first render. */
export function dateFormatArgument(prefix: string, format: SystemDateFormat | null): string[] {
  return format ? [`${prefix}${format.locale}${format.hourCycle ? `;${format.hourCycle}` : ""}`] : [];
}
