import { CONTAINER_ID, LIVE_REGION_ID } from "@/lib/constants";
import type { TSurveyRenderer } from "@/types/global";

/**
 * The survey renderer (`/js/surveys.umd.cjs`), loaded on the first survey that shows: its script, the
 * prefetch, the CSP nonce and the live region. Moved from the old JS Core's `lib/survey/widget.ts`.
 */

const SURVEYS_LOAD_TIMEOUT_MS = 10_000;
const SURVEYS_POLL_INTERVAL_MS = 200;

/**
 * Content hash of the renderer this file was built against, inlined by the production build
 * (`vite.config.ts`). `/js/*` is cached at the CDN for 30 days, so without a token that moves with the
 * renderer, a new web shell could be handed a month-old renderer. Absent in dev builds and tests.
 */
declare const __FB_SURVEY_RENDERER_HASH__: string;

/**
 * Empty until a load fails on this page; then a query no cache has stored, which the next load appends.
 * Browser and CDN caches would otherwise hand a cut-off copy back on every retry (ENG-7387). The first
 * load keeps the URL the prefetch warmed.
 */
let retryQuery = "";
let loadPromise: Promise<TSurveyRenderer> | null = null;
let isPrefetched = false;

/** The renderer URL, the same for the first load and the prefetch so the load reuses the prefetched file. */
const getRendererUrl = (appUrl: string): string => {
  const version = typeof __FB_SURVEY_RENDERER_HASH__ === "string" ? __FB_SURVEY_RENDERER_HASH__ : "dev";
  return `${appUrl}/js/surveys.umd.cjs?v=${version}`;
};

// The UMD wrapper publishes an empty global before it evaluates the renderer.
const getReadyRenderer = (): TSurveyRenderer | undefined => {
  const renderer = window.formbricksSurveys;
  return typeof renderer?.renderSurvey === "function" ? renderer : undefined;
};

const waitForRendererGlobal = (): Promise<TSurveyRenderer> =>
  new Promise((resolve, reject) => {
    const startTime = Date.now();
    const check = (): void => {
      const renderer = getReadyRenderer();
      if (renderer) {
        if (window.__formbricksNonce) renderer.setNonce?.(window.__formbricksNonce);
        resolve(renderer);
        return;
      }
      if (Date.now() - startTime >= SURVEYS_LOAD_TIMEOUT_MS) {
        reject(new Error("the renderer did not become available within 10 s"));
        return;
      }
      setTimeout(check, SURVEYS_POLL_INTERVAL_MS);
    };
    check();
  });

/** Loads the renderer once per page; a failed load is tried again, under a new URL, on the next survey. */
export const loadRenderer = (appUrl: string): Promise<TSurveyRenderer> => {
  const renderer = getReadyRenderer();
  if (renderer) return Promise.resolve(renderer);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<TSurveyRenderer>((resolve, reject) => {
    const failLoad = (error: unknown): void => {
      loadPromise = null;
      retryQuery = `&retry=${Date.now().toString()}`;
      reject(error instanceof Error ? error : new Error("the renderer script failed to load"));
    };
    const script = document.createElement("script");
    script.src = getRendererUrl(appUrl) + retryQuery;
    script.async = true;
    script.onload = () => {
      waitForRendererGlobal().then(resolve).catch(failLoad);
    };
    script.onerror = failLoad;
    document.head.appendChild(script);
  });
  return loadPromise;
};

/**
 * Warms the browser cache with the renderer so a triggered survey shows without a cold fetch. `prefetch`,
 * not `preload`: most page views never show a survey, so it must not compete with the page's own critical
 * files. The later `<script>` reuses it from the HTTP cache. Safari ignores prefetch and fetches on show.
 */
export const prefetchRenderer = (appUrl: string): void => {
  if (getReadyRenderer() || isPrefetched) return;
  isPrefetched = true;
  const link = document.createElement("link");
  link.rel = "prefetch";
  link.href = getRendererUrl(appUrl);
  document.head.appendChild(link);
};

/** `formbricks.setNonce()`: kept for a renderer that loads later, and handed to one already loaded. */
export const setRendererNonce = (nonce: string | undefined): void => {
  window.__formbricksNonce = nonce;
  window.formbricksSurveys?.setNonce?.(nonce);
};

/**
 * The visually hidden status region a survey announces its opening into (a survey without an overlay
 * never takes focus, so this is the only signal assistive tech gets). Added at setup, not when a survey
 * opens: screen readers reliably announce only changes to a region that already existed. The renderer
 * writes the message (`packages/surveys/src/lib/live-region.ts`).
 */
export const addLiveRegion = (): void => {
  if (document.getElementById(LIVE_REGION_ID)) return;
  const liveRegion = document.createElement("div");
  liveRegion.id = LIVE_REGION_ID;
  liveRegion.setAttribute("role", "status");
  liveRegion.setAttribute("aria-live", "polite");
  liveRegion.setAttribute("aria-atomic", "true");
  liveRegion.style.cssText =
    "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0";
  document.body.appendChild(liveRegion);
};

/**
 * Takes the survey off the page. Dropping the container does not unmount it, so the renderer's custom CSS
 * is removed too; a renderer older than custom CSS has none to remove.
 */
export const removeSurveyFromPage = (): void => {
  document.getElementById(CONTAINER_ID)?.remove();
  window.formbricksSurveys?.removeCustomCss?.();
};

export const setRendererAppearance = (appearance: string): void => {
  window.formbricksSurveys?.setAppearance?.(appearance);
};
