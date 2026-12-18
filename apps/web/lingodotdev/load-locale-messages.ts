import { createMemoisedLocaleLoader } from "./memoised-locale-loader";

/**
 * The message catalogue for one locale, as a promise the `I18nProvider` reads with React's `use()`.
 *
 * Loaded by the provider itself rather than passed down from the root layout: a root-layout prop is
 * part of every full-tree RSC payload, so it would be re-sent on each `router.refresh()`. The dynamic
 * import is a content-hashed chunk instead, cached by the browser across loads and fetched once.
 *
 * Memoised per locale so every render reads the same promise — `use()` needs a stable one, and on the
 * server it spares each request a re-import. A failed load is dropped so the next render retries.
 */
export const loadLocaleMessages = createMemoisedLocaleLoader((locale) => import(`../locales/${locale}.json`));
