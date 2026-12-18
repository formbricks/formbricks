import {
  type TDateFnsLocaleKey,
  getDateFnsLocaleKey,
  isDateFnsLocaleLoaded,
  isDateFnsLocaleSettled,
  registerDateFnsLocale,
} from "@formbricks/survey-ui";

/**
 * Where `loadDateFnsLocale` imports the date question's locales from — `{appUrl}/js/date-fns-locales`,
 * set once from the host app's `appUrl` before the first render (see `src/index.ts`).
 *
 * Absolute for the same reason as the translation bundles (see `i18n.config.ts`): the mobile SDKs render
 * in a WebView whose base URL is `about:blank`, where a root-relative path resolves to nothing. Empty
 * until set; the date question then renders in English.
 */
let dateFnsLocaleBaseUrl = "";

export const setDateFnsLocaleBaseUrl = (appUrl: string | undefined): void => {
  dateFnsLocaleBaseUrl = `${appUrl ?? ""}/js/date-fns-locales`;
};

/**
 * Cache-busts the locale files against the bundle that asks for them: `/js/*` is cached at the CDN for
 * 30 days, and the token is a hash of the date-fns version and the locale list, injected at build time
 * (see `vite.config.mts`), so the URL changes only when the built locales can.
 */
declare const __FB_DATE_FNS_LOCALES_HASH__: string;
const dateFnsLocalesVersion =
  typeof __FB_DATE_FNS_LOCALES_HASH__ === "string" ? __FB_DATE_FNS_LOCALES_HASH__ : "dev";

type TDateFnsLocale = NonNullable<Parameters<typeof registerDateFnsLocale>[1]>;
type TImportModule = (url: string) => Promise<{ default?: TDateFnsLocale }>;

// Each locale file is an ES module whose default export is the date-fns locale. date-fns locales hold
// functions, so they cannot travel as JSON like the translation bundles.
const importModule: TImportModule = (url) => import(/* @vite-ignore */ url);

/** In-flight imports, keyed by locale, so concurrent callers share one request. */
const pendingLoads = new Map<TDateFnsLocaleKey, Promise<void>>();

/**
 * How long the first paint waits for a locale before rendering English. The survey holds its first paint
 * on `loadLanguage`, so a request the server accepts but never finishes would otherwise keep every
 * survey in that language blank, date question or not.
 */
export const DATE_FNS_LOCALE_TIMEOUT_MS = 4000;

const importOrUndefined = async (
  importLocale: TImportModule,
  url: string
): Promise<TDateFnsLocale | undefined> => {
  try {
    return (await importLocale(url)).default;
  } catch {
    // Every way the import can fail lands here and is expected: a network error, a 404, a CORS or CSP
    // refusal (all a TypeError) or a file that does not parse (SyntaxError). None may stop the survey
    // from rendering, so all of them fall back to English rather than propagate.
    return undefined;
  }
};

/**
 * Ensure the date-fns locale for a survey language is in memory, importing it on the first ask.
 *
 * Resolves rather than rejects, and within `timeoutMs`: on a failed or stalled import the locale is
 * recorded as failed, and the date question renders in English, as it does for a language date-fns has
 * no locale for. A stalled import that completes later still registers its locale, and the date question
 * re-renders in it. A later call after a failure tries again.
 */
export const loadDateFnsLocale = async (
  code: string,
  importLocale: TImportModule = importModule,
  timeoutMs: number = DATE_FNS_LOCALE_TIMEOUT_MS
): Promise<void> => {
  if (isDateFnsLocaleLoaded(code)) return;
  if (!dateFnsLocaleBaseUrl) return;

  const key = getDateFnsLocaleKey(code);
  const pending = pendingLoads.get(key);
  if (pending) return pending;

  const imported = importOrUndefined(
    importLocale,
    `${dateFnsLocaleBaseUrl}/${key}.js?v=${dateFnsLocalesVersion}`
  );
  const load = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const locale = await Promise.race([imported, timedOut]);
    clearTimeout(timer);
    pendingLoads.delete(key);

    if (locale === "timeout") {
      // Late, not failed: the date question re-renders in the locale if it still arrives.
      void imported.then((lateLocale) => {
        if (lateLocale) registerDateFnsLocale(key, lateLocale);
      });
    }

    const loaded = locale === "timeout" ? undefined : locale;
    registerDateFnsLocale(key, loaded ?? null);
    if (!loaded) {
      // The survey still renders; this is the only trace of why its dates are in English.
      console.warn(`[formbricks] Could not load the date locale "${key}". Falling back to English.`);
    }
  })();

  pendingLoads.set(key, load);
  return load;
};

/** Whether the date question can render a survey language without waiting: loaded, or failed to load. */
export const hasDateFnsLocaleSettled = (code: string): boolean => isDateFnsLocaleSettled(code);
