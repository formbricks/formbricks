/**
 * Whether this browser still asks before a filter change that reaches everyone on a dashboard. One answer
 * for all of them: an editor who changes shared filters often turns the question off once.
 */
const STORAGE_KEY = "fb:dashboards:skip-shared-filter-confirm";
const SKIP_VALUE = "1";

/** Storage can be blocked or absent (private mode, SSR): the question is asked then. */
export const skipsSharedFilterConfirm = (): boolean => {
  try {
    return globalThis.window.localStorage.getItem(STORAGE_KEY) === SKIP_VALUE;
  } catch {
    return false;
  }
};

export const rememberSkipSharedFilterConfirm = (): void => {
  try {
    globalThis.window.localStorage.setItem(STORAGE_KEY, SKIP_VALUE);
  } catch {
    // Not remembered: asked again next time.
  }
};
