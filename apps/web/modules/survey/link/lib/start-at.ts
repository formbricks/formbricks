type TUrlWindow = Pick<Window, "location" | "history">;

const isSecurityError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "SecurityError";

/**
 * Drops an unresolvable `?startAt=` from the address bar so a shared or reloaded link does not carry it
 * on. The link survey calls this while rendering.
 *
 * Tidying the URL is cosmetic, so a browser that refuses the history write (Firefox raises
 * `SecurityError: The operation is insecure.`, ENG-6967) must not stop the survey rendering: the
 * parameter stays in the address bar, and the survey still starts at its first page.
 */
export const removeStartAtFromUrl = (win: TUrlWindow): void => {
  const url = new URL(win.location.href);
  url.searchParams.delete("startAt");
  try {
    win.history.replaceState({}, "", url.toString());
  } catch (error) {
    if (!isSecurityError(error)) throw error;
    console.warn("[Formbricks] The browser refused to remove the invalid startAt parameter from the URL");
  }
};
