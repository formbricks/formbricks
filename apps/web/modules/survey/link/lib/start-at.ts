type TUrlWindow = Pick<Window, "location" | "history">;

/**
 * Drops an unresolvable `?startAt=` from the address bar so a shared or reloaded link does not carry it
 * on. The link survey calls this while rendering.
 *
 * Tidying the URL is cosmetic, so it never gets to stop the survey rendering: a browser that refuses the
 * history write (Firefox raises `SecurityError: The operation is insecure.`, ENG-6967) keeps the
 * parameter in the address bar, and the survey still starts at its first page.
 */
export const removeStartAtFromUrl = (win: TUrlWindow = globalThis.window): void => {
  const url = new URL(win.location.href);
  url.searchParams.delete("startAt");
  try {
    win.history.replaceState({}, "", url.toString());
  } catch (error) {
    console.warn("Could not remove the invalid startAt parameter from the URL", error);
  }
};
