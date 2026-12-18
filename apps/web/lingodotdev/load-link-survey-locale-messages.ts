import { createMemoisedLocaleLoader } from "./memoised-locale-loader";

/**
 * The link-survey subset of one locale's messages: only the keys the link-survey screens render
 * (ENG-3376). A link survey's language switch (`useAppLocale`) loads this instead of the whole web-app
 * locale that `loadLocaleMessages` returns, which dashboard pages keep using.
 *
 * The files are generated from `locales/` by `scripts/link-survey-locales.mjs`, which `pnpm dev`,
 * `pnpm build` and the unit tests' global setup run first; they are gitignored. The dynamic import
 * bundles each one as its own small chunk, fetched only when a respondent switches to that locale.
 *
 * Memoised per locale, so switching back and forth fetches each subset once. A failed load is dropped
 * so the next switch retries.
 */
export const loadLinkSurveyLocaleMessages = createMemoisedLocaleLoader(
  (locale) => import(`./link-survey-locales/${locale}.json`)
);
