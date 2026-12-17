import type { TPopupDrawing } from "@/types/global";

/**
 * The Pop-up's drawing code (`src/popup-drawing`, ADR 0109): `renderPopup` with its stylesheet and focus
 * handling, and the image wait. Its own file, so the web shell every page loads carries none of it; it is
 * loaded once per page, when a Pop-up is about to show (during its delay, or on the press that opens it).
 */

/**
 * Content hash of the file this shell was built with, inlined by the production build
 * (`vite.config.ts`). `/js/*` is cached at the CDN for 30 days, so without a token that moves with the
 * file, a new shell could be handed a month-old copy that draws differently. Absent in dev builds and tests.
 */
declare const __FB_POPUP_DRAWING_HASH__: string;

/** Empty until a load fails on this page; then a query no cache has stored, as the survey renderer does. */
let retryQuery = "";
let loadPromise: Promise<TPopupDrawing> | null = null;

export const getPopupDrawingUrl = (appUrl: string): string => {
  const version = typeof __FB_POPUP_DRAWING_HASH__ === "string" ? __FB_POPUP_DRAWING_HASH__ : "dev";
  return `${appUrl}/js/sdk/web-popup.js?v=${version}`;
};

/**
 * Loads the drawing code once per page. A failed load rejects, so the Pop-up is skipped as one whose
 * survey renderer failed, and the next Pop-up tries again under a new URL.
 */
export const loadPopupDrawing = (appUrl: string | undefined): Promise<TPopupDrawing> => {
  const ready = window.formbricksPopupDrawing;
  if (ready) return Promise.resolve(ready);
  if (!appUrl) return Promise.reject(new Error("no app URL to load the Pop-up from"));

  loadPromise ??= new Promise<TPopupDrawing>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = (): void => {
      loadPromise = null;
      retryQuery = `&retry=${Date.now().toString()}`;
      script.remove();
      reject(new Error("the Pop-up's drawing code failed to load"));
    };
    script.src = getPopupDrawingUrl(appUrl) + retryQuery;
    script.async = true;
    // A strict nonce CSP blocks a script without the page's nonce.
    if (window.__formbricksNonce) script.nonce = window.__formbricksNonce;
    script.onload = () => {
      const drawing = window.formbricksPopupDrawing;
      if (!drawing) {
        fail();
        return;
      }
      // From now on the global answers.
      loadPromise = null;
      resolve(drawing);
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return loadPromise;
};
