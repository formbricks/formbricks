import { WEB_STORAGE_KEYS } from "@/web/messages";
import { readStored, writeStored } from "@/web/page";

/**
 * The banners and Pop-ups the visitor closed stay closed for the rest of the visit: sessionStorage, like
 * the visit store, so they survive the next page of a multi-page site (a fresh `setup()`) and a reload,
 * and a new tab starts over. With storage blocked a close lasts as long as this document. A survey closed
 * unfinished (Finish later) is kept here too, by its own ID.
 */

const { area: DISMISSED_AREA, key: DISMISSED_KEY } = WEB_STORAGE_KEYS.dismissedCreatives;

let dismissed: Set<string> | null = null;

const getDismissed = (): Set<string> => {
  if (dismissed) return dismissed;
  dismissed = new Set();
  try {
    const stored: unknown = JSON.parse(readStored(DISMISSED_KEY) ?? "[]");
    if (Array.isArray(stored)) for (const id of stored) if (typeof id === "string") dismissed.add(id);
  } catch {
    // Unreadable storage: nothing was dismissed yet.
  }
  return dismissed;
};

export const isDismissed = (id: string): boolean => getDismissed().has(id);

const save = (ids: Set<string>): void => {
  writeStored(DISMISSED_AREA, DISMISSED_KEY, JSON.stringify([...ids]));
};

export const rememberDismissed = (id: string): void => {
  save(getDismissed().add(id));
};

export const forgetDismissedId = (id: string): void => {
  const ids = getDismissed();
  if (ids.delete(id)) save(ids);
};

/**
 * Read storage again next time, for when the SDK takes its creatives off the page. With storage blocked
 * this document's copy is the only one, so it stays.
 */
export const forgetDismissed = (): void => {
  if (readStored(DISMISSED_KEY) !== undefined) dismissed = null;
};
