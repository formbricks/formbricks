import { STORAGE_KEY } from "@/lib/constants";

/**
 * The browser's side of Finish later (ADR 0119): the session cookies on the customer's own site that hold the
 * keys for "When the browser closes", one per survey. SDK Core owns the values and ends them after a day,
 * since some browsers restore their last session with its cookies.
 */

const COOKIE_PREFIX = "formbricks-in-progress-";

/** Survey ID → value. A sandboxed iframe refuses cookies: read as none. */
export const readInProgressCookies = (): Record<string, string> => {
  try {
    return Object.fromEntries(
      document.cookie
        .split("; ")
        .filter((cookie) => cookie.startsWith(COOKIE_PREFIX))
        .map((cookie) => cookie.slice(COOKIE_PREFIX.length).split("=") as [string, string])
    );
  } catch {
    return {};
  }
};

/** `null` removes it. A browser that refuses the cookie is noticed by `isKeyStored`. */
export const writeInProgressCookie = (surveyId: string, value: string | null): void => {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  const end = value === null ? "; Max-Age=0" : "";
  try {
    document.cookie = `${COOKIE_PREFIX}${surveyId}=${value ?? ""}; Path=/; SameSite=Lax${secure}${end}`;
  } catch {
    // A sandboxed iframe.
  }
};

/** Also those another tab wrote since this page loaded. */
export const clearInProgressCookies = (): void => {
  for (const surveyId of Object.keys(readInProgressCookies())) writeInProgressCookie(surveyId, null);
};

/** Whether the browser really stored the key: blocked or full storage fails without telling SDK Core. */
export const isKeyStored = (key: string): boolean => {
  try {
    return document.cookie.includes(key) || !!localStorage.getItem(STORAGE_KEY)?.includes(key);
  } catch {
    return false;
  }
};
