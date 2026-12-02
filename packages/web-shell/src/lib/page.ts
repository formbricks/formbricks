import type { TPageFacts, TWebDevice } from "@formbricks/sdk-core/web";
import { DEBUG_SESSION_STORAGE_KEY } from "@/lib/constants";

/** Page facts SDK Core cannot read itself, and the page's navigations. */

export const getPageFacts = (): TPageFacts => ({
  url: window.location.href,
  path: window.location.pathname,
  search: window.location.search,
  referrer: document.referrer,
  screenWidth: window.innerWidth,
});

/** What the device rules read; SDK Core works the device type and browser out once, at start. */
export const getDevice = (): TWebDevice => {
  const { userAgentData } = navigator as Navigator & Partial<Pick<TWebDevice, "userAgentData">>;
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    ...(userAgentData
      ? { userAgentData: { mobile: userAgentData.mobile, platform: userAgentData.platform } }
      : {}),
  };
};

/**
 * Debug mode starts with `?formbricksDebug=true` and stays on for the rest of the tab, so a multi-page site
 * keeps it without the parameter on every link. `?formbricksDebug=false` turns it off. With storage
 * blocked, only the URL counts.
 */
export const getIsDebug = (): boolean => {
  const { search } = window.location;
  try {
    if (search.includes("formbricksDebug=true")) {
      sessionStorage.setItem(DEBUG_SESSION_STORAGE_KEY, "true");
      return true;
    }
    if (search.includes("formbricksDebug=false")) {
      sessionStorage.removeItem(DEBUG_SESSION_STORAGE_KEY);
      return false;
    }
    return sessionStorage.getItem(DEBUG_SESSION_STORAGE_KEY) === "true";
  } catch {
    return search.includes("formbricksDebug=true");
  }
};

/**
 * The browser's preferred languages, most preferred first, for surveys that use the browser language.
 * `navigator.language` is the fallback where only one is exposed.
 */
export const getPreferredLanguages = (): string[] => {
  if (typeof navigator === "undefined") return [];
  const { languages, language } = navigator as Partial<Navigator>;
  if (Array.isArray(languages)) {
    const preferred = languages.filter(
      (code): code is string => typeof code === "string" && code.trim() !== ""
    );
    if (preferred.length > 0) return preferred;
  }
  return typeof language === "string" && language.trim() !== "" ? [language] : [];
};

// `pushstate` and `replacestate` are fired by the patched history methods below.
const PAGE_EVENTS = ["hashchange", "popstate", "pushstate", "replacestate", "load"];

let arePageChangeListenersAdded = false;
let isHistoryPatched = false;
let pageChangeListener: (() => void) | null = null;

const patchHistory = (): void => {
  if (isHistoryPatched) return;
  isHistoryPatched = true;
  // oxlint-disable-next-line typescript/unbound-method -- a deliberate patch; the original runs through .apply(this, args)
  const originalPushState = history.pushState;
  history.pushState = function (...args) {
    originalPushState.apply(this, args);
    window.dispatchEvent(new Event("pushstate"));
  };
  // oxlint-disable-next-line typescript/unbound-method -- a deliberate patch; the original runs through .apply(this, args)
  const originalReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    originalReplaceState.apply(this, args);
    window.dispatchEvent(new Event("replacestate"));
  };
};

/** Calls `onPageChange` on every SPA navigation, as the old JS Core did. Added once per page. */
export const addPageChangeListeners = (onPageChange: () => void): void => {
  if (arePageChangeListenersAdded) return;
  patchHistory();
  arePageChangeListenersAdded = true;
  pageChangeListener = onPageChange;
  for (const event of PAGE_EVENTS) window.addEventListener(event, onPageChange);
};

/** The history patch stays: other code may have wrapped it since, and it only dispatches events. */
export const removePageChangeListeners = (): void => {
  if (!pageChangeListener) return;
  for (const event of PAGE_EVENTS) window.removeEventListener(event, pageChangeListener);
  pageChangeListener = null;
  arePageChangeListenersAdded = false;
};
