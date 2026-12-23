import { type Locale } from "date-fns";
import { enUS } from "date-fns/locale/en-US";
import * as React from "react";
import { type TDateFnsLocaleKey } from "@/lib/date-fns-locale-keys";

/**
 * Maps a locale code to the date-fns locale that renders it, by its `date-fns/locale` export name.
 * Supports survey language codes (e.g., "en", "de", "ar", "zh-Hans") and common locale formats
 * (e.g., "en-US", "de-DE"). An unknown code maps to `enUS`.
 */
export function getDateFnsLocaleKey(localeCode?: string): TDateFnsLocaleKey {
  if (!localeCode) {
    return "enUS"; // Default to English (US)
  }

  const normalized = localeCode.toLowerCase();

  // Handle special cases for full locale codes first
  if (normalized.startsWith("pt-br")) {
    return "ptBR";
  }
  if (normalized.startsWith("pt-pt")) {
    return "pt";
  }
  if (normalized.startsWith("zh-hans") || normalized === "zh-cn") {
    return "zhCN";
  }
  if (normalized.startsWith("zh-hant") || normalized === "zh-tw" || normalized === "zh-hk") {
    return "zhTW";
  }

  // Extract base language code (e.g., "en-US" -> "en", "de-DE" -> "de")
  const baseCode = normalized.split("-")[0];

  // Map survey language codes to date-fns locales
  const localeMap: Record<string, TDateFnsLocaleKey> = {
    en: "enUS",
    de: "de",
    es: "es",
    fr: "fr",
    ja: "ja",
    nl: "nl",
    pt: "ptBR", // Default Portuguese to Brazilian
    ro: "ro",
    ar: "ar",
    it: "it",
    ru: "ru",
    uz: "uz",
    hi: "hi",
    zh: "zhCN", // Default Chinese to Simplified
  };

  return localeMap[baseCode] ?? "enUS";
}

/**
 * The date-fns locales in memory. Only `enUS` is bundled; the rest arrive through
 * `registerDateFnsLocale` once the host has loaded them (the survey runtime fetches the one a survey
 * needs, see `packages/surveys/src/lib/date-fns-locale-loader.ts`). `null` records a load that failed,
 * so the date question stops waiting for it and renders English.
 */
const dateFnsLocales = new Map<TDateFnsLocaleKey, Locale | null>([["enUS", enUS]]);
const listeners = new Set<() => void>();

/** Make a loaded locale available to the date question, or record with `null` that it could not load. */
export function registerDateFnsLocale(key: TDateFnsLocaleKey, locale: Locale | null): void {
  dateFnsLocales.set(key, locale);
  for (const listener of listeners) listener();
}

/** Whether the locale for a code is in memory. A failed load does not count, so it can be retried. */
export function isDateFnsLocaleLoaded(localeCode?: string): boolean {
  return Boolean(dateFnsLocales.get(getDateFnsLocaleKey(localeCode)));
}

/** Whether the locale for a code has loaded or failed to: either way the date question can render. */
export function isDateFnsLocaleSettled(localeCode?: string): boolean {
  return dateFnsLocales.has(getDateFnsLocaleKey(localeCode));
}

/** The date-fns locale for a code, or `enUS` while it is not loaded, failed to load, or is unknown. */
export function getDateFnsLocale(localeCode?: string): Locale {
  return dateFnsLocales.get(getDateFnsLocaleKey(localeCode)) ?? enUS;
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** How many mounted date questions listen for registrations. For tests. */
export const countDateFnsLocaleListeners = (): number => listeners.size;

/**
 * What the date question shows for a locale's registry entry: the locale once loaded, English once it
 * failed, and, while it is still on its way (a mid-survey language switch), the locale shown last
 * rather than a flash of English, the way the survey's labels keep their language until the new strings
 * land.
 */
export function pickShownDateFnsLocale(
  entry: Locale | null | undefined,
  lastShown: Locale | undefined
): Locale {
  if (entry === undefined) return lastShown ?? enUS;
  return entry ?? enUS;
}

/**
 * The locale a date question last rendered with a settled entry, shared by every date question so one
 * mounted while a language switch is in flight (switched on the welcome card, then Next) shows it too.
 */
let lastShownDateFnsLocale: Locale | undefined;

/** The date-fns locale for a code (see `pickShownDateFnsLocale`), re-rendering when it arrives. */
export function useDateFnsLocale(localeCode?: string): Locale | undefined {
  const key = localeCode ? getDateFnsLocaleKey(localeCode) : undefined;
  const getEntry = () => (key ? dateFnsLocales.get(key) : undefined);
  const entry = React.useSyncExternalStore(subscribe, getEntry, getEntry);
  const shown = pickShownDateFnsLocale(entry, lastShownDateFnsLocale);

  React.useEffect(() => {
    if (key && entry !== undefined) lastShownDateFnsLocale = shown;
  }, [key, entry, shown]);

  return key ? shown : undefined;
}
