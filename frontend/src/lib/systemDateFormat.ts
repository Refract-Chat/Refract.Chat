import type { SystemDateFormat } from "../electron";

/**
 * Dates and times in the system's regional format.
 *
 * Every date in the app is formatted with the default locale
 * (`toLocaleString(undefined, …)`, `new Intl.DateTimeFormat(undefined, …)`),
 * which in a browser is the right one. In the desktop app it is Chromium's
 * interface language instead: a computer in English (United States) with
 * Australian formats would show month/day/year and ignore a 24 hour clock.
 * There is no way to change a page's default locale, so the desktop app says
 * what the system uses (`electronAPI.dateFormat`) and this makes it the default
 * for date formatting, here once rather than at each of those calls. A call
 * that names a locale keeps it, and one that asks for `hour12` or `hourCycle`
 * keeps that too. Numbers and sorting are left as they were.
 *
 * Imported first by index.tsx, so it is in place before any module builds a
 * formatter as it loads.
 */

/** the locale to format with: the system's, carrying its clock when the person set one; null to leave things be */
export function systemLocaleTag(format: SystemDateFormat | null | undefined): string | null {
  if (!format?.locale) return null;
  try {
    const hourCycle = format.hourCycle === "h12" || format.hourCycle === "h23" ? format.hourCycle : undefined;
    return new Intl.Locale(format.locale, hourCycle ? { hourCycle } : {}).toString();
  } catch {
    return null;
  }
}

const DATE_METHODS = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const;

/** Make the system's format the default for dates; returns a function that puts the browser's own back. */
export function applySystemDateFormat(format: SystemDateFormat | null | undefined): () => void {
  const tag = systemLocaleTag(format);
  if (!tag) return () => {};
  type Locales = Intl.LocalesArgument;
  const orSystem = (locales: Locales): Locales =>
    locales === undefined || (Array.isArray(locales) && locales.length === 0) ? tag : locales;

  const NativeFormat = Intl.DateTimeFormat;
  // a proxy rather than a subclass: the constructor is also called without `new`
  Intl.DateTimeFormat = new Proxy(NativeFormat, {
    construct: (target, [locales, options], newTarget) =>
      Reflect.construct(target, [orSystem(locales), options], newTarget),
    apply: (target, _self, [locales, options]) => target(orSystem(locales), options),
  });

  const natives = DATE_METHODS.map((name) => [name, Date.prototype[name]] as const);
  for (const [name, native] of natives) {
    Date.prototype[name] = function (this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions) {
      return native.call(this, orSystem(locales) as Intl.LocalesArgument, options);
    };
  }

  return () => {
    Intl.DateTimeFormat = NativeFormat;
    for (const [name, native] of natives) Date.prototype[name] = native;
  };
}

const systemFormat = typeof window === "undefined" ? null : window.electronAPI?.dateFormat;

/**
 * The `lang` for every date and time input. The browser draws those itself, in
 * its own language; the desktop app has them follow `lang` instead (main.ts).
 */
export const dateInputLang = systemLocaleTag(systemFormat) ?? undefined;

applySystemDateFormat(systemFormat);
