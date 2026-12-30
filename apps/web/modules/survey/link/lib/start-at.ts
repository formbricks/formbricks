type TUrlWindow = Pick<Window, "location" | "history">;

const isSecurityError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "SecurityError";

/**
 * Drops parameters from the address bar without a page load.
 *
 * Tidying the URL is cosmetic, so a browser that refuses the history write (Firefox raises
 * `SecurityError: The operation is insecure.`, ENG-6967) must not stop the survey: the parameters stay.
 */
export const removeParamsFromUrl = (win: TUrlWindow, names: string[]): void => {
  const url = new URL(win.location.href);
  const present = names.filter((name) => url.searchParams.has(name));
  if (present.length === 0) return;
  for (const name of present) url.searchParams.delete(name);
  try {
    win.history.replaceState({}, "", url.toString());
  } catch (error) {
    if (!isSecurityError(error)) throw error;
    console.warn(`[Formbricks] The browser refused to remove ${present.join(", ")} from the URL`);
  }
};

/**
 * Drops an unresolvable `?startAt=` from the address bar so a shared or reloaded link does not carry it
 * on. The link survey calls this while rendering, and still starts at its first page when it stays.
 */
export const removeStartAtFromUrl = (win: TUrlWindow): void => removeParamsFromUrl(win, ["startAt"]);
