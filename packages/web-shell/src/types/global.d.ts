import type { loadPopupImages, renderPopup } from "@formbricks/creatives";

/** The survey renderer's global, set by `/js/surveys.umd.cjs` (`packages/surveys/src/index.ts`). */
export interface TSurveyRenderer {
  renderSurvey: (props: Record<string, unknown>) => void;
  // Optional: the renderer is served by the (possibly older, self-hosted) Formbricks server, so it may
  // predate each of these.
  setNonce?: (nonce: string | undefined) => void;
  setAppearance?: (appearance: string) => void;
  removeCustomCss?: () => void;
  unmountSurvey?: (container: HTMLElement) => void;
}

/**
 * The Pop-up's drawing code, set by `/js/sdk/web-popup.js` (`src/popup-drawing`, ADR 0110). Add-only,
 * as are `TPopupView` and what it holds: the file keeps one name, so a web shell from an earlier build,
 * which the CDN may keep for 30 days, gets the newest file and must find what it calls, called the way
 * it calls it. Never rename or remove a member or change its arguments; add optional ones.
 */
export interface TPopupDrawing {
  renderPopup: typeof renderPopup;
  loadPopupImages: typeof loadPopupImages;
}

declare global {
  interface Window {
    /** GTM's data layer. */
    dataLayer?: Record<string, unknown>[];
    /** The CSP nonce from `formbricks.setNonce()`, also read by the debug panel. */
    __formbricksNonce?: string;
    formbricksSurveys?: TSurveyRenderer;
    formbricksPopupDrawing?: TPopupDrawing;
    /** Google reCAPTCHA v3, once its script has loaded. */
    grecaptcha?: {
      ready: (callback: () => void) => void;
      execute: (siteKey: string, options: { action: string }) => Promise<string>;
    };
  }

  /** The web shell's own version, from `package.json`. */
  const __WEB_SHELL_VERSION__: string;
}
