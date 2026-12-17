import type { TPopupDrawing } from "@/types/global";

/**
 * The Pop-up's drawing code (`src/popup-drawing`, ADR 0110): `renderPopup` with its stylesheet and focus
 * handling, and the image wait. Its own file, so the web shell every page loads carries none of it; it is
 * loaded once per page, when a Pop-up is about to show (during its delay, or on the press that opens it).
 */

/**
 * Content hash of the file this shell was built with, inlined by the build (`vite.config.ts`) and sent as
 * `?v=`, the survey renderer's pattern: a cache keyed by the URL serves a newer shell its own file (except
 * an old pod's answer cached during a rolling deploy, ADR 0110). The name itself
 * is fixed (`/js/sdk/web-popup.js`), so a shell from an earlier build, which the CDN may keep for 30 days,
 * still finds the file; the drawing contract only grows (`TPopupView`), so the newer file draws for it.
 * Absent in tests, which ask for `?v=dev`.
 */
declare const __FB_POPUP_DRAWING_HASH__: string;

/** How long the file may take; then the Pop-up is skipped, as the survey renderer's wait does. */
export const POPUP_DRAWING_LOAD_TIMEOUT_MS = 10_000;

/** Empty until a load fails on this page; then a query no cache has stored, as the survey renderer does. */
let retryQuery = "";
let loadPromise: Promise<TPopupDrawing> | null = null;

export const getPopupDrawingUrl = (appUrl: string): string => {
  const hash = typeof __FB_POPUP_DRAWING_HASH__ === "string" ? __FB_POPUP_DRAWING_HASH__ : "dev";
  return `${appUrl}/js/sdk/web-popup.js?v=${hash}`;
};

/**
 * Loads the drawing code once per page. A load that fails, or takes longer than 10 s, rejects, so the
 * Pop-up is skipped as one whose survey renderer failed, and the next Pop-up tries again under a new URL.
 */
export const loadPopupDrawing = (appUrl: string | undefined): Promise<TPopupDrawing> => {
  const ready = window.formbricksPopupDrawing;
  if (ready) return Promise.resolve(ready);
  if (!appUrl) return Promise.reject(new Error("no app URL to load the Pop-up from"));

  loadPromise ??= new Promise<TPopupDrawing>((resolve, reject) => {
    const script = document.createElement("script");
    let isSettled = false;
    const fail = (reason: string): void => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(timeout);
      loadPromise = null;
      retryQuery = `&retry=${Date.now().toString()}`;
      script.remove();
      reject(new Error(`the Pop-up's drawing code ${reason}`));
    };
    const timeout = setTimeout(() => {
      fail(`did not load within ${(POPUP_DRAWING_LOAD_TIMEOUT_MS / 1000).toString()} s`);
    }, POPUP_DRAWING_LOAD_TIMEOUT_MS);
    script.src = getPopupDrawingUrl(appUrl) + retryQuery;
    script.async = true;
    // A strict nonce CSP blocks a script without the page's nonce.
    if (window.__formbricksNonce) script.nonce = window.__formbricksNonce;
    script.onload = () => {
      const drawing = window.formbricksPopupDrawing;
      if (!drawing) {
        fail("loaded without its global");
        return;
      }
      if (isSettled) return;
      isSettled = true;
      clearTimeout(timeout);
      // From now on the global answers.
      loadPromise = null;
      resolve(drawing);
    };
    script.onerror = () => fail("failed to load");
    document.head.appendChild(script);
  });
  return loadPromise;
};
