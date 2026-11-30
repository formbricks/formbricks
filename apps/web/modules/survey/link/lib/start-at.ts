type TUrlWindow = Pick<Window, "location" | "history">;

/**
 * Drops an unresolvable `?startAt=` from the address bar so a shared or reloaded link does not carry it
 * on. The link survey calls this while rendering.
 */
export const removeStartAtFromUrl = (win: TUrlWindow = globalThis.window): void => {
  const url = new URL(win.location.href);
  url.searchParams.delete("startAt");
  win.history.replaceState({}, "", url.toString());
};
