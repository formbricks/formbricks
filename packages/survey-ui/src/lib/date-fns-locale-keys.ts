/**
 * The date-fns locales the date question can render in besides English, named as `date-fns/locale`
 * exports them. Only `enUS` is bundled; each of these is built into its own file under
 * `/js/date-fns-locales/<key>.js` and loaded on demand (see `packages/surveys/vite.config.mts`).
 *
 * Kept free of imports so the surveys build config can read it.
 */
export const ON_DEMAND_DATE_FNS_LOCALE_KEYS = [
  "ar",
  "de",
  "es",
  "fr",
  "hi",
  "it",
  "ja",
  "nl",
  "pt",
  "ptBR",
  "ro",
  "ru",
  "uz",
  "zhCN",
  "zhTW",
] as const;

export type TOnDemandDateFnsLocaleKey = (typeof ON_DEMAND_DATE_FNS_LOCALE_KEYS)[number];

export type TDateFnsLocaleKey = "enUS" | TOnDemandDateFnsLocaleKey;
