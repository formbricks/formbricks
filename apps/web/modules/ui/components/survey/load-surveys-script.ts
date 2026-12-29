import { getClientCspNonce } from "@/lib/csp/client-nonce";
import { createTrustPolicy } from "@/lib/csp/trusted-types";

/**
 * How often the loader fetches the renderer bundle before giving up. A body cut mid-transfer, or a
 * partially cached copy, fails to parse; the second fetch bypasses the browser's and the CDN's cache
 * (ENG-3601, ENG-7387).
 */
const MAX_LOAD_ATTEMPTS = 2;

/**
 * The URL for a retry. `cache: "reload"` bypasses only the browser's cache, and `/js/*` is cached at
 * the CDN for up to 30 days, so a cut-off copy stored there would come back on every retry. A query no
 * cache has stored sends the retry to the origin (ENG-7387). The first attempt keeps the plain URL, so
 * a normal load still hits the CDN; only a failed load pays one origin request.
 */
const getRetryUrl = (scriptUrl: string): string =>
  `${scriptUrl}${scriptUrl.includes("?") ? "&" : "?"}retry=${Date.now()}`;

/** The bundle downloaded but never installed `renderSurvey`, on every attempt. */
export class SurveysRendererNotInstalledError extends Error {
  constructor() {
    super("The surveys package did not install its renderer");
    this.name = "SurveysRendererNotInstalledError";
  }
}

/**
 * Whether the survey renderer is installed on the page. Probes for the function the loader needs,
 * not for the global: the UMD wrapper publishes `window.formbricksSurveys = {}` before its factory
 * runs, so a bundle that throws partway leaves a truthy global with no renderer in it.
 */
export const isSurveysRendererReady = (): boolean =>
  typeof window.formbricksSurveys?.renderSurvey === "function";

/**
 * Fetches the survey renderer bundle and runs it as an inline script, which installs
 * `window.formbricksSurveys`. Resolves only once the renderer is installed.
 *
 * A script that fails to parse or throws does not throw out of `appendChild`: the browser reports
 * it on `window` and `appendChild` returns normally. So success is read from the page afterwards,
 * and a failed attempt's script is removed before the next one.
 */
export const loadSurveysScript = async (scriptUrl: string, init: RequestInit = {}): Promise<void> => {
  for (let attempt = 1; attempt <= MAX_LOAD_ATTEMPTS; attempt++) {
    const response = await (attempt === 1
      ? fetch(scriptUrl, init)
      : fetch(getRetryUrl(scriptUrl), { ...init, cache: init.cache ?? "reload" }));

    if (!response.ok) {
      throw new Error("Failed to load the surveys package");
    }

    const scriptContent = await response.text();
    const scriptElement = document.createElement("script");
    // The page's CSP runs an inline script only with its nonce ('strict-dynamic' trusts only scripts
    // loaded by URL).
    const nonce = getClientCspNonce();
    if (nonce) scriptElement.nonce = nonce;

    scriptElement.textContent = rendererPolicy.script(scriptContent);

    document.head.appendChild(scriptElement);

    if (isSurveysRendererReady()) {
      // The renderer's own <style> elements need the nonce too.
      window.formbricksSurveys.setNonce(nonce);
      return;
    }

    scriptElement.remove();
  }

  throw new SurveysRendererNotInstalledError();
};

/** Only ever vouches for the app's own renderer bundle, fetched just before. */
const rendererPolicy = createTrustPolicy("formbricks-surveys");

/** The download in flight, shared by every caller on the page until it settles. */
let pendingLoad: Promise<void> | null = null;

/**
 * Installs the survey renderer once per page, whichever caller asks first. Resolves right away when it
 * is installed already; a caller that arrives while a download runs gets that download, and resolves
 * with it, instead of being turned away. The brand kit editor remounts its preview when Light / Dark
 * swaps link for app, so a second survey mounts mid-download, and it stayed empty (ENG-7829). A failed
 * download is not kept, so the next caller tries again. A caller joining a running download gets it
 * whatever URL it passed: the page holds one renderer, and every caller asks for the app's own.
 */
export const loadSurveysScriptOnce = (scriptUrl: string, init: RequestInit = {}): Promise<void> => {
  if (isSurveysRendererReady()) return Promise.resolve();

  pendingLoad ??= loadSurveysScript(scriptUrl, init).finally(() => {
    pendingLoad = null;
  });
  return pendingLoad;
};
