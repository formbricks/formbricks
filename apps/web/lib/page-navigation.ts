import { NEXT_BASE_PATH } from "@/lib/env-client";

/**
 * Opens one of the app's paths as a new page instead of with `router.push`. A page keeps the
 * Content-Security-Policy it was loaded with (`lib/csp/content-security-policy.ts`), so moving to a page
 * whose policy allows more needs a page load.
 */
export const openAsNewPage = (path: string, { replace = false }: { replace?: boolean } = {}): void => {
  // Going back can restore this page as it was left, still waiting for the new one.
  window.addEventListener("pageshow", (event) => event.persisted && window.location.reload(), { once: true });
  const url = `${NEXT_BASE_PATH}${path}`;
  if (replace) window.location.replace(url);
  else window.location.assign(url);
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

export const isPageHeld = (): boolean => holds > 0;
