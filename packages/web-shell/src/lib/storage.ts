import { STORAGE_KEY } from "@/lib/constants";
import { log } from "@/lib/logger";

/**
 * The saved data, under the key the old JS Core uses, in the same shape, so a site can switch scripts
 * either way and lose nothing (ADR 0067). SDK Core owns the value; the shell only reads it once, at start,
 * and applies `storage.save` / `storage.remove` in order. Blocked storage (a private window, a sandboxed
 * iframe) is read as "nothing saved", and a failed write is logged.
 */
export const readSaved = (): string | null => {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

export const writeSaved = (value: string): void => {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch (error) {
    log("error", `Could not save the SDK's state: ${String(error)}`);
  }
};

export const removeSaved = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    log("error", `Could not remove the SDK's saved state: ${String(error)}`);
  }
};
