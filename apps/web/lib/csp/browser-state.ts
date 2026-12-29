/**
 * What the inline bootstrap script (`bootstrap-script.ts`) shares with the app's bundles. Either
 * can run first, and creates the state; violations are kept until the reporter is there to take them.
 */
export interface TCspBrowserState {
  /** Violations heard before `report` was set, oldest first. */
  queue: SecurityPolicyViolationEvent[];
  /** Set by `lib/sentry/report-csp-violations.ts`; later violations go straight to it. */
  report?: (event: SecurityPolicyViolationEvent) => void;
  /** Set by `instrumentation-client.ts`: whether markup holds nothing that can run code. */
  isSafeHtml?: (html: string) => boolean;
}

/** Name of the `window` property carrying the state. Must match the `Window` augmentation below. */
export const CSP_BROWSER_STATE_KEY = "__formbricksCsp";

declare global {
  interface Window {
    __formbricksCsp?: TCspBrowserState;
  }
}
