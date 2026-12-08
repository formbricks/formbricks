import { Config } from "@/lib/common/config";

export type TFormbricksSurveys = NonNullable<typeof globalThis.window.formbricksSurveys>;

/**
 * Content hash of the survey renderer this SDK was built against, inlined by the production build (see
 * `vite.config.ts`). `/js/*` is served with a 30-day `s-maxage` (`apps/web/next.config.mjs`), so without
 * a token that moves with the renderer a new SDK could be handed a month-old cached renderer, which
 * silently drops anything newer — creative attribution, for one. Absent in dev builds and tests.
 */
declare const __FB_SURVEY_RENDERER_HASH__: string;

/**
 * The renderer URL, the same for the first load and the prefetch so the load reuses the prefetched file.
 * A load after a failed one appends `retryQuery` (`widget.ts`).
 */
export const getSurveysScriptUrl = (appUrl: string): string => {
  const version = typeof __FB_SURVEY_RENDERER_HASH__ === "string" ? __FB_SURVEY_RENDERER_HASH__ : "dev";
  return `${appUrl}/js/surveys.umd.cjs?v=${version}`;
};

// The UMD wrapper publishes an empty global before evaluating the renderer bundle.
export const getReadySurveysRenderer = (): TFormbricksSurveys | undefined => {
  const renderer = globalThis.window.formbricksSurveys;
  return typeof renderer?.renderSurvey === "function" ? renderer : undefined;
};

let isPrefetched = false;
// Off until setup turns it on, so nothing prefetches before setup has read the host's `prefetch` option.
let isPrefetchAllowed = false;

/**
 * Warms the browser cache with the surveys bundle so a triggered survey renders without a cold fetch.
 *
 * `prefetch`, not `preload`: preload claims the page needs the file now, so Chrome fetches it at high
 * priority and warns when it goes unused. Most page views never trigger a survey, so we were outbidding
 * the host page's own critical resources for a ~260 KB bundle we usually never run. The later <script>
 * reuses this fetch out of the plain HTTP cache — `/js/*` is served `public, max-age=3600` — so no `as`
 * is needed; Chrome ignores it on prefetch. Safari ignores prefetch itself, and fetches on trigger.
 */
export const prefetchSurveysScript = (appUrl: string): void => {
  // Don't prefetch if already loaded or already prefetching
  if (getReadySurveysRenderer()) return;
  if (isPrefetched) return;

  isPrefetched = true;
  const link = document.createElement("link");
  link.rel = "prefetch";
  link.href = getSurveysScriptUrl(appUrl);
  document.head.appendChild(link);
};

/** Setup records the host's `prefetch` option here; `false` keeps every later prefetch off as well. */
export const setSurveysScriptPrefetchAllowed = (allowed: boolean): void => {
  isPrefetchAllowed = allowed;
};

/**
 * Prefetches the surveys bundle only once a survey can show to this visitor (ENG-3776). With no
 * eligible survey the bundle is never run, so prefetching it costs every visitor a download for
 * nothing. Called after setup, after identify and attribute updates, after logout and after a
 * workspace refresh, so a survey that becomes eligible later still gets a warm cache before its
 * trigger fires. Any eligible survey counts, whatever page its trigger watches: in a single-page
 * app the visitor reaches that page without a new setup.
 */
export const prefetchSurveysScriptIfEligible = (): void => {
  if (!isPrefetchAllowed) return;

  const { appUrl, filteredSurveys } = Config.getInstance().get();
  if (filteredSurveys.length === 0) return;

  prefetchSurveysScript(appUrl);
};
