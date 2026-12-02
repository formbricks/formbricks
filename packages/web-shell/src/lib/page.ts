import { DEBUG_SESSION_STORAGE_KEY } from "@/lib/constants";

/**
 * Page facts SDK Core cannot read itself. The rest of them (referrer, device, visit, clicks, exit intent,
 * scroll) come with the web-only features (ENG-7734).
 */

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

const patchHistory = (): void => {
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
  for (const event of PAGE_EVENTS) window.addEventListener(event, onPageChange);
};
