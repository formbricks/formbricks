import { NEXT_BASE_PATH } from "@/lib/env-client";

/**
 * Opens one of the app's paths as a new page instead of with `router.push`. A page keeps the
 * Content-Security-Policy it was loaded with (`lib/csp/content-security-policy.ts`), so moving to a page
 * whose policy allows more needs a page load.
 *
 * It checks nothing: a path that comes from a URL has to pass `getRelativeCallbackUrl` first.
 */
export const openAsNewPage = (path: string): void => {
  // Going back can restore this page as it was left, still waiting for the new one.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
  });
  window.location.assign(`${NEXT_BASE_PATH}${path}`);
};

let holds = 0;

/**
 * Keeps the page loaded while work that a page load would end is running in it, such as a response export.
 * Returns the function that lets go again.
 */
export const holdPage = (): (() => void) => {
  holds++;
  let isHeld = true;
  return () => {
    if (isHeld) holds--;
    isHeld = false;
  };
};

/** Holds the page until the work settles, even when the component that started it is gone by then. */
export const holdPageWhile = async <T>(work: () => Promise<T>): Promise<T> => {
  const release = holdPage();
  try {
    return await work();
  } finally {
    release();
  }
};

export const isPageHeld = (): boolean => holds > 0;
