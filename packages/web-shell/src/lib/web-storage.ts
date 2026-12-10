import { type TWebStorageArea, WEB_STORAGE_KEYS } from "@formbricks/sdk-core/web";
import { log } from "@/lib/logger";

/**
 * The browser storage SDK Core's web build keeps its own keys in: the visit and the dismissed banners in
 * sessionStorage, the creatives' share rolls in localStorage. SDK Core owns the values; the shell reads
 * them for it and writes what it sends. A key whose storage is blocked (a private window, a sandboxed
 * iframe) is left out, so SDK Core knows it can't keep anything there.
 */

const storageOf = (area: TWebStorageArea): Storage => (area === "session" ? sessionStorage : localStorage);

const read = (area: TWebStorageArea, key: string): string | null | undefined => {
  try {
    return storageOf(area).getItem(key);
  } catch {
    return undefined;
  }
};

export const readWebStorage = (): Partial<Record<string, string | null>> => {
  const values: Partial<Record<string, string | null>> = {};
  for (const { area, key } of Object.values(WEB_STORAGE_KEYS)) {
    const value = read(area, key);
    if (value !== undefined) values[key] = value;
  }
  return values;
};

/** The visit as stored now, read again on every page change: the site may have cleared it. */
export const readStoredVisit = (): string | null | undefined =>
  read(WEB_STORAGE_KEYS.visit.area, WEB_STORAGE_KEYS.visit.key);

export const writeWebStorage = (area: TWebStorageArea, key: string, value: string): void => {
  try {
    storageOf(area).setItem(key, value);
  } catch (error) {
    // Blocked or full: SDK Core keeps the value for this page.
    log("debug", `Could not save "${key}": ${String(error)}`);
  }
};
